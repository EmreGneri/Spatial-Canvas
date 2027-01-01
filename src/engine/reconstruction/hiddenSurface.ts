import { inpaintMaskedPhoto } from './photo-inpaint.ts';
import { resampleBilinear } from './silhouette.ts';
import { fillTexture, stepsInside } from './textureFill.ts';
import type { ShellMeshData } from './mesh.ts';

/** Depth units (0..1). A smaller step is a slope of one surface, not an edge. */
const STEP = 0.07;
/** Local colour deviation of the visible background (sRGB). Above it a smooth fill would be a blotch. */
const PLAIN = 0.045;
/** Depth difference across a few pixels that parts two surfaces of one object: a chin over hair, a hand over a coat. */
const STEEP = 0.1;
/** Tangent of the view angle (about 14 degrees) up to which a sheet behind a nearer part stays behind it. */
const PEEK = 0.25;

export interface HiddenSurfaceInput {
  depth: Float32Array; width: number; height: number;
  /** Subject confidence on the depth grid, when a segmentation exists. */
  mask?: Float32Array | null;
  rgb: Float32Array; rgbWidth: number; rgbHeight: number;
}
export interface HiddenLayer {
  width: number; height: number;
  /** Continued depth. Never in front of the photo's own surface. */
  depth: Float32Array;
  /** 1 where there is something to draw. Elsewhere the photo stays as it was. */
  covered: Uint8Array;
  /** sRGB, 0..1, `rgbWidth` × `rgbHeight`. */
  rgb: Float32Array;
  rgbWidth: number; rgbHeight: number;
}
/** The background behind the subject. */
export interface HiddenSurface extends HiddenLayer {
  /** The rest of the subject behind its nearer parts, in front of the background. */
  inner: HiddenLayer | null;
  /**
   * RGBA for `tornAt` (sourceColor.ts). Red: nearest depth around the sample. Green: how surely the
   * step beside it uncovers one of these layers, 0 where `covered` is 0. Blue: where the photo itself is nearer,
   * the depth halfway to the background. A sample beyond it is only a stretched copy of its colour; else 0.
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
 * Both sides of the steep steps inside `area`, each as a band that follows its own surface for `reach`
 * pixels: `near` hides something, `far` shows what it is. A slope belongs to neither. `steps`: from the edge.
 */
function stepSides(depth: Float32Array, area: Uint8Array, w: number, h: number, reach: number) {
  const low = box(depth.map((d, i) => area[i] ? d : 9), w, h, 2, 1), high = box(depth.map((d, i) => area[i] ? d : -9), w, h, 2, -1);
  const around = box(depth, w, h, 5, 1), ends = new Float32Array(w * h);
  for (let i = 0; i < ends.length; i++) {
    const step = high[i] - low[i];
    // The outer quarter of a step belongs to its side; pixels in between are blurred contour. What keeps falling
    // away right behind it is such a contour too, not the surface that the step uncovers.
    if (area[i] && step > STEEP && depth[i] - low[i] < step / 4 && depth[i] - around[i] < 0.03) ends[i] = 1;
  }
  const uncovers = box(ends, w, h, 4, -1);
  const flood = (side: 1 | -1, limit: number, not?: Uint8Array) => {
    const band = new Uint8Array(w * h), steps = new Int32Array(w * h), other = new Float32Array(w * h), queue: number[] = [];
    for (let i = 0; i < band.length; i++) {
      if (not?.[i] || (side < 0 ? !ends[i]
        : !area[i] || !uncovers[i] || high[i] - low[i] < STEEP || high[i] - depth[i] > (high[i] - low[i]) / 4)) continue;
      band[i] = 1; other[i] = side > 0 ? low[i] : high[i]; queue.push(i);
    }
    for (let k = 0; k < queue.length; k++) {
      const i = queue[k], x = i % w;
      if (steps[i] >= limit) continue;
      for (const j of [x > 0 ? i - 1 : i, x < w - 1 ? i + 1 : i, i >= w ? i - w : i, i < w * (h - 1) ? i + w : i]) {
        if (band[j] || !area[j] || not?.[j] || Math.abs(depth[j] - depth[i]) > 0.03 || side * (depth[j] - other[i]) < STEP) continue;
        band[j] = 1; steps[j] = steps[i] + 1; other[j] = other[i]; queue.push(j);
      }
    }
    return { band, steps };
  };
  const { band: near, steps } = flood(1, reach);
  return { near, steps, far: flood(-1, Math.round(reach * 1.5), near).band };
}

/**
 * Clears the pixels of `near` that a mere pocket shows through: a belt between arm and waist, a gap in the hair.
 * What continues behind a nearer part is a surface of at least `least` pixels, and no smaller than what is made up
 * from it; anything less, drawn wider, is a loose scrap.
 */
function dropPockets(near: Uint8Array, far: Uint8Array, w: number, h: number, least: number) {
  const label = new Int32Array(w * h), sizes = [0], queue: number[] = [];
  const around = (i: number) => {
    const x = i % w;
    return [x > 0 ? i - 1 : i, x < w - 1 ? i + 1 : i, i >= w ? i - w : i, i < w * (h - 1) ? i + w : i];
  };
  const spread = (area: Uint8Array, from: number) => {
    for (let k = from; k < queue.length; k++) for (const j of around(queue[k])) {
      if (!area[j] || label[j]) continue;
      label[j] = label[queue[k]]; queue.push(j);
    }
  };
  for (let i = 0; i < far.length; i++) if (far[i] && !label[i]) {
    const from = queue.length;
    label[i] = sizes.length; queue.push(i);
    spread(far, from);
    sizes.push(queue.length - from);
  }
  // The blurred contour between the two sides belongs to neither, so go through everything that is not far.
  spread(far.map(v => Number(!v)), 0);
  const wanted = sizes.map(() => 0);
  for (let i = 0; i < near.length; i++) if (near[i]) wanted[label[i]]++;
  return near.map((v, i) => Number(v && sizes[label[i]] >= Math.max(least, wanted[label[i]])));
}

const grow = (area: Uint8Array, w: number, h: number, radius: number) =>
  Uint8Array.from(box(Float32Array.from(area), w, h, Math.abs(radius), radius > 0 ? -1 : 1));

/** Area average, for a picture that is larger than the grid. */
function shrink(input: Float32Array, width: number, height: number, w: number, h: number) {
  const rgb = new Float32Array(w * h * 3), sx = width / w, sy = height / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < w; x++) {
      const to = (y * w + x) * 3, x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
      const n = (x1 - x0) * (y1 - y0);
      for (let v = y0; v < y1; v++) for (let u = x0; u < x1; u++) {
        const from = (v * width + u) * 3;
        rgb[to] += input[from]; rgb[to + 1] += input[from + 1]; rgb[to + 2] += input[from + 2];
      }
      rgb[to] /= n; rgb[to + 1] /= n; rgb[to + 2] /= n;
    }
  }
  return rgb;
}

const gridSize = (width: number, height: number, size: number) => {
  const scale = Math.min(1, size / Math.max(width, height));
  return { w: Math.max(2, Math.round(width * scale)), h: Math.max(2, Math.round(height * scale)) };
};

/** The same input with a picture no larger than `buildHiddenSurface` reads, to hand to a worker. */
export function hiddenSurfaceInput(input: HiddenSurfaceInput, size = 384): HiddenSurfaceInput {
  const { w, h } = gridSize(input.width, input.height, size);
  return { depth: input.depth, width: input.width, height: input.height, mask: input.mask,
    rgb: shrink(input.rgb, input.rgbWidth, input.rgbHeight, w * 2, h * 2), rgbWidth: w * 2, rgbHeight: h * 2 };
}

/**
 * One photo shows nothing behind its subject. Continue the surrounding depth and colour there, as a
 * second surface that is only drawn when the camera leaves the front view. It is an estimate.
 *
 * The quick one is smooth, so it covers only plain backgrounds. `textured` (a second or two) continues the
 * picture's own texture behind every object, and the subject's own surface behind its nearer parts.
 */
export function buildHiddenSurface(input: HiddenSurfaceInput, size = 384, textured = false): HiddenSurface | null {
  const { w, h } = gridSize(input.width, input.height, size);
  const fit = (a: Float32Array) => resampleBilinear(a, input.width, input.height, w, h);
  const depth = fit(input.depth), mask = input.mask ? fit(input.mask) : null;

  const radius = Math.max(2, Math.round(Math.max(w, h) * 0.026));
  const top = box(depth, w, h, radius, -1), bottom = box(depth, w, h, radius, 1);
  const near = mask?.some(v => v >= 0.3) ? mask.map(v => Number(v >= 0.3)) : nearObjects(depth, top, bottom, w, h);
  if (!near && !textured) return null;
  // Matting and depth both blur the contour; its mixed pixels are not background.
  const rim = Math.max(2, Math.round(Math.max(w, h) * 0.018));
  const grown = near ? box(near, w, h, rim, -1) : new Float32Array(w * h);
  // Objects of the background, and nearer parts of the subject itself.
  const reach = Math.round(Math.max(w, h) * 0.07);
  if (textured) {
    const objects = grow(stepSides(depth, Uint8Array.from(grown, v => Number(!v)), w, h, reach).near, w, h, 2);
    for (let i = 0; i < grown.length; i++) if (objects[i]) grown[i] = 1;
  }
  let known = 0;
  for (const v of grown) known += Number(!v);
  if (!known || known === grown.length) return null;

  const rgb = shrink(input.rgb, input.rgbWidth, input.rgbHeight, w, h), packed = new Float32Array(w * h * 3);
  for (let i = 0; i < depth.length; i++) packed[i * 3] = depth[i];
  // The estimate is only as good as its surroundings are plain. Carry their local deviation into the hole.
  const span = Math.max(2, Math.round(Math.max(w, h) * 0.02));
  const measure = (unknown: ArrayLike<number>) => {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (unknown[i]) continue;
      let sum = 0, count = 0;
      for (const j of [Math.max(0, x - span) - x, Math.min(w - 1, x + span) - x,
        (Math.max(0, y - span) - y) * w, (Math.min(h - 1, y + span) - y) * w]) {
        if (unknown[i + j]) continue;
        for (let k = 0; k < 3; k++) sum += Math.abs(rgb[(i + j) * 3 + k] - rgb[i * 3 + k]);
        count += 3;
      }
      packed[i * 3 + 1] = count ? sum / count : 0;
    }
  };
  measure(grown);
  const filled = inpaintMaskedPhoto(rgb, w, h, grown), far = inpaintMaskedPhoto(packed, w, h, grown);
  const ramp = (value: number, from: number, to: number) => Math.max(0, Math.min(1, (value - from) / (to - from)));
  let colours = filled, k = 1, inner: HiddenLayer | null = null;
  if (textured) {
    k = 2;
    const large = shrink(input.rgb, input.rgbWidth, input.rgbHeight, w * 2, h * 2);
    // On a plain surface the smooth estimate is right, and patches could only add marks.
    const soften = (picture: Float32Array, smooth: Float32Array, share: (at: number) => number) => {
      for (let i = 0; i < picture.length / 3; i++) {
        const x = i % (w * 2), at = ((i - x) / (w * 2) >> 1) * w + (x >> 1), t = share(at);
        if (t < 1) for (let c = 0; c < 3; c++) picture[i * 3 + c] = picture[i * 3 + c] * t + smooth[at * 3 + c] * (1 - t);
      }
      return picture;
    };
    colours = soften(fillTexture(rgb, w, h, Uint8Array.from(grown), filled, large), filled,
      at => grown[at] ? ramp(far[at * 3 + 1], PLAIN * 0.35, PLAIN) : 1);
    // Behind a nearer part of the subject lies the rest of the subject.
    const front = Uint8Array.from(depth, (d, i) => Number(!!near?.[i] && d - far[i * 3] > STEP));
    const sides = stepSides(depth, grow(front, w, h, -4), w, h, reach);
    if (sides.far.some(v => v)) {
      // On its outer side the same hand hides the background.
      const outline = stepsInside(Uint8Array.from(near!), w, h);
      const other = Float32Array.from(sides.far, v => Number(!v));
      measure(other);
      const level = inpaintMaskedPhoto(packed, w, h, other), smooth = inpaintMaskedPhoto(rgb, w, h, other);
      // Seen from the other side, a sheet far behind a narrow part would come out past the outline and float there.
      const shown = sides.near.map((v, i) => Number(v && sides.steps[i] < outline[i]
        && outline[i] > PEEK * h * (depth[i] - level[i * 3])));
      const part = grow(dropPockets(shown, sides.far, w, h, reach * reach / 2), w, h, 2)
        .map((v, i) => Number(v && near![i] && !sides.far[i]));
      // Only the uncovered surface itself may be continued: the nearer part must not print through.
      inner = { width: w, height: h, covered: part, depth: depth.map((d, i) => Math.min(level[i * 3], d - 0.004)),
        rgb: soften(fillTexture(smooth, w, h, part, smooth, large, sides.far), smooth,
          at => part[at] ? ramp(level[at * 3 + 1], PLAIN * 0.35, PLAIN) : Number(sides.far[at])),
        rgbWidth: w * 2, rgbHeight: h * 2 };
    }
  }
  // A contour is a few pixels wide. Farther away the subject may simply curve, and must stay whole.
  const close = Math.max(3, Math.round(Math.max(w, h) * 0.0105));
  const high = box(depth, w, h, close, -1), low = box(depth, w, h, close, 1);
  // A steep fall far from the outline is one surface, however far it falls.
  const deep = mask && near ? grow(Uint8Array.from(near), w, h, -rim) : null;
  const hidden = new Float32Array(w * h), covered = new Uint8Array(w * h), edges = new Uint8Array(w * h * 4);
  for (let i = 0; i < hidden.length; i++) {
    hidden[i] = Math.min(far[i * 3], depth[i] - 0.004);
    // Beside the subject the photo itself is the background. There is nothing to add.
    covered[i] = Number(grown[i] > 0 && top[i] - far[i * 3] > STEP && (textured || far[i * 3 + 1] < PLAIN));
    edges[i * 4] = Math.round(255 * high[i]);
    if (covered[i] && depth[i] - far[i * 3] > STEP) edges[i * 4 + 2] = Math.round(127.5 * (far[i * 3] + depth[i]));
    edges[i * 4 + 3] = 255;
    // Only where the estimate continues the far side. Elsewhere the subject keeps its connection.
    if (!inner?.covered[i] && (!covered[i] || deep?.[i] || low[i] - far[i * 3] > STEP)) continue;
    edges[i * 4 + 1] = Math.round(255 * ramp(high[i] - low[i], STEP, STEP * 1.7));
  }
  return { width: w, height: h, depth: hidden, covered, rgb: colours, rgbWidth: w * k, rgbHeight: h * k, inner, edges };
}

/** The covered part as a grid of triangles, on the same coordinates as the photo surface. */
export function hiddenShell(surface: HiddenLayer, worldHeight: number, depthRange: number, aspect: number,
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
