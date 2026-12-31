import { resampleBilinear } from '../reconstruction/silhouette.ts';

/**
 * Geometry for the pictures between two depth maps.
 *
 * On an integrated GPU that also draws the scene the depth network manages ~3 pictures a second: an arm moved
 * on while its relief stood still for 0.3 s. The copy of the video that plays ahead delivers BOTH depth maps
 * before the pictures between them are on screen, and the mask worker has read those pictures already. So the
 * two maps are carried along the motion of the picture, one forward and one backward, and met by time and by
 * how well each fits; the person ends exactly at the picture's own mask. CPU only, in a worker.
 * Against each picture's own depth, inside the person (docs/benchmarks/video-latency.md): sign language, a
 * map every 320 ms: mean error 3.7 -> 2.5 % of the depth range, 1.8 % being the noise of the network.
 */
export interface Plane { data: Float32Array; width: number; height: number }
export interface BetweenKey { depth: Plane; luma: Plane; mask: Plane | null }
export interface BetweenPicture { time: number; luma: Plane; mask: Plane | null }
export interface BetweenInput { from: BetweenKey; to: BetweenKey; fromTime: number; toTime: number; pictures: BetweenPicture[] }

/** Longest side of the grid the motion is followed on. */
const MOTION_EDGE = 192;
const LEVELS = 4, REACH = 4;
/** Side of a matched block on that grid. */
export const CELL = 4;

/** Brightness of a picture on the motion grid. */
export function motionLuma(image: { data: Uint8ClampedArray; width: number; height: number }): Plane {
  const { data, width, height } = image, luma = new Float32Array(width * height);
  for (let i = 0, k = 0; i < luma.length; i++, k += 4) luma[i] = data[k] * 0.3 + data[k + 1] * 0.59 + data[k + 2] * 0.11;
  const scale = Math.min(1, MOTION_EDGE / Math.max(width, height));
  const w = Math.max(8 * CELL, Math.round(width * scale)), h = Math.max(8 * CELL, Math.round(height * scale));
  return { data: resampleBilinear(luma, width, height, w, h), width: w, height: h };
}

function half({ data, width, height }: Plane): Plane {
  const w = width >> 1, h = height >> 1, out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const k = 2 * y * width + 2 * x;
    out[y * w + x] = (data[k] + data[k + 1] + data[k + width] + data[k + width + 1]) / 4;
  }
  return { data: out, width: w, height: h };
}

export const pyramid = (luma: Plane): Plane[] => {
  const levels = [luma];
  while (levels.length < LEVELS) levels.push(half(levels[levels.length - 1]));
  return levels;
};

const clamp = (v: number, max: number) => v < 0 ? 0 : v > max ? max : v;

/** Middle of nine: one wrong vector does not survive its neighbours. */
function median(a: Float32Array, w: number, h: number): Float32Array {
  const out = new Float32Array(a.length), nine = new Float32Array(9);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let k = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const value = a[clamp(y + dy, h - 1) * w + clamp(x + dx, w - 1)];
      let j = k++;
      while (j > 0 && nine[j - 1] > value) { nine[j] = nine[j - 1]; j--; }
      nine[j] = value;
    }
    out[y * w + x] = nine[4];
  }
  return out;
}

export interface Motion { u: Float32Array; v: Float32Array }

/**
 * Where each point of `a` is in `b`, in grid pixels: blocks matched from coarse to fine. `near` (grid of
 * `a[0]`) limits it to the subject; everything else stays where it is.
 */
export function follow(a: Plane[], b: Plane[], near: Float32Array | null): Motion {
  let u: Float32Array = new Float32Array(0), v = u, cw = 0, ch = 0;
  for (let level = LEVELS - 1; level >= 0; level--) {
    const { data: A, width: w, height: h } = a[level], B = b[level].data, W = a[0].width;
    const nw = Math.ceil(w / CELL), nh = Math.ceil(h / CELL), nu = new Float32Array(nw * nh), nv = new Float32Array(nw * nh);
    for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
      const cx = Math.min(w - 1, x * CELL + 2), cy = Math.min(h - 1, y * CELL + 2);
      if (near && !near[Math.min(a[0].height - 1, cy << level) * W + Math.min(W - 1, cx << level)]) continue;
      const inside = cx >= REACH && cy >= REACH && cx + REACH < w && cy + REACH < h;
      let best = Infinity, bu = 0, bv = 0;
      const attempt = (dx: number, dy: number) => {
        let cost = (Math.abs(dx) + Math.abs(dy)) * 4; // flat areas stay where they are
        if (inside && cx + dx >= REACH && cy + dy >= REACH && cx + dx + REACH < w && cy + dy + REACH < h) {
          for (let ry = -REACH; ry <= REACH && cost < best; ry += 2) {
            const i = (cy + ry) * w + cx, j = i + dy * w + dx;
            cost += Math.abs(A[i - 4] - B[j - 4]) + Math.abs(A[i - 2] - B[j - 2]) + Math.abs(A[i] - B[j]) + Math.abs(A[i + 2] - B[j + 2]) + Math.abs(A[i + 4] - B[j + 4]);
          }
        } else for (let ry = -REACH; ry <= REACH; ry += 2) for (let rx = -REACH; rx <= REACH; rx += 2) {
          const ax = clamp(cx + rx, w - 1), ay = clamp(cy + ry, h - 1);
          cost += Math.abs(A[ay * w + ax] - B[clamp(ay + dy, h - 1) * w + clamp(ax + dx, w - 1)]);
        }
        if (cost < best) { best = cost; bu = dx; bv = dy; }
      };
      attempt(0, 0);
      if (cw) for (let k = 0; k < 5; k++) {
        const p = clamp((y >> 1) + (k === 3 ? 1 : k === 4 ? -1 : 0), ch - 1) * cw + clamp((x >> 1) + (k === 1 ? 1 : k === 2 ? -1 : 0), cw - 1);
        attempt(u[p] * 2, v[p] * 2);
      }
      const r = cw ? 1 : 3, su = bu, sv = bv;
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (dx || dy) attempt(su + dx, sv + dy);
      nu[y * nw + x] = bu; nv[y * nw + x] = bv;
    }
    u = median(nu, nw, nh); v = median(nv, nw, nh); cw = nw; ch = nh;
  }
  const { width, height } = a[0];
  return { u: resampleBilinear(u, cw, ch, width, height), v: resampleBilinear(v, cw, ch, width, height) };
}

/** `step`, then `rest`: displacement from a picture to the far one through its neighbour. */
export function chain(step: Motion, rest: Motion | null, width: number, height: number, near: Float32Array | null): Motion {
  if (!rest) return step;
  const u = new Float32Array(width * height), v = new Float32Array(width * height);
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i++) {
    if (near && !near[i]) continue;
    const px = clamp(x + step.u[i], width - 1), py = clamp(y + step.v[i], height - 1), x0 = px | 0, y0 = py | 0, fx = px - x0, fy = py - y0;
    const k = y0 * width + x0, r = x0 < width - 1 ? 1 : 0, d = y0 < height - 1 ? width : 0;
    const a = (1 - fx) * (1 - fy), b = fx * (1 - fy), c = (1 - fx) * fy, g = fx * fy;
    u[i] = step.u[i] + rest.u[k] * a + rest.u[k + r] * b + rest.u[k + d] * c + rest.u[k + d + r] * g;
    v[i] = step.v[i] + rest.v[k] * a + rest.v[k + r] * b + rest.v[k + d] * c + rest.v[k + d + r] * g;
  }
  return { u, v };
}

/** Points marked 2 take the value of the nearest point marked 1. */
export function spread(out: Float32Array, known: Uint8Array, width: number) {
  let edge: number[] = [];
  for (let i = 0; i < out.length; i++) if (known[i] === 1 && (known[i - 1] === 2 || known[i + 1] === 2 || known[i - width] === 2 || known[i + width] === 2)) edge.push(i);
  while (edge.length) {
    const next: number[] = [];
    for (const i of edge) for (const k of [i % width ? i - 1 : -1, (i + 1) % width ? i + 1 : -1, i - width, i + width]) {
      if (known[k] !== 2) continue;
      known[k] = 1; out[k] = out[i]; next.push(k);
    }
    edge = next;
  }
}

/** Points within `reach` of the subject. */
export function around(mask: Plane, width: number, height: number, reach: number): Float32Array {
  const m = resampleBilinear(mask.data, mask.width, mask.height, width, height), row = new Float32Array(m.length), out = new Float32Array(m.length);
  for (let y = 0; y < height; y++) for (let x = 0, last = -Infinity; x < width + reach; x++) {
    if (x < width && m[y * width + x] >= 0.2) last = x;
    if (x >= reach && x - last <= 2 * reach) row[y * width + x - reach] = 1;
  }
  for (let x = 0; x < width; x++) for (let y = 0, last = -Infinity; y < height + reach; y++) {
    if (y < height && row[y * width + x]) last = y;
    if (y >= reach && y - last <= 2 * reach) out[(y - reach) * width + x] = 1;
  }
  return out;
}

/** Depth of every picture, on the grid of `to`. */
export function depthBetween({ from, to, fromTime, toTime, pictures }: BetweenInput): Float32Array[] {
  const { width: gw, height: gh } = from.luma, { width, height } = to.depth, n = pictures.length, size = width * height;
  const masked = !!from.mask && !!to.mask && pictures.every(p => p.mask);
  const lumas = [from.luma, ...pictures.map(p => p.luma), to.luma].map(pyramid);
  const near = pictures.map(p => masked ? around(p.mask!, gw, gh, 2 * CELL) : null);
  const toFrom: Motion[] = [], toEnd: Motion[] = [];
  for (let i = 1; i <= n; i++) toFrom[i] = chain(follow(lumas[i], lumas[i - 1], near[i - 1]), toFrom[i - 1] ?? null, gw, gh, near[i - 1]);
  for (let i = n; i >= 1; i--) toEnd[i] = chain(follow(lumas[i], lumas[i + 1], near[i - 1]), toEnd[i + 1] ?? null, gw, gh, near[i - 1]);
  // Everything on the grid of the result: one position then reads brightness, depth and mask together.
  const grid = ({ data, width: w, height: h }: Plane) => resampleBilinear(data, w, h, width, height);
  const ends = [from, to].map(key => ({ depth: grid(key.depth), luma: grid(key.luma), mask: masked ? grid(key.mask!) : null }));
  const sx = width / gw, sy = height / gh, column = Float64Array.from({ length: width }, (_, x) => clamp((x + 0.5) / sx - 0.5, gw - 1));
  return pictures.map((picture, p) => {
    const t = (picture.time - fromTime) / (toTime - fromTime), out = new Float32Array(size), known = new Uint8Array(size);
    const luma = picture.luma.data, mask = masked ? grid(picture.mask!) : null, close = near[p], field = [toFrom[p + 1], toEnd[p + 1]];
    const value = [0, 0], weight = [0, 0], inside = [false, false];
    for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i++) {
      const gx = column[x], gy = clamp((y + 0.5) / sy - 0.5, gh - 1), gx0 = gx | 0, gy0 = gy | 0, q = gy0 * gw + gx0;
      if (close && !close[q]) { out[i] = ends[0].depth[i] * (1 - t) + ends[1].depth[i] * t; continue; } // not drawn
      const person = !!mask && mask[i] >= 0.5, gfx = gx - gx0, gfy = gy - gy0, qr = q + (gx0 < gw - 1 ? 1 : 0), qd = gy0 < gh - 1 ? gw : 0;
      const ga = (1 - gfx) * (1 - gfy), gb = gfx * (1 - gfy), gc = (1 - gfx) * gfy, gg = gfx * gfy;
      const here = luma[q] * ga + luma[qr] * gb + luma[q + qd] * gc + luma[qr + qd] * gg;
      for (let e = 0; e < 2; e++) {
        const end = ends[e], { u, v } = field[e];
        const px = clamp(x + (u[q] * ga + u[qr] * gb + u[q + qd] * gc + u[qr + qd] * gg) * sx, width - 1);
        const py = clamp(y + (v[q] * ga + v[qr] * gb + v[q + qd] * gc + v[qr + qd] * gg) * sy, height - 1);
        const x0 = px | 0, y0 = py | 0, fx = px - x0, fy = py - y0, k = y0 * width + x0, r = x0 < width - 1 ? 1 : 0, d = y0 < height - 1 ? width : 0;
        const a = (1 - fx) * (1 - fy), b = fx * (1 - fy), c = (1 - fx) * fy, g = fx * fy;
        const read = end.luma, miss = Math.abs(read[k] * a + read[k + r] * b + read[k + d] * c + read[k + d + r] * g - here) + 6, z = end.depth, m = end.mask;
        value[e] = z[k] * a + z[k + r] * b + z[k + d] * c + z[k + d + r] * g;
        weight[e] = (e ? t : 1 - t) / (miss * miss);
        inside[e] = person && m![k] * a + m![k + r] * b + m![k + d] * c + m![k + d + r] * g >= 0.5;
      }
      if (person) {
        known[i] = inside[0] || inside[1] ? 1 : 2; // 2: only background was found there
        if (inside[0] !== inside[1]) weight[inside[0] ? 1 : 0] = 0;
      }
      out[i] = (value[0] * weight[0] + value[1] * weight[1]) / (weight[0] + weight[1]);
    }
    if (masked) spread(out, known, width);
    return out;
  });
}
