/**
 * Fills a hole with patches of the picture itself, from coarse to fine: every patch that touches the hole
 * looks for its most similar known patch (PatchMatch), then the patches vote for the hole's pixels. No
 * model and no download. It continues what repeats (cloth, snow, shelves, a horizon); it cannot know what
 * an object looked like behind the subject.
 */
const R = 3, SIDE = 2 * R + 1;
/** Pull toward the smooth estimate's colour, so that a small bright object is not repeated over a wide hole. */
const GUIDE = 0.12;
/** Pull toward sources near the target. */
const NEAR = 0.0008 * SIDE * SIDE;

interface Level {
  w: number; h: number;
  rgb: Float32Array;
  hole: Uint8Array;
  /** Pixels a source patch may contain. */
  source: Uint8Array;
  smooth: Float32Array;
}

/** Steps from each pixel to the nearest one where `area` is 0; -1 when there is none. */
export function stepsInside(area: Uint8Array, w: number, h: number): Int32Array {
  const n = w * h, queue = new Int32Array(n), steps = new Int32Array(n).fill(-1);
  let size = 0;
  for (let i = 0; i < n; i++) if (!area[i]) { steps[i] = 0; queue[size++] = i; }
  for (let k = 0; k < size; k++) {
    const i = queue[k], x = i % w;
    for (const j of [x > 0 ? i - 1 : i, x < w - 1 ? i + 1 : i, i >= w ? i - w : i, i < n - w ? i + w : i]) {
      if (steps[j] < 0) { steps[j] = steps[i] + 1; queue[size++] = j; }
    }
  }
  return steps;
}

function half({ w, h, rgb, hole, source, smooth }: Level): Level {
  const W = Math.max(1, w >> 1), H = Math.max(1, h >> 1), n = W * H;
  const out: Level = { w: W, h: H, rgb: new Float32Array(n * 3), hole: new Uint8Array(n), source: new Uint8Array(n), smooth: new Float32Array(n * 3) };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    let known = 0, sources = 0;
    for (let k = 0; k < 4; k++) {
      const j = Math.min(h - 1, y * 2 + (k >> 1)) * w + Math.min(w - 1, x * 2 + (k & 1));
      sources += source[j];
      for (let c = 0; c < 3; c++) out.smooth[i * 3 + c] += smooth[j * 3 + c] / 4;
      if (hole[j]) continue;
      known++;
      for (let c = 0; c < 3; c++) out.rgb[i * 3 + c] += rgb[j * 3 + c];
    }
    if (known) for (let c = 0; c < 3; c++) out.rgb[i * 3 + c] /= known;
    out.hole[i] = known <= 2 ? 1 : 0;
    out.source[i] = sources === 4 ? 1 : 0;
  }
  return out;
}

/**
 * `smooth` is a rough fill of the same size as `rgb`, the start of the search. `large` is the same picture at twice the size: the patches found on
 * the small one are copied from it. Returns the hole's colours at that size; other pixels stay as in `large`.
 * `source`: where patches may come from, when that is less than everything outside the hole.
 */
export function fillTexture(rgb: Float32Array, w: number, h: number, hole: Uint8Array, smooth: Float32Array, large: Float32Array,
  source: Uint8Array = hole.map(v => v ? 0 : 1)): Float32Array {
  if (rgb.length !== w * h * 3 || smooth.length !== rgb.length || hole.length !== w * h || large.length !== rgb.length * 4) {
    throw new RangeError('Texture fill dimensions must match');
  }
  const result = large.slice();
  for (let i = 0; i < large.length / 3; i++) {
    const x = i % (w * 2), at = ((i - x) / (w * 2) >> 1) * w + (x >> 1);
    if (hole[at]) result.set(smooth.subarray(at * 3, at * 3 + 3), i * 3);
  }
  const levels: Level[] = [{ w, h, rgb: rgb.slice(), hole, smooth, source }];
  while (Math.max(levels.at(-1)!.w, levels.at(-1)!.h) > 80) levels.push(half(levels.at(-1)!));
  // Same picture, same result: a reload must not change the background.
  let seed = 1;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  let field: Int32Array | null = null, fieldW = 0, fieldH = 0;
  for (let at = levels.length - 1; at >= 0; at--) {
    const { w: W, h: H, rgb: P, hole: open, source, smooth: guide } = levels[at], n = W * H;
    // Source centres: the whole patch is known and inside the picture. `mean` is that patch's average colour.
    const valid = new Uint8Array(n), centres: number[] = [], mean = new Float32Array(n * 3);
    const table = [0, 1, 2, 3].map(() => new Float64Array((W + 1) * (H + 1)));
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x, k = (y + 1) * (W + 1) + x + 1;
      table.forEach((t, c) => { t[k] = t[k - 1] + t[k - W - 1] - t[k - W - 2] + (c === 3 ? source[i] : P[i * 3 + c]); });
    }
    for (let y = R; y < H - R; y++) for (let x = R; x < W - R; x++) {
      const a = (y - R) * (W + 1) + x - R, b = a + SIDE, c = a + SIDE * (W + 1), d = c + SIDE, i = y * W + x;
      const [r, g, u, s] = table.map(t => t[d] - t[b] - t[c] + t[a]);
      if (s !== SIDE * SIDE) continue;
      valid[i] = 1; centres.push(i);
      mean.set([r / s, g / s, u / s], i * 3);
    }
    const targets: number[] = [], isTarget = new Uint8Array(n);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (!open[y * W + x]) continue;
      for (let v = Math.max(0, y - R); v <= Math.min(H - 1, y + R); v++) {
        for (let u = Math.max(0, x - R); u <= Math.min(W - 1, x + R); u++) isTarget[v * W + u] = 1;
      }
    }
    for (let i = 0; i < n; i++) if (isTarget[i]) targets.push(i);
    for (let i = 0; i < n; i++) if (open[i]) P.set(guide.subarray(i * 3, i * 3 + 3), i * 3);
    // Too little left to copy from at this scale: a finer one may still have enough.
    if (centres.length < 20) continue;

    // Votes near the rim are surer than votes deep inside.
    const trust = Float32Array.from(stepsInside(open, W, H), steps => 1.3 ** -steps);

    const match = new Int32Array(n).fill(-1), cost = new Float32Array(n), longest = Math.max(W, H);
    const compare = (t: number, s: number, limit: number) => {
      const tx = t % W, ty = (t - tx) / W, sx = s % W, sy = (s - sx) / W;
      const m0 = mean[s * 3] - guide[t * 3], m1 = mean[s * 3 + 1] - guide[t * 3 + 1], m2 = mean[s * 3 + 2] - guide[t * 3 + 2];
      let sum = NEAR * Math.min(1, Math.hypot(tx - sx, ty - sy) / longest)
        + (open[t] ? GUIDE * SIDE * SIDE * (m0 * m0 + m1 * m1 + m2 * m2) : 0);
      const left = Math.max(-R, -tx), right = Math.min(R, W - 1 - tx);
      for (let v = Math.max(-R, -ty); v <= R && ty + v < H && sum < limit; v++) {
        let a = (ty + v) * W + tx + left, b = ((sy + v) * W + sx + left) * 3;
        for (let u = left; u <= right; u++, a++, b += 3) {
          const d0 = P[a * 3] - P[b], d1 = P[a * 3 + 1] - P[b + 1], d2 = P[a * 3 + 2] - P[b + 2];
          sum += d0 * d0 + d1 * d1 + d2 * d2;
        }
      }
      return sum;
    };
    const closest = (x: number, y: number) => {
      for (let r = 0; r < 6; r++) for (const [u, v] of [[-r, 0], [r, 0], [0, -r], [0, r]]) {
        const X = x + u, Y = y + v;
        if (X >= 0 && Y >= 0 && X < W && Y < H && valid[Y * W + X]) return Y * W + X;
      }
      return -1;
    };
    for (const t of targets) {
      const x = t % W, y = (t - x) / W;
      const from = field ? field[Math.min(fieldH - 1, y >> 1) * fieldW + Math.min(fieldW - 1, x >> 1)] : -1;
      if (from >= 0) match[t] = closest((from % fieldW) * 2 + (x & 1), Math.floor(from / fieldW) * 2 + (y & 1));
      if (match[t] < 0) match[t] = centres[Math.floor(random() * centres.length)];
    }
    /** `radius` smaller than the patch keeps the last round sharp. `k` 2 reads and writes the large picture. */
    const vote = (radius: number, share: number, k: 1 | 2 = 1) => {
      const from = k === 2 ? large : P, to = k === 2 ? result : P;
      const sum = new Float32Array(n * 3 * k * k), weight = new Float32Array(n * k * k), sample: number[] = [];
      for (let i = 0; i < targets.length; i += 7) sample.push(cost[targets[i]]);
      const scale = Math.max(1e-4, sample.sort((a, b) => a - b)[Math.floor(sample.length * share)] ?? 0);
      for (const t of targets) {
        const tx = t % W, ty = (t - tx) / W, sx = match[t] % W, sy = (match[t] - sx) / W;
        const g = Math.exp(-cost[t] / scale) * trust[t] + 1e-9;
        for (let v = Math.max(-radius, -ty); v <= radius && ty + v < H; v++) {
          for (let u = Math.max(-radius, -tx); u <= radius && tx + u < W; u++) {
            if (!open[(ty + v) * W + tx + u]) continue;
            for (let q = 0; q < k; q++) for (let p = 0; p < k; p++) {
              const a = ((ty + v) * k + q) * W * k + (tx + u) * k + p, b = (((sy + v) * k + q) * W * k + (sx + u) * k + p) * 3;
              weight[a] += g;
              for (let c = 0; c < 3; c++) sum[a * 3 + c] += g * from[b + c];
            }
          }
        }
      }
      for (let i = 0; i < weight.length; i++) if (weight[i] > 0) for (let c = 0; c < 3; c++) to[i * 3 + c] = sum[i * 3 + c] / weight[i];
    };
    // Take over the texture of the coarser level before the first search.
    if (field) vote(R, 0.5);
    const rounds = at === 0 ? 2 : at === 1 ? 3 : 6;
    for (let round = 0; round < rounds; round++) {
      for (const t of targets) cost[t] = compare(t, match[t], Infinity);
      for (let pass = 0; pass < 4; pass++) {
        const step = pass % 2 ? 1 : -1;
        for (let k = 0; k < targets.length; k++) {
          const t = targets[pass % 2 ? targets.length - 1 - k : k], x = t % W;
          let best = cost[t], found = match[t];
          const attempt = (s: number) => {
            if (s < 0 || s >= n || !valid[s] || s === found) return;
            const c = compare(t, s, best);
            if (c < best) { best = c; found = s; }
          };
          if (x + step >= 0 && x + step < W && isTarget[t + step]) attempt(match[t + step] - step);
          if (isTarget[t + step * W]) attempt(match[t + step * W] - step * W);
          for (let r = longest; r >= 1; r >>= 1) {
            const X = Math.round(found % W + (random() * 2 - 1) * r), Y = Math.round(Math.floor(found / W) + (random() * 2 - 1) * r);
            if (X >= 0 && X < W) attempt(Y * W + X);
          }
          cost[t] = best; match[t] = found;
        }
      }
      if (at === 0 && round === rounds - 1) vote(1, 0.25, 2); else vote(R, 0.6);
    }
    field = match; fieldW = W; fieldH = H;
  }
  return result;
}
