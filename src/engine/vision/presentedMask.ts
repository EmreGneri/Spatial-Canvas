import { refineMovingMask } from './movingMask.ts';
import { estimateMaskShift, prepareMaskShift } from './liveMask.ts';

export interface MaskAnchor {
  data: Float32Array;
  width: number;
  height: number;
  colorFrame: { data: Uint8ClampedArray; width: number; height: number };
  mediaTime: number;
}

/** Longest gap (s) over which a silhouette without a whole-body match may still be shown. */
const RECENT_MASK = 0.1;

export function alignPresentedMask(anchor: MaskAnchor, frame: MaskAnchor['colorFrame'], time: number) {
  if (!Number.isFinite(time) || time < anchor.mediaTime - 0.05) return null;
  const shift = estimateMaskShift(anchor, anchor.colorFrame, frame);
  return shift && !shift.lost ? shift : null;
}

/** Measure motion from the original capture on each decoded frame, without
 * queueing inference or repeatedly resampling the mask. */
export function createPresentedMaskTracker(video: HTMLVideoElement, getAnchor: (time: number) => MaskAnchor | null,
  present: (mask: MaskAnchor | null, dx: number, dy: number, lost: boolean) => void,
  refresh?: (frame: ImageData, time: number) => void,
  initialSize?: () => {width: number; height: number} | null,
  /** What is on screen when that is not the element's newest picture (cameraDelay.ts). */
  shown?: () => CanvasImageSource | null) {
  let tracking = false;
  let ctx: CanvasRenderingContext2D | null = null;
  let previous = -Infinity;
  let pixels: ImageData | null = null;
  let capture: MaskAnchor | undefined;
  let match: ReturnType<typeof prepareMaskShift> = null;
  function readFrame(width: number, height: number) {
    ctx ??= document.createElement('canvas').getContext('2d',{willReadFrequently:false});
    if (!ctx) return null;
    if (ctx.canvas.width !== width) ctx.canvas.width = width;
    if (ctx.canvas.height !== height) ctx.canvas.height = height;
    try {
      ctx.drawImage(shown?.() ?? video,0,0,width,height);
      return ctx.getImageData(0,0,width,height);
    } catch {
      return null;
    }
  }
  return function update(time: number, frameNumber: number) {
    const ready = !video.seeking && video.readyState >= 2;
    const anchor = ready ? getAnchor(time) : null;
    if (!anchor) {
      if (tracking) present(null,0,0,false);
      tracking = false;
      capture = undefined;
      match = null;
      previous = -Infinity;
      pixels = null;
      if (!ready || !initialSize || !refresh) return;
      const size = initialSize();
      if (!size) return;
      const frame = readFrame(size.width, size.height);
      if (frame) refresh(frame, time);
      return;
    }
    const same = capture?.data === anchor.data && capture.colorFrame.data === anchor.colorFrame.data
      && capture.mediaTime === anchor.mediaTime && capture.width === anchor.width && capture.height === anchor.height
      && capture.colorFrame.width === anchor.colorFrame.width && capture.colorFrame.height === anchor.colorFrame.height;
    const newFrame = previous !== frameNumber;
    if (!newFrame && same) return;
    if (newFrame) pixels = null;
    previous = frameNumber;
    tracking = true;
    if (!Number.isFinite(time) || time < anchor.mediaTime - 0.05) return present(null,0,0,true);
    const {width,height} = anchor.colorFrame;
    // A result arriving within the same decoded frame only changes the mask.
    // Avoid synchronously reading the GPU a second time for identical pixels.
    if (!pixels || pixels.width !== width || pixels.height !== height) pixels = readFrame(width,height);
    const frame = pixels;
    if (!frame) return present(null,0,0,true);
    // Reuse the same readback for independent limb motion between depth jobs.
    if (newFrame) refresh?.(frame, time);
    if (anchor.colorFrame === frame) {
      match = null;
      // Remember this presentation so the next render tick is a no-op.
      capture = anchor;
      return present(anchor,0,0,false);
    }
    if (!same || !match) {
      capture = anchor;
      match = prepareMaskShift(anchor, anchor.colorFrame);
    }
    if (!match) return present(null,0,0,true);
    const shift = match(frame);
    if (shift && !shift.lost) {
      const aligned = refineMovingMask(anchor, frame, shift.dx, shift.dy);
      present(aligned,shift.dx,shift.dy,false);
    }
    // Fast limbs or a passer-by can defeat the whole-mask match between neighbouring pictures. The
    // silhouette is then only a few frames old: follow it patch by patch instead of falling back
    // to the far older depth picture. A cut has no such continuity.
    else if (shift && !shift.cut && time - anchor.mediaTime <= RECENT_MASK)
      present(refineMovingMask(anchor, frame, 0, 0),0,0,false);
    else present(null,0,0,true);
  };
}
