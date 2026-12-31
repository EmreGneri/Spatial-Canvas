import type { BetweenRequest } from './betweenDepthWorker.ts';
import type { CarryRequest } from './carryDepthWorker.ts';
import type { PictureRequest } from './pictureWorker.ts';
import { takePicture } from './videoPicture.ts';
import type { VideoSurface, VideoSurfaceInput, VideoSurfaceState } from '../reconstruction/videoSurface.ts';

export type SurfaceRequest = { input: VideoSurfaceInput; state: VideoSurfaceState };
/** A surface with the exact inputs it was made from: Engine.setDepth shows it only for the same ones. */
export type PreparedSurface = { input: VideoSurfaceInput; surface: VideoSurface };

/** Jobs for one worker, one at a time and in order. Null: not available. */
class OrderedWorker<Request, Response> {
  /** What one job takes on this device; 0 until the first one is done. */
  jobMs = 0;
  private worker: Worker | null = null;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(create: () => Worker) {
    // Started while the depth model loads, so the first depth frame does not wait for its modules.
    try {
      this.worker = create();
      this.worker.onerror = () => this.stop();
    } catch { /* the page goes on without it */ }
  }

  /** `request` is read when the job starts, so it can follow from the previous answer. */
  run(request: () => Request, transfer: Transferable[] = []): Promise<Response | null> {
    const job = this.tail.then(() => this.send(request(), transfer));
    this.tail = job;
    return job;
  }

  private send(request: Request, transfer: Transferable[]): Promise<Response | null> {
    const { worker } = this;
    if (!worker) return Promise.resolve(null);
    const started = performance.now();
    return new Promise(resolve => {
      const fail = () => { this.stop(); resolve(null); };
      try {
        worker.onmessage = ({ data }: MessageEvent<Response>) => {
          const ms = performance.now() - started;
          // The first jobs also load and warm the module: come down from them quickly.
          this.jobMs += (ms - this.jobMs) * (!this.jobMs ? 1 : ms < this.jobMs ? 0.5 : 0.2);
          resolve(data);
        };
        worker.onerror = worker.onmessageerror = fail;
        worker.postMessage(request, transfer);
      } catch {
        fail();
      }
    });
  }

  stop() {
    this.worker?.terminate();
    this.worker = null;
  }
}

/** Particle surfaces of depth frames that are not on screen yet. Without one Engine computes it when it is shown. */
export class VideoSurfaceClient extends OrderedWorker<SurfaceRequest, VideoSurface> {
  constructor() { super(() => new Worker(new URL('./videoSurfaceWorker.ts', import.meta.url), { type: 'module' })); }

  prepare(input: VideoSurfaceInput, state: () => VideoSurfaceState): Promise<PreparedSurface | null> {
    return this.run(() => ({ input, state: state() })).then(surface => surface && { input, surface });
  }
}

/** Pictures closer together than this move too little to be worth a geometry of their own (60 fps clips). */
const MIN_PICTURE_STEP = 0.03;

/** Small copies of the pictures ahead of the screen, for a scene without a mask worker that reads them anyway. */
export class PictureReader extends OrderedWorker<PictureRequest, ImageData | null> {
  /** Not answered yet. Few: a decoder stops when too many of its pictures are held. */
  private readonly open = new Set<VideoFrame>();
  private last = NaN;

  constructor() { super(() => new Worker(new URL('./pictureWorker.ts', import.meta.url), { type: 'module' })); }

  /** The picture `video` shows now with its own media time; null when it is skipped. Throws while there is none. */
  read(video: HTMLVideoElement, width: number, height: number): { time: number; image: Promise<ImageData | null> } | null {
    if (this.open.size >= 2) return null;
    const frame = takePicture(video), time = frame.timestamp / 1e6;
    if (Math.abs(time - this.last) < MIN_PICTURE_STEP) { frame.close(); return null; }
    this.last = time;
    this.open.add(frame);
    const image = this.run(() => ({ frame, width, height }), [frame]).finally(() => { this.open.delete(frame); frame.close(); });
    return { time, image };
  }

  stop() {
    super.stop();
    for (const frame of this.open) frame.close();
  }
}

/** Depth for the newest picture of a camera (carryDepth.ts); null until a depth map has come. */
export class CarryDepthClient extends OrderedWorker<CarryRequest, Float32Array | null> {
  constructor() { super(() => new Worker(new URL('./carryDepthWorker.ts', import.meta.url), { type: 'module' })); }
}

/** Depth for the pictures between two depth frames (betweenDepth.ts). */
export class BetweenDepthClient extends OrderedWorker<BetweenRequest, Float32Array[]> {
  /** What one picture takes on this device, and the job it is being measured on. */
  private pictureMs = 30;
  private busy = false;

  constructor(create = () => new Worker(new URL('./betweenDepthWorker.ts', import.meta.url), { type: 'module' })) { super(create); }

  /** As many pictures as are done well before the next depth frame, evenly spread. Behind schedule all of them come too late.
   * `surfaceMs`: each of them, and the depth frame itself, then needs a surface from one other worker. */
  fit<T>(pictures: T[], gapMs: number, surfaceMs = 0): T[] {
    const surfaces = surfaceMs > 0 ? 0.9 * gapMs / surfaceMs - 1 : Infinity;
    const room = this.busy ? 0 : Math.max(0, Math.floor(Math.min(0.6 * gapMs / this.pictureMs, surfaces)));
    return room >= pictures.length ? pictures : Array.from({ length: room }, (_, i) => pictures[Math.floor((i + 0.5) * pictures.length / room)]);
  }

  async between(request: BetweenRequest): Promise<Float32Array[]> {
    const started = performance.now();
    this.busy = true;
    const maps = await this.run(() => request);
    this.busy = false;
    if (maps?.length) this.pictureMs += ((performance.now() - started) / maps.length - this.pictureMs) * 0.3;
    return maps ?? [];
  }
}
