// Point Cloud adds about 16 soft discs per pixel. The look was tuned on dark concert footage; daylight
// footage saturated to white, which also hid the dimming of the background behind the subject.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { computeVideoEnergy, linearP95 } from '../src/engine/vision/videoExposure.ts';

const grey = (level, n = 4096) => Uint8ClampedArray.from({ length: n * 4 }, (_, i) => (i % 4 === 3 ? 255 : level));
const linear = level => (level / 255 <= 0.04045 ? level / 255 / 12.92 : ((level / 255 + 0.055) / 1.055) ** 2.4);

for (const level of [40, 128, 230]) assert.ok(Math.abs(linearP95(grey(level)) - linear(level)) < 1e-6, `p95 of flat grey ${level}`);
const spot = grey(40); // a small highlight must not darken the whole picture
for (let i = 0; i < 4 * 100; i++) spot[i] = 255;
assert.ok(Math.abs(linearP95(spot) - linear(40)) < 1e-6, 'a 2 % highlight does not set the exposure');

for (const aspect of [9 / 16, 1, 16 / 9]) {
  const overlap = Math.PI / 4 * 36 * (1 + 0.3 ** 2 / 3) * 0.575 / aspect; // default sprite, six grid steps wide
  assert.equal(computeVideoEnergy(aspect, 0.5 / overlap), 1, 'dark footage keeps its look');
  for (const p of [0.2, 0.6, 1]) assert.ok(Math.abs(computeVideoEnergy(aspect, p) * overlap * p - 1) < 1e-9, `bright end lands on white, aspect ${aspect}`);
}
assert.equal(computeVideoEnergy(1, 0), 1, 'not measured yet');
assert.equal(computeVideoEnergy(NaN, 0.5), 1);

const read = path => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');
assert.match(read('shaders/pointCloudMaterial.ts'), /alpha \*= uPhotoEnergy;/, 'video points use the energy too');
assert.match(read('engine/revealSurface.ts'), /area \/ aspect \* uPhotoEnergy \*/, 'the opening fill matches the points beside it');
console.log('video exposure: bright end lands on white, dark footage unchanged');
