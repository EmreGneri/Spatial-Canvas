import { callbackTime, followPictures } from './videoPicture.ts';

/**
 * Uploaded video only: a hidden copy of the file plays a moment ahead of the visible one, so the
 * mask and the depth surface of a picture can be ready when that picture comes on screen. The
 * visible video is never held back. A camera has no future picture and keeps the direct path; so
 * does an uploaded video whose copy is missing, late or broken. `?onBakis=0` turns it off.
 */
export function lookaheadSupported(video: HTMLVideoElement, search = globalThis.location?.search ?? ''): boolean {
  return new URLSearchParams(search).get('onBakis') !== '0'
    && typeof VideoFrame === 'function' && typeof video.requestVideoFrameCallback === 'function'
    && !!video.currentSrc && !video.srcObject && Number.isFinite(video.duration) && video.duration >= MIN_DURATION;
}

/**
 * Does a VideoFrame of this video show what the element shows? Some browsers drop the rotation of a
 * phone clip there. The mask and the drawn picture rely on it, so the copy is used only after one
 * small comparison agreed.
 */
export function framesMatchVideo(video: HTMLVideoElement): boolean {
  const read = (source: CanvasImageSource) => {
    const ctx = Object.assign(document.createElement('canvas'), { width: 24, height: 24 }).getContext('2d')!;
    ctx.drawImage(source, 0, 0, 24, 24);
    return ctx.getImageData(0, 0, 24, 24).data;
  };
  let frame: VideoFrame | null = null;
  try {
    frame = new VideoFrame(video);
    if (frame.displayWidth !== video.videoWidth || frame.displayHeight !== video.videoHeight) return false;
    const a = read(frame), b = read(video);
    let difference = 0;
    for (let i = 0; i < a.length; i++) difference += Math.abs(a[i] - b[i]);
    return difference / (a.length * 0.75) < 12;
  } catch {
    return false;
  } finally { frame?.close(); }
}

/** Shorter clips have no room for a useful lead. */
const MIN_DURATION = 2;
const MAX_COMPARED = 5;
/** Media seconds: first lead, and the range it may take while following the measured latency. */
const LEAD = 0.6, LEAD_MIN = 0.35, LEAD_MAX = 1.6;
/** Lead error that a seek repairs; below it the copy only plays slightly faster or slower. */
const SEEK_DRIFT = 0.6;
const SEEK_PAUSE_MS = 1500;

/** `time - from` on a looping clip: the shorter way round. */
export function mediaDelta(time: number, from: number, duration: number, loop: boolean): number {
  const d = time - from;
  return loop && Math.abs(d) > duration / 2 ? d - Math.sign(d) * duration : d;
}

export class VideoLookahead {
  readonly copy: HTMLVideoElement;
  /** Media time of the picture on screen. */
  private shown: number;
  private readonly video: HTMLVideoElement;
  private lead = LEAD;
  private dead = false;
  /** Pictures compared so far; `verified` once one agreed. The element may move on between the two reads. */
  private compared = 0;
  private verified = false;
  private onVerified: (() => void) | null = null;
  private engaged = false;
  private lastSeek = -Infinity;
  private lastPicture = -Infinity;
  private callback = 0;
  private readonly frames = new Set<() => void>();
  private readonly events = new AbortController();

  constructor(video: HTMLVideoElement) {
    this.video = video;
    this.shown = video.currentTime;
    const copy = this.copy = document.createElement('video');
    copy.muted = copy.playsInline = true;
    copy.preload = 'auto';
    copy.loop = video.loop;
    const on = { signal: this.events.signal };
    followPictures(video, on.signal);
    followPictures(copy, on.signal);
    copy.addEventListener('error', () => { this.dead = true; this.engaged = false; }, on);
    video.addEventListener('pause', () => { copy.pause(); this.engaged = false; }, on);
    video.addEventListener('playing', () => this.steer(), on);
    // A loop also seeks; the copy wraps by itself then.
    video.addEventListener('seeked', () => { this.shown = video.currentTime; this.steer(); }, on);
    copy.src = video.currentSrc;
    const frame: VideoFrameRequestCallback = (_now, metadata) => {
      if (performance.now() - this.lastPicture > 250) this.shown = callbackTime(video, metadata);
      if (!this.verified && !this.dead) this.verify();
      this.steer();
      if (performance.now() - this.lastPicture > 250) for (const run of this.frames) run();
      this.callback = video.requestVideoFrameCallback(frame);
    };
    this.callback = video.requestVideoFrameCallback(frame);
    this.steer();
  }

  private verify() {
    if (framesMatchVideo(this.video)) {
      this.verified = true;
      this.onVerified?.();
    } else if (++this.compared === MAX_COMPARED) {
      this.dead = true;
      this.copy.pause();
    }
  }

  /** Runs once a VideoFrame is known to show what the element shows. */
  whenVerified(run: () => void) { if (this.verified) run(); else this.onVerified = run; }

  /** Runs when a new picture of the visible video is about to be drawn; `shown` is already its time. */
  onFrame(run: () => void) { this.frames.add(run); }

  /** The renderer draws the picture of this media time now (Engine.followPicture). */
  picture(time: number) {
    this.shown = time; this.lastPicture = performance.now();
    for (const run of this.frames) run();
  }

  /** Media seconds until the picture at `time` is on screen; negative once it has passed. */
  ahead(time: number): number {
    return mediaDelta(time, this.shown, this.video.duration, this.video.loop);
  }

  /** The copy really runs ahead right now. */
  get running(): boolean {
    const { copy, video } = this;
    return this.verified && !this.dead && !video.paused && !video.seeking && !copy.paused && !copy.seeking
      && copy.readyState >= 2 && this.ahead(copy.currentTime) > 0.03;
  }

  /** What to compute from: the copy, the visible video, or null while the copy is only catching up. */
  source(): HTMLVideoElement | null {
    if (this.running) { this.engaged = true; return this.copy; }
    if (this.engaged && !this.dead && !this.video.paused && performance.now() - this.lastSeek < SEEK_PAUSE_MS) return null;
    this.engaged = false;
    return this.video;
  }

  /** Follow the measured time from capture to a usable result, in wall-clock ms. */
  latency(ms: number) {
    const need = 0.12 + 1.25 * ms / 1000 * this.video.playbackRate;
    if (need > 2 * LEAD_MAX) return; // the model was still compiling
    const want = Math.min(LEAD_MAX, this.video.duration * 0.4, Math.max(LEAD_MIN, need));
    this.lead = want > this.lead ? want : this.lead + (want - this.lead) * 0.05;
  }

  private steer() {
    const { copy, video } = this;
    if (this.dead || video.paused || video.seeking || copy.readyState < 1) return;
    const ahead = this.ahead(copy.currentTime), drift = ahead - this.lead, now = performance.now();
    // A copy that is ahead but not enough only plays faster: a seek would leave a stretch without results.
    if ((drift > SEEK_DRIFT || (drift < -SEEK_DRIFT && ahead < LEAD_MIN)) && !copy.seeking && now - this.lastSeek > SEEK_PAUSE_MS) {
      this.lastSeek = now;
      const target = this.shown + this.lead;
      copy.currentTime = video.loop ? target % video.duration : Math.min(target, video.duration);
    }
    const rate = video.playbackRate * Math.min(1.25, Math.max(0.8, 1 - (Math.abs(drift) < 0.04 ? 0 : drift)));
    if (Math.abs(copy.playbackRate - rate) > 0.03 * video.playbackRate) copy.playbackRate = Math.min(16, Math.max(0.0625, rate));
    if (copy.paused && !copy.ended) copy.play().catch(() => { /* paused again, or refused: the direct path stays */ });
  }

  stop() {
    this.events.abort();
    this.video.cancelVideoFrameCallback(this.callback);
    this.frames.clear();
    this.dead = true;
    this.onVerified = null;
    this.copy.pause();
    this.copy.removeAttribute('src');
    this.copy.load();
  }
}

/** Results computed for media times, picked when their picture is on screen. */
export class MediaTimeline<T> {
  private items: { time: number; value: T }[] = [];
  private readonly ahead: (time: number) => number;
  constructor(ahead: (time: number) => number) { this.ahead = ahead; }

  get size() { return this.items.length; }
  put(time: number, value: T) {
    const at = this.ahead(time);
    let i = this.items.length;
    while (i > 0 && this.ahead(this.items[i - 1].time) > at) i--;
    this.items.splice(i, 0, { time, value });
  }
  clear() { this.items.length = 0; }
  newest(): T | null { return this.items.at(-1)?.value ?? null; }

  /** The result closest to the picture on screen, within `tolerance` seconds. Between two results no
   * more than `bridge` seconds apart it is the closer one: a slow device cannot do every picture. */
  near(tolerance: number, bridge = 0): T | null {
    while (this.items.length > 1 && this.ahead(this.items[1].time) <= 0) this.items.shift();
    const at = this.items.map(item => this.ahead(item.time));
    if (!at.length) return null;
    const i = at.length > 1 && Math.abs(at[1]) < Math.abs(at[0]) ? 1 : 0;
    return Math.abs(at[i]) <= tolerance || (at.length > 1 && at[0] <= 0 && at[1] - at[0] <= bridge) ? this.items[i].value : null;
  }

  /** Takes the result to switch to now: each one holds from half-way after the one before it. */
  take(previous: number | null): T | null {
    let due: T | null = null;
    while (this.items.length) {
      const { time, value } = this.items[0], at = this.ahead(time);
      const gap = previous === null ? Infinity : Math.max(0, at - this.ahead(previous));
      if (at > Math.min(gap / 2, 0.25)) break;
      this.items.shift();
      due = value;
      previous = time;
    }
    return due;
  }
}
