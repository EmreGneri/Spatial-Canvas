import { onceRetry } from '../../depth.ts';
import { ilerlemeliGetir } from '../../indirmeIlerleme.ts';
import { takePicture } from './videoPicture.ts';

/**
 * Fast per-frame person mask for live video (MediaPipe Image Segmenter), used while object
 * separation is on. Default `selfie` (selfie_segmenter, 256x256 float16, 0.25 MB);
 * `?hizliMaske=multiclass` (selfie_multiclass_256x256, float32, 16 MB; person = 1 - background);
 * `?hizliMaske=isnet` keeps the IS-Net-only path. Segmentation runs in a module Worker
 * (personMaskWorker.ts), so model set-up and per-frame work stay off the page.
 * LICENCE: both model cards say "LICENSED UNDER Apache License, Version 2.0".
 * Out of scope per the cards: several people at different scales, people beyond ~4 m.
 */
export type FastMaskModel = 'selfie' | 'multiclass';

export function fastMaskModel(search: string): FastMaskModel | null {
  const v = new URLSearchParams(search).get('hizliMaske');
  if (v === 'isnet') return null;
  return v === 'multiclass' ? 'multiclass' : 'selfie';
}

const MODEL_PATH: Record<FastMaskModel, string> = {
  selfie: '/models/mediapipe/selfie_segmenter.tflite',
  multiclass: '/models/mediapipe/selfie_multiclass_256x256.tflite',
};

const VITE_DEV = (import.meta as { env?: { DEV?: boolean } }).env?.DEV === true;
const WASM_BASE = VITE_DEV ? '/node_modules/@mediapipe/tasks-vision/wasm' : '/mediapipe-wasm';

export type PersonMask = { data: Float32Array; width: number; height: number };
/** Mask of a streamed picture, with the picture. */
export type StreamedMask = PersonMask & { image: ImageData };
export type PersonMaskRequest =
  | { type: 'init'; model: FastMaskModel; bytes: ArrayBuffer; wasmBase: string }
  | { type: 'segment'; id: number; width: number; height: number; data: ArrayBuffer }
  | { type: 'frame'; id: number; width: number; height: number; frame: VideoFrame };
export type PersonMaskResponse =
  | { type: 'ready'; delegate: 'GPU' | 'CPU'; setupMs: number }
  | { type: 'mask'; id: number; width: number; height: number; data: ArrayBuffer; image?: ImageData }
  | { type: 'error'; id: number | null; message: string };

/** A segment job longer than this is a hung worker: the fast path stops, IS-Net takes over. */
export const PERSON_MASK_TIMEOUT_MS = 2000;
/** A streamed picture is read from the GPU, which an integrated one keeps busy for up to 8 s while the
 * depth model compiles. A segment job behind it waits just as long. */
const STREAM_TIMEOUT_MS = 15_000;
/** Worker set-up (WASM + delegate) on a slow connection; past this the IS-Net path is kept. */
export const PERSON_MASK_SETUP_TIMEOUT_MS = 60_000;

type Job<T = PersonMask> = { resolve: (mask: T | null) => void; reject: (error: Error) => void };

// The renderer and depth driver can independently capture the same picture.
// Never approximate equality here: a small hand may be the only change.
function samePixels(a: ImageData, b: ImageData) {
  if (a.width !== b.width || a.height !== b.height || a.data.length !== b.data.length) return false;
  const x = a.data, y = b.data;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

/** Video pictures handed to the worker at once: it must not idle while the page is busy drawing. */
const MAX_STREAMED = 3;

/** One running job and one replaceable latest frame; a replaced frame resolves null. */
export class PersonMaskWorker {
  private latest: { frame: ImageData; result: Promise<PersonMask | null> } | null = null;
  broken: Error | null = null;
  private sequence = 0;
  private running: (Job & { id: number; timer: ReturnType<typeof setTimeout> }) | null = null;
  private pending: (Job & { frame: ImageData }) | null = null;
  private readonly streamed = new Map<number, Job<StreamedMask> & { timer: ReturnType<typeof setTimeout>; sentAt: number }>();
  /** Time one streamed picture takes, when the last one was done, and when the next one is due. */
  private streamMs = 0;
  private streamDone = -Infinity;
  private streamNext = -Infinity;
  private streamedStamp = NaN;
  private readonly worker: Worker;

  constructor(worker: Worker) {
    this.worker = worker;
    worker.onmessage = (event: MessageEvent<PersonMaskResponse>) => this.receive(event.data);
    worker.onerror = (event) => this.fail(new Error(event.message || 'person mask worker failed'));
  }

  /** Opportunistic display updates must never replace a pending depth job. */
  get idle() { return !this.broken && !this.running && !this.pending; }

  segment(frame: ImageData): Promise<PersonMask | null> {
    if (this.broken) return Promise.reject(this.broken);
    // Inputs are immutable getImageData snapshots. Share both pending and
    // finished results, retaining only the most recent request.
    if (this.latest && samePixels(this.latest.frame, frame)) return this.latest.result;
    const result = new Promise<PersonMask | null>((resolve, reject) => {
      if (!this.running) { this.start(frame, { resolve, reject }); return; }
      this.pending?.resolve(null);
      this.pending = { frame, resolve, reject };
    });
    this.latest = { frame, result };
    return result;
  }

  /**
   * The picture `video` shows now, read back in the worker: the page neither copies nor waits for
   * pixels. Null when enough pictures are already queued (this one is skipped). `time` is the
   * picture's own media time; the element's frame callback can lag behind it.
   */
  stream(video: HTMLVideoElement, width: number, height: number): { time: number; mask: Promise<StreamedMask | null> } | null {
    const now = performance.now();
    // Even steps at the rate this device keeps up with. Taking neighbouring pictures until the queue is
    // full left gaps of up to 0.2 s without a mask while the GPU worked on depth.
    if (this.broken || this.streamed.size >= MAX_STREAMED || now < this.streamNext) return null;
    const frame = takePicture(video);
    if (frame.timestamp === this.streamedStamp) { frame.close(); return null; }
    this.streamedStamp = frame.timestamp;
    this.streamNext = Math.max(this.streamNext, now - this.streamMs) + this.streamMs * 0.9;
    const id = ++this.sequence;
    const time = frame.timestamp / 1e6;
    const mask = new Promise<StreamedMask | null>((resolve, reject) => {
      const timer = setTimeout(() => this.fail(new Error('person mask worker timed out')), STREAM_TIMEOUT_MS);
      this.streamed.set(id, { resolve, reject, timer, sentAt: now });
      const request: PersonMaskRequest = { type: 'frame', id, width, height, frame };
      this.worker.postMessage(request, [frame]);
    });
    return { time, mask };
  }

  private start(frame: ImageData, job: Job) {
    const id = ++this.sequence;
    // The page keeps drawing from this frame; the worker gets its own copy.
    const data = frame.data.slice().buffer;
    const timer = setTimeout(() => this.fail(new Error('person mask worker timed out')), this.streamed.size ? STREAM_TIMEOUT_MS : PERSON_MASK_TIMEOUT_MS);
    this.running = { ...job, id, timer };
    const request: PersonMaskRequest = { type: 'segment', id, width: frame.width, height: frame.height, data };
    this.worker.postMessage(request, [data]);
  }

  private receive(message: PersonMaskResponse) {
    if (message.type === 'ready') return;
    const streamed = message.id === null ? undefined : this.streamed.get(message.id);
    if (streamed) {
      clearTimeout(streamed.timer);
      this.streamed.delete(message.id!);
      const now = performance.now();
      this.streamMs += (now - Math.max(this.streamDone, streamed.sentAt) - this.streamMs) * 0.15;
      this.streamDone = now;
      if (message.type === 'error') this.fail(new Error(message.message), streamed);
      else streamed.resolve({ data: new Float32Array(message.data), width: message.width, height: message.height, image: message.image! });
      return;
    }
    const job = this.running;
    if (!job || message.id !== job.id) return;
    clearTimeout(job.timer);
    this.running = null;
    if (message.type === 'error') this.fail(new Error(message.message), job);
    else job.resolve({ data: new Float32Array(message.data), width: message.width, height: message.height });
    const next = this.pending;
    this.pending = null;
    if (next && !this.broken) this.start(next.frame, next);
    else next?.resolve(null);
  }

  private fail(error: Error, job: Pick<Job, 'reject'> | null = this.running) {
    if (this.running) clearTimeout(this.running.timer);
    for (const { reject, timer } of this.streamed.values()) { clearTimeout(timer); reject(error); }
    this.streamed.clear();
    if (job !== this.running) this.running?.reject(error);
    this.broken = error;
    this.latest = null;
    this.worker.terminate();
    job?.reject(error);
    this.pending?.reject(error);
    this.running = this.pending = null;
  }
}

const loaders = new Map<FastMaskModel, () => Promise<PersonMaskWorker>>();
/** One worker per model for the page; a broken one is replaced on the next request. */
export function loadPersonMaskWorker(model: FastMaskModel, createWorker = () =>
  new Worker(new URL('./personMaskWorker.ts', import.meta.url), { type: 'module' })): Promise<PersonMaskWorker> {
  let load = loaders.get(model);
  if (!load) {
    load = onceRetry(async () => {
      // Cache Storage + ETag (same as the other same-origin models): a plain path is re-downloaded
      // on every visit (measured: 16.4 MB again on the warm pass).
      const bytes = await ilerlemeliGetir(MODEL_PATH[model], 'hızlı maske modeli');
      const worker = createWorker();
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('person mask worker set-up timed out')), PERSON_MASK_SETUP_TIMEOUT_MS);
        worker.onmessage = (event: MessageEvent<PersonMaskResponse>) => {
          if (event.data.type === 'ready') { clearTimeout(timer); resolve(); }
          else if (event.data.type === 'error') { clearTimeout(timer); reject(new Error(event.data.message)); }
        };
        worker.onerror = (event) => { clearTimeout(timer); reject(new Error(event.message || 'person mask worker failed')); };
        const request: PersonMaskRequest = { type: 'init', model, bytes, wasmBase: WASM_BASE };
        worker.postMessage(request, [bytes]);
      }).catch((error) => { worker.terminate(); throw error; });
      return new PersonMaskWorker(worker);
    });
    loaders.set(model, load);
  }
  return load().then((client) => {
    if (!client.broken) return client;
    loaders.delete(model);
    return loadPersonMaskWorker(model, createWorker);
  });
}
