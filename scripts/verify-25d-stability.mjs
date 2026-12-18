import assert from 'node:assert/strict';
import { limitDepthSlope, MAX_SLOPE_PER_PX } from '../src/depth.ts';
import { estimateMaskShift, shiftLiveMask } from '../src/engine/vision/liveMask.ts';

// A narrow facial peak next to one leaked background sample. The limiter
// should cap the peak against the cheek without cutting a pit into the face.
const width = 96, height = 64, n = width * height;
const center = 32 * width + 48;
const face = new Float32Array(n).fill(0.7);
const mask = new Float32Array(n);
for (let i = 0; i < n; i++) {
  const x = i % width, y = Math.floor(i / width);
  mask[i] = +(x >= 25 && x < 65 && y >= 16 && y < 48);
  if (!mask[i]) face[i] = 0.1;
}
face[center] = 0.9;
face[center - 2] = 0.1;
const filtered = limitDepthSlope(face, width, height, mask, MAX_SLOPE_PER_PX, 4, true);
const peakError = Math.abs(filtered[center] - (0.7 + MAX_SLOPE_PER_PX));
const silhouetteErrors = filtered.reduce((s, z, i) => s + Number((z >= 0.5) !== (face[i] >= 0.5)), 0);

// Vertical texture has no evidence for vertical motion. Alternating horizontal
// translation and rest must not cause a jump along the unobservable axis.
function frame(dx) {
  const data = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const x = i % width - dx;
    const v = (x * x * 17 + x * 13) & 63;
    data.set([v, v, v, 255], i * 4);
  }
  return { data, width, height };
}
const captured = { data: mask, width, height }, anchor = frame(0);
let ghost = 0, jitter = 0, previous = 0, depthError = 0;
const shifts = [0, 6, 0, -4, 0, 8, 0];
for (const dx of shifts) {
  const shift = estimateMaskShift(captured, anchor, frame(dx));
  assert.ok(shift && !shift.lost);
  const moved = shiftLiveMask(captured, shift);
  jitter += Math.abs(shift.dy * height - previous);
  previous = shift.dy * height;
  for (let i = 0; i < n; i++) {
    const expected = mask[i - dx] ?? 0;
    if (moved[i] >= 0.5 && !expected) ghost++;
    // Two-plane proxy, not inferred video depth.
    depthError += 0.6 * Math.abs(moved[i] - expected);
  }
}
console.log({ peakError, silhouetteErrors, ghost, jitter, depthMAE: depthError / (n * shifts.length) });
assert.ok(peakError < 1e-6 && silhouetteErrors === 0);
assert.equal(jitter, 0);
assert.equal(ghost, 0);
assert.ok(depthError < 1e-5);
