import { framesMatchVideo } from './lookahead.ts';
import { followPictures, onNextPicture, takePicture } from './videoPicture.ts';

/**
 * Camera only: its pictures are shown a moment late, each with the mask and relief made for it.
 *
 * Shown at once, a picture carries the outline and relief of an older one, and a fast hand runs out of both.
 * Neither can be ready sooner: a camera has no copy that plays ahead (lookahead.ts). So the picture waits for
 * them, as long as this device takes and no longer than DELAY_MAX. `?kameraGecikme=0` turns it off.
 */
export function cameraDelaySupported(video: HTMLVideoElement, search = globalThis.location?.search ?? ''): boolean {
  return new URLSearchParams(search).get('kameraGecikme') !== '0'
    && typeof VideoFrame === 'function' && typeof OffscreenCanvas === 'function'
    && typeof video.requestVideoFrameCallback === 'function' && !!video.srcObject;
}

/** Seconds a picture waits. */
const DELAY_MIN = 0.05, DELAY_MAX = 0.16;
/** More pictures than DELAY_MAX holds at 60 a second. */
const MAX_HELD = 16;
const MAX_COMPARED = 5;

export interface HeldPicture { time: number; image: OffscreenCanvas }

/** Same use as VideoLookahead; what is computed from is the camera itself. */
export class CameraDelay {
  readonly copy: HTMLVideoElement;
  /** False: nothing is made for the single pictures now, so they need not wait. */
  waits: () => boolean = () => false;
  /** Oldest first; the first is on screen. Copies: a camera stops when too many of its own pictures are kept. */
  private held: (HeldPicture & { at: number })[] = [];
  private spare: OffscreenCanvas[] = [];
  private delay = 0.1;
  private shown = -Infinity;
  private compared = 0;
  private verified = false;
  private dead = false;
  private onVerified: (() => void) | null = null;
  private readonly frames = new Set<() => void>();
  private readonly events = new AbortController();

  constructor(video: HTMLVideoElement) {
    this.copy = video;
    followPictures(video, this.events.signal);
    onNextPicture(video, this.grab);
  }

  private grab = () => {
    if (this.dead) return;
    onNextPicture(this.copy, this.grab);
    if (!this.verified) {
      if (!framesMatchVideo(this.copy)) { this.dead = ++this.compared === MAX_COMPARED; return; }
      this.verified = true;
      this.onVerified?.();
    }
    let frame: VideoFrame;
    try { frame = takePicture(this.copy); } catch { return; } // no picture to take right now
    const time = frame.timestamp / 1e6, last = this.held.at(-1), width = frame.displayWidth, height = frame.displayHeight;
    if (last && time <= last.time) {
      // The same picture again; stamps that stay behind the element's clock would freeze the image.
      if (this.copy.currentTime - last.time > 1) this.dead = true;
    } else {
      if (this.held.length === MAX_HELD) this.drop();
      const image = this.spare.pop() ?? new OffscreenCanvas(width, height);
      if (image.width !== width || image.height !== height) { image.width = width; image.height = height; }
      image.getContext('2d')!.drawImage(frame, 0, 0, width, height);
      this.held.push({ time, image, at: performance.now() });
    }
    frame.close();
  };

  private drop() { this.spare.push(this.held.shift()!.image); }

  /** The picture to draw now; null: the element's own. */
  next(): HeldPicture | null {
    if (!this.running) return null;
    const due = performance.now() - (this.waits() ? this.delay * 1000 : 0);
    while (this.held.length > 1 && this.held[1].at <= due) this.drop();
    return this.held[0] ?? null;
  }

  /** The picture on screen, and its time. */
  get image(): OffscreenCanvas | null { return this.running ? this.held[0]?.image ?? null : null; }
  get time(): number { return this.shown; }

  /** Follow the measured time from taking a picture to its finished relief, in ms: up at once, down slowly. */
  latency(ms: number) {
    const want = Math.min(DELAY_MAX, Math.max(DELAY_MIN, 0.01 + ms / 1000));
    this.delay += (want - this.delay) * (want > this.delay ? 0.3 : 0.02);
  }

  whenVerified(run: () => void) { if (this.verified) run(); else this.onVerified = run; }
  onFrame(run: () => void) { this.frames.add(run); }
  picture(time: number) { this.shown = time; for (const run of this.frames) run(); }
  ahead(time: number): number { return time - this.shown; }
  get running(): boolean { return this.verified && !this.dead && !this.copy.paused && this.copy.readyState >= 2; }
  source(): HTMLVideoElement { return this.copy; }

  stop() {
    this.events.abort();
    this.dead = true;
    this.frames.clear();
    this.onVerified = null;
    this.held = [];
    this.spare = [];
  }
}
