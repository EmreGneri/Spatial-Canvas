import { inpaintMaskedPhoto } from './photo-inpaint.ts';
import { resampleBilinear } from './silhouette.ts';
import type { ShellMeshData } from './mesh.ts';

/** Depth units (0..1). A smaller step is a slope of one surface, not an edge. */
const STEP = 0.07;
/** Local colour deviation of the visible background (sRGB). Above it a smooth fill would be a blotch. */
const PLAIN = 0.045;

export interface HiddenSurfaceInput {
  depth: Float32Array; width: number; height: number;
  /** Subject confidence on the depth grid, when a segmentation exists. */
  mask?: Float32Array | null;
  rgb: Float32Array; rgbWidth: number; rgbHeight: number;
}
export interface HiddenSurface {
  width: number; height: number;
  /** Continued background depth. Never in front of the photo's own surface. */
  depth: Float32Array;
  /** 1 where the subject hides a background plain enough to continue. Elsewhere the photo stays as it was. */
  covered: Uint8Array;
  /** sRGB, 0..1. */
  rgb: Float32Array;
  /**
   * RGBA for `tornAt` (sourceColor.ts). Red: nearest depth around the sample. Green: how surely the
   * step beside it is a subject in front of the background, 0 where `covered` is 0.
   */
  edges: Uint8Array;
}

/** Sliding minimum (sign 1) or maximum (sign -1) of one line, window [from, from + length). */
function slide(input: Float32Array, output: Float32Array, start: number, stride: number, count: number,
  from: number, length: number, sign: number, queue: Int32Array) {
  let head = 0, tail = 0, next = 0;
  for (let i = 0; i < count; i++) {
    const end = Math.min(count - 1, i + from + length - 1);
    for (; next <= end; next++) {
      const value = sign * input[start + next * stride];
      while (tail > head && sign * input[start + queue[tail - 1] * stride] >= value) tail--;
      queue[tail++] = next;
    }
    while (queue[head] < i + from) head++;
    output[start + i * stride] = input[start + queue[head] * stride];
  }
}

function box(input: Float32Array, width: number, height: number, radius: number, sign: number) {
  const pass = new Float32Array(input.length), output = new Float32Array(input.length);
  const queue = new Int32Array(Math.max(width, height));
  for (let y = 0; y < height; y++) slide(input, pass, y * width, 1, width, -radius, radius * 2 + 1, sign, queue);
  for (let x = 0; x < width; x++) slide(pass, output, x, width, height, -radius, radius * 2 + 1, sign, queue);
  return output;
}

/** Objects in front of the background when no segmentation exists, or null when the depth has no clear ones. */
function nearObjects(depth: Float32Array, top: Float32Array, bottom: Float32Array, w: number, h: number) {
  // A horizontal opening removes everything nearer than both of its sides, up to 70 % of the frame
  // wide. Ramps such as a floor or a wall pass unchanged.
  const span = Math.max(3, Math.round(w * 0.7)), last = w - span;
  const low = new Float32Array(w * h), open = new Float32Array(w * h), queue = new Int32Array(w);
  for (let y = 0; y < h; y++) {
    slide(depth, low, y * w, 1, w, 0, span, 1, queue);
    // Windows stay inside the frame, otherwise a subject at the border would survive.
    for (let x = last + 1; x < w; x++) low[y * w + x] = -1;
    slide(low, open, y * w, 1, w, 1 - span, span, -1, queue);
  }
  // The frame border has only one side, so a wall running toward it also passes this test.
  // Start at real edges, above their far side, and stay on that surface.
  const near = new Float32Array(w * h), stack: number[] = [];
  let size = 0;
  const add = (i: number) => { near[i] = 1; size++; stack.push(i); };
  const nearer = (i: number) => depth[i] - open[i] > STEP;
  for (let i = 0; i < near.length; i++) {
    if (nearer(i) && top[i] - bottom[i] > STEP * 1.7 && depth[i] - bottom[i] > STEP / 2) add(i);
  }
  while (stack.length) {
    const i = stack.pop()!, x = i % w;
    for (const j of [x > 0 ? i - 1 : i, x < w - 1 ? i + 1 : i, i >= w ? i - w : i, i < w * (h - 1) ? i + w : i]) {
      if (!near[j] && nearer(j) && Math.abs(depth[j] - depth[i]) < 0.03) add(j);
    }
  }
  // Mostly "object" means a room or a street, not a subject on a background.
  return size > 0 && size < near.length / 2 ? near : null;
}

/**
 * One photo shows nothing behind its subject. Continue the surrounding depth and colour there, as a
 * second surface that is only drawn when the camera leaves the front view. It is an estimate: smooth
 * by design, so that it never invents an object.
 */
export function buildHiddenSurface(input: HiddenSurfaceInput, size = 384): HiddenSurface | null {
  const scale = Math.min(1, size / Math.max(input.width, input.height));
  const w = Math.max(2, Math.round(input.width * scale)), h = Math.max(2, Math.round(input.height * scale));
  const fit = (a: Float32Array) => resampleBilinear(a, input.width, input.height, w, h);
  const depth = fit(input.depth), mask = input.mask ? fit(input.mask) : null;

  const radius = Math.max(2, Math.round(Math.max(w, h) * 0.026));
  const top = box(depth, w, h, radius, -1), bottom = box(depth, w, h, radius, 1);
  const near = mask?.some(v => v >= 0.3) ? mask.map(v => Number(v >= 0.3)) : nearObjects(depth, top, bottom, w, h);
  if (!near) return null;
  // Matting and depth both blur the contour; its mixed pixels are not background.
  const grown = box(near, w, h, Math.max(2, Math.round(Math.max(w, h) * 0.018)), -1);
  let known = false;
  for (let i = 0; i < grown.length && !known; i++) known = grown[i] === 0;
  if (!known) return null;

  const rgb = new Float32Array(w * h * 3), packed = new Float32Array(w * h * 3);
  const sx = input.rgbWidth / w, sy = input.rgbHeight / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < w; x++) {
      const to = (y * w + x) * 3, x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
      const n = (x1 - x0) * (y1 - y0);
      for (let v = y0; v < y1; v++) for (let u = x0; u < x1; u++) {
        const from = (v * input.rgbWidth + u) * 3;
        rgb[to] += input.rgb[from]; rgb[to + 1] += input.rgb[from + 1]; rgb[to + 2] += input.rgb[from + 2];
      }
      rgb[to] /= n; rgb[to + 1] /= n; rgb[to + 2] /= n;
      packed[to] = depth[y * w + x];
    }
  }
  // The estimate is only as good as its surroundings are plain. Carry their local deviation into the hole.
  const reach = Math.max(2, Math.round(Math.max(w, h) * 0.02));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (grown[i]) continue;
    let sum = 0, count = 0;
    for (const j of [Math.max(0, x - reach) - x, Math.min(w - 1, x + reach) - x,
      (Math.max(0, y - reach) - y) * w, (Math.min(h - 1, y + reach) - y) * w]) {
      if (grown[i + j]) continue;
      for (let k = 0; k < 3; k++) sum += Math.abs(rgb[(i + j) * 3 + k] - rgb[i * 3 + k]);
      count += 3;
    }
    packed[i * 3 + 1] = count ? sum / count : 0;
  }
  const filled = inpaintMaskedPhoto(rgb, w, h, grown), far = inpaintMaskedPhoto(packed, w, h, grown);
  const hidden = new Float32Array(w * h), covered = new Uint8Array(w * h), edges = new Uint8Array(w * h * 4);
  const ramp = (value: number, from: number, to: number) => Math.max(0, Math.min(1, (value - from) / (to - from)));
  for (let i = 0; i < hidden.length; i++) {
    hidden[i] = Math.min(far[i * 3], depth[i] - 0.004);
    // Beside the subject the photo itself is the background. There is nothing to add.
    covered[i] = Number(grown[i] > 0 && top[i] - far[i * 3] > STEP && far[i * 3 + 1] < PLAIN);
    edges[i * 4] = Math.round(255 * top[i]);
    edges[i * 4 + 3] = 255;
    // Only where the far side is the background: an arm over the body keeps its connection.
    if (!covered[i] || bottom[i] - far[i * 3] > STEP) continue;
    edges[i * 4 + 1] = Math.round(255 * ramp(top[i] - bottom[i], STEP, STEP * 1.7));
  }
  return { width: w, height: h, depth: hidden, covered, rgb: filled, edges };
}

/** The covered part as a grid of triangles, on the same coordinates as the photo surface. */
export function hiddenShell(surface: HiddenSurface, worldHeight: number, depthRange: number, aspect: number,
  cameraDistance: number, gridSize = 160): ShellMeshData | null {
  const { width, height, depth, covered } = surface, side = gridSize + 1, count = side * side;
  const positions = new Float32Array(count * 3), uvs = new Float32Array(count * 2), normals = new Float32Array(count * 3);
  const z = resampleBilinear(depth, width, height, gridSize, gridSize);
  const used = new Uint8Array(count), indices: number[] = [];
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const i = y * side + x, u = x / gridSize, v = y / gridSize;
    const world = (z[Math.min(gridSize - 1, y) * gridSize + Math.min(gridSize - 1, x)] - 0.5) * depthRange;
    const ray = cameraDistance ? 1 - world / cameraDistance : 1;
    positions.set([(u - 0.5) * worldHeight * aspect * ray, (0.5 - v) * worldHeight * ray, world], i * 3);
    uvs.set([u, 1 - v], i * 2);
    const px = Math.min(width - 1, Math.floor(u * width)), py = Math.min(height - 1, Math.floor(v * height));
    used[i] = covered[py * width + px];
  }
  for (let y = 0; y < gridSize; y++) for (let x = 0; x < gridSize; x++) {
    const a = y * side + x, b = a + 1, c = a + side, d = c + 1;
    if (used[a] || used[b] || used[c] || used[d]) indices.push(a, c, b, b, c, d);
  }
  if (!indices.length) return null;
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const i = y * side + x, l = (y * side + Math.max(0, x - 1)) * 3, r = (y * side + Math.min(gridSize, x + 1)) * 3;
    const t = (Math.max(0, y - 1) * side + x) * 3, b = (Math.min(gridSize, y + 1) * side + x) * 3;
    const nx = -(positions[r + 2] - positions[l + 2]) / (positions[r] - positions[l]);
    const ny = -(positions[t + 2] - positions[b + 2]) / (positions[t + 1] - positions[b + 1]);
    const length = Math.hypot(nx, ny, 1);
    normals.set([nx / length, ny / length, 1 / length], i * 3);
  }
  return { positions, uvs, normals, shell: new Float32Array(count).fill(1), indices: Uint32Array.from(indices) };
}
