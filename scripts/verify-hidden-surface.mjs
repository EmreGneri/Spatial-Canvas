// The background continued behind a photo's subject: what is covered, how deep, which colour, and what is torn.
import assert from 'node:assert/strict';
import { settleContour } from '../src/engine/reconstruction/derinlikDetay.ts';
import { buildHiddenSurface, hiddenShell, hiddenSurfaceInput } from '../src/engine/reconstruction/hiddenSurface.ts';
import { createVideoFill } from '../src/engine/hiddenSurface.ts';
import { splatCoverage } from '../src/shaders/splatMaterial.ts';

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
  // A copy of the subject's colour nearer to the wall than to the subject is torn; the open wall has no such limit.
  const limit = s.edges[at(100, 100) * 4 + 2] / 255;
  assert.ok(Math.abs(limit - (0.8 + wall(100)) / 2) < 0.03, `halfway between the wall and the subject: ${limit}`);
  assert.equal(s.edges[at(20, 100) * 4 + 2], 0);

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

// The textured estimate continues a pattern: stripes behind the subject keep their contrast and their phase.
const striped = scene();
const stripe = x => Math.floor(x / 5) % 2 ? 0.8 : 0.2;
for (let i = 0; i < w * h; i++) if (!striped.mask[i]) striped.input.rgb.fill(stripe(i % w), i * 3, i * 3 + 3);
const pattern = buildHiddenSurface(hiddenSurfaceInput({ ...striped.input, mask: striped.mask }), undefined, true);
assert.equal(pattern.rgb.length, pattern.rgbWidth * pattern.rgbHeight * 3);
let wrong = 0, count = 0;
for (let y = 50; y < 150; y += 3) for (let x = 72; x < 128; x++) {
  const i = at(x, y), c = (y * 2 * pattern.rgbWidth + x * 2) * 3;
  assert.equal(pattern.covered[i], 1, 'a textured background is covered');
  assert.ok(pattern.rgb[c] - pattern.rgb[c + 1] < 0.1, 'no subject colour leaks into the pattern');
  if (Math.abs(pattern.rgb[c] - stripe(x)) > 0.3) wrong++;
  count++;
}
assert.ok(wrong < count * 0.25, `the stripes go on behind the subject (${wrong} of ${count} off)`);
assert.equal(pattern.inner, null, 'a flat subject has no nearer part');

// A hand in front of the body uncovers the body, not the wall.
const hand = scene();
for (let y = 70; y < 120; y++) for (let x = 85; x < 115; x++) {
  hand.input.depth[at(x, y)] = 1;
  hand.input.rgb.set([0, 0, 0], at(x, y) * 3);
}
const parts = buildHiddenSurface(hiddenSurfaceInput({ ...hand.input, mask: hand.mask }), undefined, true);
assert.ok(parts.inner, 'the body goes on behind the hand');
const behind = at(87, 95), colour = (95 * 2 * parts.inner.rgbWidth + 87 * 2) * 3;
assert.equal(parts.inner.covered[behind], 1);
assert.ok(Math.abs(parts.inner.depth[behind] - 0.8) < 0.05 && parts.inner.rgb[colour] > 0.8, 'at the depth and colour of the body');
assert.equal(parts.inner.covered[at(72, 60)], 0, 'the outline of the body uncovers the wall');

// A small deep pocket in the body (between arm and waist) is not a surface that goes on behind the body.
const pocket = scene();
for (let y = 96; y < 102; y++) for (let x = 97; x < 105; x++) pocket.input.depth[at(x, y)] = 0.4;
const pocketed = buildHiddenSurface(hiddenSurfaceInput({ ...pocket.input, mask: pocket.mask }), undefined, true);
assert.ok(!pocketed.inner || pocketed.inner.covered.every(v => !v), 'a pocket is not continued');

// Blurred contour pixels go to the side that the matte gives them; a long slope is left alone.
const soft = scene({ blur: 3 });
const settled = settleContour(soft.input.depth, soft.mask, w, h);
for (let x = 60; x < 80; x++) {
  const d = settled[at(x, 100)], near = soft.mask[at(x, 100)] >= 0.3;
  assert.ok(near ? d > 0.7 : d < 0.4, `contour pixel ${x} hangs at ${d}`);
}
// The mask of the separated subject is wider than the outline of the depth: the blurred pixels lie further inside.
const wide = soft.mask.map((_, i) => Number(Math.max(66 - i % w, i % w - 133, 36 - Math.floor(i / w)) <= 0));
const inside = settleContour(soft.input.depth, wide, w, h, 4);
for (let x = 69; x < 80; x++) assert.ok(inside[at(x, 100)] > 0.65, `subject pixel ${x} hangs at ${inside[at(x, 100)]}`);
const kept0 = settleContour(soft.input.depth, wide, w, h, 4, new Float32Array(w * h).fill(1));
assert.deepEqual(kept0, soft.input.depth, 'a surface known to be whole keeps its steep sides');
const slope = Float32Array.from({ length: w * h }, (_, i) => (i % w) / w * 4 % 1.01 * 0.9);
const kept = settleContour(slope, new Float32Array(w * h).fill(1), w, h);
assert.equal(kept[at(25, 50)], slope[at(25, 50)]);
// A video's splats: the fill takes the picture on screen and the sliders by reference, and is no brighter than they are.
const value = v => ({ value: v }), splats = { uniforms: {
  uImageTexture: value('frame'), uDecodeVideo: value(1), uSourceUvTransform: value(null), uSplatScale: value(1), uSplatOpacity: value(.85),
  uBrightness: value(1), uLightStrength: value(.4), uLightDir: value(null), uFogDensity: value(0), uFogColor: value(null) } };
const fill = createVideoFill();
fill.use(splats, 1);
const u = fill.mesh.material.uniforms;
assert.equal(u.uHiddenColor, splats.uniforms.uImageTexture);
for (const key of ['uDecodeVideo', 'uSourceUvTransform', 'uBrightness', 'uLightStrength', 'uFogDensity']) assert.equal(u[key], splats.uniforms[key], key);
const usual = u.uHiddenGain.value;
assert.ok(usual > .6 && usual < .95, `splats let some background through: ${usual}`);
fill.use(splats, 0);
assert.equal(u.uHiddenGain.value, 0, 'nothing to see where the view begins to turn');
splats.uniforms.uSplatOpacity.value = .4; fill.use(splats, 1);
assert.ok(u.uHiddenGain.value < usual * .7, 'fainter splats, fainter fill');
assert.equal(splatCoverage(1, 0), 0);
assert.ok(splatCoverage(3, 1) > .99, 'large opaque splats close');
fill.show(null); fill.dispose();

console.log('verify-hidden-surface: ok');
