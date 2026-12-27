import type { DepthEstimateOptions } from '../../depth.ts';
import type { SegmentationResult } from '../reconstruction/segmentation.ts';
import { LIVE_SCENE_CUT_LUMA_THRESHOLD, maskeKaydir } from './liveDepth.ts';

type RgbaFrame = { data: Uint8ClampedArray | Uint8Array; width: number; height: number };
/** Tracking grid (long side). The live colour frames are ~384 px; 96 is enough for a shift. */
const TRACK_GRID = 96;
/** Search radius as a fraction of the grid's long side (12 grid px). */
const TRACK_SEARCH = 0.125;
/**
 * Best match error relative to the template's own contrast (mean |luma - mean| inside the mask)
 * above which no shift explains the frame: the subject is no longer where the mask says.
 */
export const MASK_TRACK_LOST = 0.6;

export type MaskShift = { dx: number; dy: number; /** best error / template contrast */ error: number; lost: boolean;
  /** Only when lost: the whole picture changed, so nothing carries over from the old one. */ cut?: boolean };

function gridLuma(frame: RgbaFrame, gw: number, gh: number): Float32Array {
  const out = new Float32Array(gw * gh);
  for (let y = 0; y < gh; y++) {
    const sy = Math.min(frame.height - 1, Math.floor((y + 0.5) * frame.height / gh));
    for (let x = 0; x < gw; x++) {
      const k = (sy * frame.width + Math.min(frame.width - 1, Math.floor((x + 0.5) * frame.width / gw))) * 4;
      out[y * gw + x] = (0.299 * frame.data[k] + 0.587 * frame.data[k + 1] + 0.114 * frame.data[k + 2]) / 255;
    }
  }
  // 3x3 box blur: the coarse (step 2) search needs a cost that varies smoothly with the shift.
  const blur = new Float32Array(out.length);
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    let sum = 0, n = 0;
    for (let j = Math.max(0, y - 1); j <= Math.min(gh - 1, y + 1); j++) for (let i = Math.max(0, x - 1); i <= Math.min(gw - 1, x + 1); i++) { sum += out[j * gw + i]; n++; }
    blur[y * gw + x] = sum / n;
  }
  return blur;
}

/**
 * Where did the masked region of `from` (the frame the mask was computed on) move to in `to`?
 * Block matching of the masked pixels (zero-mean, so a lighting change is not motion) on a
 * small grid, coarse step 2 then refined. Returns the shift in mask-normalised units and the
 * match error; `lost` means no shift explains the frame (cut, occlusion, subject left).
 * Local motion is handled separately on the presented frame.
 */
export function estimateMaskShift(
  mask: { data: Float32Array; width: number; height: number }, from: RgbaFrame, to: RgbaFrame,
): MaskShift | null {
  if (from.width !== to.width || from.height !== to.height) return null;
  return prepareMaskShift(mask, from)?.(to) ?? null;
}

/** Keep the immutable capture and row spans for the lifetime of one mask. */
export function prepareMaskShift(
  mask: { data: Float32Array; width: number; height: number }, from: RgbaFrame,
) {
  const s = TRACK_GRID / Math.max(from.width, from.height);
  const gw = Math.max(8, Math.round(from.width * s)), gh = Math.max(8, Math.round(from.height * s));
  const a = gridLuma(from, gw, gh);
  const idx: number[] = [];
  let mean = 0;
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    const m = mask.data[Math.min(mask.height - 1, Math.floor((y + 0.5) * mask.height / gh)) * mask.width
      + Math.min(mask.width - 1, Math.floor((x + 0.5) * mask.width / gw))];
    if (m >= 0.5) {
      idx.push(y * gw + x); mean += a[y * gw + x];
    }
  }
  if (idx.length < 12) return null;
  mean /= idx.length;
  let contrast = 0;
  for (const i of idx) contrast += Math.abs(a[i] - mean);
  contrast = Math.max(1e-3, contrast / idx.length);
  const R = Math.round(TRACK_SEARCH * Math.max(gw, gh));
  // Half-open runs permit exact clipping at frame edges without per-pixel division.
  const runs: number[] = [];
  for (let k = 0; k < idx.length;) {
    const first = idx[k++], row = Math.floor(first / gw) * gw;
    let end = first + 1;
    while (end < row + gw && idx[k] === end) { k++; end++; }
    runs.push(row, first - row, end - row);
  }
  const visible = new Int32Array(runs.length);
  const prefix = new Float64Array(gw * gh + 1);
  return (to: RgbaFrame): MaskShift | null => {
    if (from.width !== to.width || from.height !== to.height) return null;
    const b = gridLuma(to, gw, gh);
    for (let i = 0; i < b.length; i++) prefix[i + 1] = prefix[i] + b[i];
    const cost = (dx: number, dy: number, limit = Infinity) => {
      let sum = 0, n = 0, mb = 0, count = 0;
      const offset = dy * gw + dx;
      for (let k = 0; k < runs.length; k += 3) {
        const row = runs[k];
        if (row + dy * gw < 0 || row + dy * gw >= b.length) continue;
        const first = row + Math.max(runs[k + 1], -dx);
        const end = row + Math.min(runs[k + 2], gw - dx);
        if (first >= end) continue;
        visible[count++] = first;
        visible[count++] = end;
        n += end - first;
        mb += prefix[end + offset] - prefix[first + offset];
      }
      if (n < idx.length * 0.6) return Infinity;
      mb /= n;
      for (let k = 0; k < count; k += 2) {
        for (let i = visible[k]; i < visible[k + 1]; i++) {
          sum += Math.abs(a[i] - mean - (b[i + offset] - mb));
        }
        if (sum / n > limit) return Infinity;
      }
      return sum / n;
    };
    let best = { dx: 0, dy: 0, e: cost(0, 0) };
    // Zero cost at the origin is unbeatable, including on repeated textures.
    if (best.e === 0) return { dx: 0, dy: 0, error: 0, lost: false };
    // Repeated texture can match a whole column. Avoid motion along an
    // unobservable axis by choosing the shortest equally good displacement.
    const consider = (dx: number, dy: number) => {
      const e = cost(dx, dy, best.e);
      if (e < best.e || (e === best.e && dx * dx + dy * dy < best.dx * best.dx + best.dy * best.dy)) {
        best = { dx, dy, e };
      }
    };
    for (let dy = -R; dy <= R; dy += 2) for (let dx = -R; dx <= R; dx += 2) {
      consider(dx, dy);
    }
    const c = best;
    for (let dy = c.dy - 1; dy <= c.dy + 1; dy++) for (let dx = c.dx - 1; dx <= c.dx + 1; dx++) {
      consider(dx, dy);
    }
    const error = best.e / contrast;
    // Do not drag a stationary, detailed torso along with a moving arm.
    if (error > 0.12 && contrast > 0.025) {
      let stationary = 0, shifted = 0, detailed = 0;
      const width = from.width, height = from.height;
      const dx = Math.round(best.dx * width / gw), dy = Math.round(best.dy * height / gh);
      for (const i of idx) {
        const x = Math.floor((i % gw + 0.5) * width / gw);
        const y = Math.floor((Math.floor(i / gw) + 0.5) * height / gh);
        if (x + 4 >= width || y + 4 >= height) continue;
        const p = (y * width + x) * 4;
        const red = from.data[p];
        if (Math.abs(red - from.data[p + 16]) + Math.abs(red - from.data[p + 16 * width]) < 24) continue;
        detailed++;
        const q = p + (dy * width + dx) * 4;
        if (Math.abs(red - to.data[p]) < 5 && Math.abs(from.data[p+1] - to.data[p+1]) < 5) stationary++;
        if (x+dx >= 0 && x+dx < width && y+dy >= 0 && y+dy < height &&
            Math.abs(red - to.data[q]) < 5 && Math.abs(from.data[p+1] - to.data[q+1]) < 5) shifted++;
      }
      if (stationary > idx.length * 0.18 && stationary > detailed * 0.45 && stationary >= shifted)
        return {dx:0,dy:0,error,lost:false};
    }
    // A moving limb can dominate mean absolute error. Before declaring a
    // cut, require a strong majority of the original pixels to agree on a
    // single translation. Clip outlier influence and never extrapolate.
    if (error > MASK_TRACK_LOST && contrast > 0.015) {
      let score = Infinity, mx = 0, my = 0;
      for (let y = best.dy - 3; y <= best.dy + 3; y++) {
        for (let x = best.dx - 3; x <= best.dx + 3; x++) {
          let sum = 0, agree = 0;
          const offset = y * gw + x;
          for (const i of idx) {
            if (i % gw + x < 0 || i % gw + x >= gw || i+offset < 0 || i+offset >= b.length) {
              sum += 0.05;
              continue;
            }
            const delta = Math.abs(a[i] - b[i+offset]);
            sum += Math.min(0.05, delta);
            if (delta < 0.025) agree++;
          }
          if (agree >= idx.length * 0.78 && sum < score) {
            score = sum; mx = x; my = y;
          }
        }
      }
      if (Number.isFinite(score)) return { dx: mx/gw, dy: my/gh, error: score/idx.length/contrast, lost: false };
    }
    if (error <= MASK_TRACK_LOST) return { dx: best.dx / gw, dy: best.dy / gh, error, lost: false };
    let changed = 0;
    for (let i = 0; i < b.length; i++) changed += Math.abs(a[i] - b[i]);
    return { dx: best.dx / gw, dy: best.dy / gh, error, lost: true, cut: changed / b.length > LIVE_SCENE_CUT_LUMA_THRESHOLD };
  };
}

/** The captured mask moved by `shift` (normalised); the captured data stays untouched. */
export function shiftLiveMask(
  mask: { data: Float32Array; width: number; height: number }, shift: { dx: number; dy: number },
): Float32Array {
  return maskeKaydir(mask.data, mask.width, mask.height, shift.dx * mask.width, shift.dy * mask.height);
}

export type LiveMaskResult = {
  data: Float32Array;
  width: number;
  height: number;
  model: SegmentationResult['model'] | 'david';
};

type MaskDependencies = {
  selection: DepthEstimateOptions['insanMaskesi'];
  /** 'foto' = BiRefNet chain (sidecar), 'video' = IS-Net (browser-only visitors). */
  quality?: 'foto' | 'video';
  segmentForeground: (
    source: HTMLCanvasElement, device: 'wasm' | 'webgpu', quality: 'foto' | 'video',
  ) => Promise<SegmentationResult>;
  applyDavidMask: (
    selection: DepthEstimateOptions['insanMaskesi'], source: HTMLCanvasElement,
    mask: Float32Array, width: number, height: number,
  ) => Promise<{ maske: Float32Array } | null>;
};

/** Keep the captured canvas unchanged until both models finish to align their edges. */
export async function captureLiveMask(
  source: HTMLCanvasElement,
  device: 'wasm' | 'webgpu' = 'webgpu',
  dependencies?: MaskDependencies,
): Promise<LiveMaskResult> {
  if (!dependencies) {
    const [{ segmentForeground }, { applyDavidMask, FOTO_KALITE }, { localModelAvailable }] = await Promise.all([
      import('../reconstruction/segmentation.ts'), import('../../depth.ts'), import('../sidecarClient.ts'),
    ]);
    // Video masks refresh repeatedly: the heavy BiRefNet + DAViD chain only runs on the
    // local sidecar. Browser-only visitors (Vercel) keep IS-Net and skip the 115 MB + 180 MB
    // downloads and multi-second browser inference per refresh.
    const yerel = await localModelAvailable('david-mask');
    dependencies = {
      segmentForeground, applyDavidMask,
      selection: yerel ? FOTO_KALITE.insanMaskesi : undefined,
      quality: yerel || await localModelAvailable('mask') ? 'foto' : 'video',
    };
  }
  const segmented = await dependencies.segmentForeground(source, device, dependencies.quality ?? 'foto');
  const david = await dependencies.applyDavidMask(
    dependencies.selection, source, segmented.mask, segmented.width, segmented.height,
  );
  return {
    data: david?.maske ?? segmented.mask,
    width: segmented.width,
    height: segmented.height,
    model: david ? 'david' : segmented.model,
  };
}
