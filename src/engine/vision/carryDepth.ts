import { around, CELL, chain, follow, pyramid, spread, type Motion, type Plane } from './betweenDepth.ts';
import { resampleBilinear } from '../reconstruction/silhouette.ts';

/**
 * Camera: the relief of the picture on screen from a depth map that is older than it.
 *
 * A file can be read ahead (betweenDepth.ts), a camera cannot: when the network has answered, the hand has
 * moved on. The motion from each small picture to the one before it is kept, so an answer is carried along
 * all pictures that came after its own, and the person ends at the picture's own mask. CPU only, in a worker.
 * Against each picture's own depth, on the moving parts of a person (docs/benchmarks/video-latency.md): sign
 * language 28 -> 10 % of the depth range with a map every 0.33 s, fast arms 21 -> 7 %; 5 % is the network's noise.
 */
export interface CarryPicture { time: number; luma: Plane; mask: Plane | null }
export interface CarryKey extends CarryPicture { depth: Plane }

/** Pictures kept for an answer that is still on its way, about 2 s. */
const KEPT = 64;
/** Two pictures with stamps closer than this are the same one (seconds). */
const SAME = 1e-3;

interface Step { time: number; luma: Plane[]; near: Float32Array | null; toPrevious: Motion | null }

export class DepthCarrier {
  private steps: Step[] = [];
  private key: CarryKey | null = null;
  private toKey: Motion | null = null;

  /** `key`: a depth map that arrived since the last picture. Null until there is one. */
  next(picture: CarryPicture, key?: CarryKey | null): Float32Array | null {
    const { width, height } = picture.luma, before = this.steps.at(-1);
    if (before && (before.luma[0].width !== width || before.luma[0].height !== height || picture.time <= before.time)) this.reset();
    const last = this.steps.at(-1), luma = pyramid(picture.luma);
    const near = picture.mask && around(picture.mask, width, height, 2 * CELL);
    const step: Step = { time: picture.time, luma, near, toPrevious: last ? follow(luma, last.luma, near) : null };
    this.steps = [...this.steps.slice(1 - KEPT), step];
    if (key && key.luma.width === width && key.luma.height === height && key.time <= picture.time + SAME) {
      this.key = key;
      this.toKey = this.motionTo(key);
    } else if (this.key && step.toPrevious) this.toKey = chain(step.toPrevious, this.toKey, width, height, near);
    return this.key && carried(this.key, this.toKey, picture, near);
  }

  reset() { this.steps = []; this.key = this.toKey = null; }

  /** From the newest picture back to the key's; null: it is that picture. */
  private motionTo(key: CarryKey): Motion | null {
    const { width, height } = key.luma;
    this.steps = this.steps.filter(s => s.time >= key.time - SAME);
    const same = this.steps[0].time <= key.time + SAME;
    let total: Motion | null = null;
    this.steps.forEach((s, i) => {
      if (i === 0) total = same ? null : follow(s.luma, pyramid(key.luma), s.near);
      else total = chain(s.toPrevious!, total, width, height, s.near);
    });
    return total;
  }
}

/** `key.depth` where the motion says, on its own grid. */
function carried(key: CarryKey, motion: Motion | null, picture: CarryPicture, near: Float32Array | null): Float32Array {
  const { data: depth, width, height } = key.depth;
  if (!motion) return depth.slice();
  const { width: gw, height: gh } = picture.luma, grid = (p: Plane) => resampleBilinear(p.data, p.width, p.height, width, height);
  const mask = picture.mask && key.mask ? grid(picture.mask) : null, from = mask && grid(key.mask!);
  const sx = width / gw, sy = height / gh, out = new Float32Array(depth.length), known = new Uint8Array(depth.length);
  const clamp = (v: number, max: number) => v < 0 ? 0 : v > max ? max : v;
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i++) {
    const gx = clamp((x + 0.5) / sx - 0.5, gw - 1), gy = clamp((y + 0.5) / sy - 0.5, gh - 1), gx0 = gx | 0, gy0 = gy | 0, q = gy0 * gw + gx0;
    if (near && !near[q]) { out[i] = depth[i]; continue; } // not drawn
    const gfx = gx - gx0, gfy = gy - gy0, qr = q + (gx0 < gw - 1 ? 1 : 0), qd = gy0 < gh - 1 ? gw : 0;
    const ga = (1 - gfx) * (1 - gfy), gb = gfx * (1 - gfy), gc = (1 - gfx) * gfy, gg = gfx * gfy;
    const px = clamp(x + (motion.u[q] * ga + motion.u[qr] * gb + motion.u[q + qd] * gc + motion.u[qr + qd] * gg) * sx, width - 1);
    const py = clamp(y + (motion.v[q] * ga + motion.v[qr] * gb + motion.v[q + qd] * gc + motion.v[qr + qd] * gg) * sy, height - 1);
    const x0 = px | 0, y0 = py | 0, fx = px - x0, fy = py - y0, k = y0 * width + x0, r = x0 < width - 1 ? 1 : 0, d = y0 < height - 1 ? width : 0;
    const a = (1 - fx) * (1 - fy), b = fx * (1 - fy), c = (1 - fx) * fy, g = fx * fy;
    out[i] = depth[k] * a + depth[k + r] * b + depth[k + d] * c + depth[k + d + r] * g;
    // The person was not there in the key's picture: the nearest part of them that was.
    if (mask && mask[i] >= 0.5) known[i] = from![k] * a + from![k + r] * b + from![k + d] * c + from![k + d + r] * g >= 0.5 ? 1 : 2;
  }
  if (mask) spread(out, known, width);
  return out;
}
