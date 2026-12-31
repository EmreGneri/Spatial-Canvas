/**
 * The decoded picture a playing video shows now, labelled with its own media time in microseconds.
 *
 * Firefox (162) writes whole SECONDS into `new VideoFrame(video).timestamp`: 1 for every picture from 1.0 to
 * 2.0 s. Read as microseconds, every mask and depth map looked current and every picture looked unchanged,
 * so the screen got one new picture a second. Its frame callbacks name the true time, but only ~25 a second;
 * `totalVideoFrames` counts every picture as it is shown. Callback time + pictures counted since = the label
 * (numbered clips, 30/60 fps, idle and busy page: 94-98 % exact, the rest nearly always one picture off).
 */
let clock: 'unknown' | 'exact' | 'seconds' = 'unknown';
interface Count { shown: number; time: number; step: number }
const counts = new WeakMap<HTMLVideoElement, Count>();

/** Below this a stamp is the first picture or a count of seconds (a video of more than an hour). */
const MIN_STAMP = 4000;
/** A callback further than this from the element's clock is about another turn of the loop. */
const NEAR_S = 0.1;
/** A count further than this from the element's clock is from before a seek. */
const SEEK_S = 0.25;

/**
 * Time of a frame callback inside the clip. In Firefox it goes on counting when a looping clip starts again.
 * Safari leaves it at 0 for every picture of a camera (WebKit MediaPlayerPrivateMediaStreamAVFObjC), so the
 * live loop took each picture for the one before and computed the depth only once: the element's clock then.
 */
export function callbackTime(video: HTMLVideoElement, { mediaTime }: { mediaTime: number }): number {
  if (video.srcObject && !mediaTime) return video.currentTime;
  if (!Number.isFinite(video.duration) || !(video.duration > 0)) return mediaTime;
  const time = mediaTime % video.duration;
  return video.duration - time < 1e-3 ? 0 : time;
}

/** Distance from the element's clock, the short way round a loop. */
function offClock(video: HTMLVideoElement, time: number): number {
  const gap = Math.abs(time - video.currentTime);
  return video.duration > 0 && Number.isFinite(video.duration) ? Math.min(gap, video.duration - gap) : gap;
}

/** Counts the pictures of `video` where their stamps are useless; elsewhere it ends at the first good stamp. */
export function followPictures(video: HTMLVideoElement, signal: AbortSignal) {
  const onPicture: VideoFrameRequestCallback = (_now, metadata) => {
    if (signal.aborted) return;
    if (clock === 'unknown') {
      try {
        const frame = new VideoFrame(video);
        if (frame.timestamp >= MIN_STAMP) clock = 'exact';
        else if (callbackTime(video, metadata) > 0.05) clock = 'seconds';
        frame.close();
      } catch { /* no picture right now */ }
    }
    if (clock === 'exact') return;
    video.requestVideoFrameCallback(onPicture);
    // Called early, the element still shows (and has counted) the picture before.
    if (clock !== 'seconds' || metadata.expectedDisplayTime > performance.now()) return;
    const time = callbackTime(video, metadata), shown = video.getVideoPlaybackQuality().totalVideoFrames;
    if (offClock(video, time) > NEAR_S) return;
    const last = counts.get(video), step = last ? (time - last.time) / (shown - last.shown) : 0;
    counts.set(video, { shown, time, step: step > 0 && step < SEEK_S ? step : last?.step ?? 0 });
  };
  video.requestVideoFrameCallback(onPicture);
}

/** Calls `run` for the next picture; where callbacks skip pictures, for every screen update (it may repeat one). */
export function onNextPicture(video: HTMLVideoElement, run: () => void) {
  if (clock === 'seconds') requestAnimationFrame(run); else video.requestVideoFrameCallback(run);
}

function countedTime(video: HTMLVideoElement): number {
  const last = counts.get(video);
  if (!last?.step) return video.currentTime;
  const mediaTime = last.time + (video.getVideoPlaybackQuality().totalVideoFrames - last.shown) * last.step;
  const time = callbackTime(video, { mediaTime });
  return offClock(video, time) > SEEK_S ? video.currentTime : time;
}

let scratch: OffscreenCanvasRenderingContext2D | null = null;
/** For a worker: the reduced pixels of a picture, which it closes. */
export function readPicture(frame: VideoFrame, width: number, height: number): ImageData {
  try {
    scratch ??= new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: false })!;
    if (scratch.canvas.width !== width) scratch.canvas.width = width;
    if (scratch.canvas.height !== height) scratch.canvas.height = height;
    scratch.drawImage(frame, 0, 0, width, height);
  } finally { frame.close(); }
  return scratch.getImageData(0, 0, width, height);
}

/** From the stamps of a camera, which may count from any moment, to its element's clock (microseconds). */
const cameraOffsets = new WeakMap<HTMLVideoElement, number>();

/** The picture on screen; the caller closes it. Throws while there is none, like `new VideoFrame(video)`. */
export function takePicture(video: HTMLVideoElement): VideoFrame {
  if (clock !== 'seconds') {
    const frame = new VideoFrame(video);
    if (!video.srcObject) return frame;
    let offset = cameraOffsets.get(video);
    if (offset === undefined) cameraOffsets.set(video, offset = Math.round(video.currentTime * 1e6) - frame.timestamp);
    try { return new VideoFrame(frame, { timestamp: frame.timestamp + offset }); } finally { frame.close(); }
  }
  // Tenths of a ms: a picture keeps one label whichever callback it was counted from.
  return new VideoFrame(video, { timestamp: Math.round(countedTime(video) * 1e4) * 100 });
}
