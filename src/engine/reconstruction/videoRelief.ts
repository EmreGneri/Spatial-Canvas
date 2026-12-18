/** Emphasise broad curvature in model depth, without embossing RGB texture.
 * Opposite samples cancel on a plane. An abrupt jump on either side blocks
 * the pair so the silhouette does not acquire a bright/dark halo. */
export function videoRelief(depth: Float32Array, width: number, height: number) {
  const r = Math.round(Math.min(width, height) / 24);
  if (r < 2) return depth;
  const out = depth.slice();
  const vertical = r * width;
  for (let y = r; y < height - r; y++) {
    for (let i = y * width + r, end = (y + 1) * width - r; i < end; i++) {
      const d = depth[i];
      let curvature = 0;
      for (let axis = 0; axis < 2; axis++) {
        const step = axis === 0 ? r : vertical;
        const a = d - depth[i - step], b = d - depth[i + step];
        const jump = Math.max(Math.abs(a), Math.abs(b));
        if (jump < 0.12) curvature += (a + b) * Math.min(1, (0.12 - jump) / 0.06);
      }
      // A small dead band suppresses model jitter and quantisation noise.
      const change = Math.min(0.015, Math.max(0, Math.abs(curvature) * 0.09 - 0.001));
      if (change) out[i] = Math.max(0, Math.min(1, d + Math.sign(curvature) * change));
    }
  }
  return out;
}

