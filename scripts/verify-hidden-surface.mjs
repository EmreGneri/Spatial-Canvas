// The background continued behind a photo's subject: what is covered, how deep, which colour, and what is torn.
import assert from 'node:assert/strict';
import { buildHiddenSurface, hiddenShell } from '../src/engine/reconstruction/hiddenSurface.ts';

const w = 200, h = 160;
/** A wall that recedes to the right (blue to green), with a red subject in front that touches the lower border. */
function scene({ subject = true, blur = 0 } = {}) {
  const depth = new Float32Array(w * h), rgb = new Float32Array(w * h * 3), mask = new Float32Array(w * h);
  const wall = x => 0.3 - 0.15 * x / w;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, outside = Math.max(70 - x, x - 129, 40 - y);
    const amount = !subject ? 0 : blur ? Math.max(0, Math.min(1, 0.5 - outside / blur)) : outside <= 0 ? 1 : 0;
    depth[i] = wall(x) + (0.8 - wall(x)) * amount;
    mask[i] = amount;
    rgb.set(amount > 0.5 ? [1, 0, 0] : [0, x / w, 1 - x / w], i * 3);
  }
  return { input: { depth, width: w, height: h, rgb, rgbWidth: w, rgbHeight: h }, mask, wall };
}
const at = (x, y) => y * w + x;

for (const useMask of [false, true]) for (const blur of [0, 4]) {
  const { input, mask, wall } = scene({ blur });
  const s = buildHiddenSurface({ ...input, mask: useMask ? mask : null });
  assert.ok(s, 'a subject hides something');
  assert.equal(s.width, w); assert.equal(s.height, h);
  for (let y = 40; y < h; y += 7) for (let x = 70; x < 130; x += 7) {
    const i = at(x, y);
    assert.equal(s.covered[i], 1);
    assert.ok(Math.abs(s.depth[i] - wall(x)) < 0.05, `the wall continues behind the subject (${x},${y}: ${s.depth[i]})`);
    assert.ok(s.rgb[i * 3] < 0.02, 'no subject colour leaks into the wall');
    assert.ok(Math.abs(s.rgb[i * 3 + 1] - x / w) < 0.12, 'the wall keeps its gradient');
  }
  assert.equal(s.covered[at(10, 80)], 0, 'visible background is left alone');
  for (let i = 0; i < s.depth.length; i++) assert.ok(s.depth[i] < input.depth[i], 'never in front of the photo');
  // The step beside the subject is marked; its middle and the open wall are not.
  assert.ok(s.edges[at(71, 100) * 4 + 1] > 200 && s.edges[at(71, 100) * 4] > 195);
  assert.equal(s.edges[at(100, 100) * 4 + 1], 0);
  assert.equal(s.edges[at(20, 100) * 4 + 1], 0);

  const shell = hiddenShell(s, 2, 2, w / h, 3.5);
  assert.ok(shell && shell.indices.length % 3 === 0);
  for (const v of shell.indices) {
    const u = shell.uvs[v * 2], z = shell.positions[v * 3 + 2];
    assert.ok(u > 0.3 && u < 0.7, 'triangles stay behind the subject');
    // Same camera ray as the photo surface: from the front the two coincide.
    assert.ok(Math.abs(shell.positions[v * 3] - (u - 0.5) * 2 * w / h * (1 - z / 3.5)) < 1e-5);
  }
  for (let i = 0; i < shell.indices.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map(k => shell.indices[i + k] * 3), p = shell.positions;
    assert.ok((p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a]) > 0, 'faces the camera');
  }
}

// Nothing is hidden by a plain wall, and a photo filled by its subject has nothing to continue.
assert.equal(buildHiddenSurface(scene({ subject: false }).input), null);
const full = scene(); full.mask.fill(1);
assert.equal(buildHiddenSurface({ ...full.input, mask: full.mask }), null);

// A detailed background is not smoothed into a blotch: that photo keeps its old side view.
const busy = scene();
for (let i = 0; i < w * h; i++) if (busy.input.rgb[i * 3] < 0.5) busy.input.rgb.fill(((i * 7919) % 13) / 12, i * 3, i * 3 + 3);
const detailed = buildHiddenSurface({ ...busy.input, mask: busy.mask });
assert.ok(!detailed || detailed.covered.every(v => v === 0) && detailed.edges.every((v, i) => i % 4 !== 1 || v === 0));
console.log('verify-hidden-surface: ok');
