// The particle surface of one video depth frame: the same bytes whether Engine computes it when the
// picture is shown or takes one prepared ahead, and never one prepared from other inputs.
// `--root <old source tree>` also compares every case with that tree's Engine, byte for byte.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import * as THREE from 'three';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && !/\.(?:ts|js|mjs|json)$/.test(specifier)) {
      try { return next(`${specifier}.ts`, context); } catch { /* keep the original resolution */ }
    }
    return next(specifier, context);
  },
});
const root = process.argv.includes('--root') ? process.argv[process.argv.indexOf('--root') + 1] : null;
const load = (dir, path) => import(pathToFileURL(resolve(dir, path)).href);
const here = resolve(import.meta.dirname, '..');
const { computeVideoSurface, sameSurfaceInput } = await load(here, 'src/engine/reconstruction/videoSurface.ts');

async function engineFrom(dir) {
  const { Engine } = await load(dir, 'src/engine/Engine.ts');
  const { createHomeTexture } = await load(dir, 'src/engine/buffers.ts');
  return () => Object.assign(Object.create(Engine.prototype), {
    layerGap: 0, layerVisible: new THREE.Vector3(1, 1, 1), layers: null, layerTexture: null, layerInput: null,
    homeTexture: createHomeTexture(), videoTexture: { image: { videoWidth: 320, videoHeight: 480 } },
    videoElement: { videoWidth: 320, videoHeight: 480, paused: false, ended: false, readyState: 4 },
    currentDepthTexture: null, dynamicHome: true, seeded: false, renderModeName: 'points',
    gaussianSource: 'point-cloud', splatObject: {}, videoSamplingWindow: null, videoYuzSpan: null, yuzRolyefi: null,
    videoEdgeCleanupStrength: 1, objectSeparation: true, simulation: { seedFrom() {}, setHome() {} },
    refreshGaussians() {}, pushSharedUniformsAll() {}, setShellGeometry() {}, configurePhotoCamera() {},
  });
}

const W = 112, H = 168, N = W * H;
/** A body whose head and arm move with `t`: depth, mask on another grid, face relief, picture. */
function frame(t) {
  const depth = new Float32Array(N), rel = new Float32Array(N), agirlik = new Float32Array(N);
  const MW = 144, MH = 208, mask = new Float32Array(MW * MH);
  const inside = (u, v) => (u - 0.5 - 0.05 * t) ** 2 / 0.02 + (v - 0.25) ** 2 / 0.012 < 1
    || (Math.abs(u - 0.5) < 0.2 && v > 0.36) || (Math.abs(v - 0.5 + 0.1 * t) < 0.04 && u > 0.5 && u < 0.92);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = (x + 0.5) / W, v = (y + 0.5) / H, i = y * W + x;
    depth[i] = inside(u, v) ? 0.62 + 0.2 * Math.cos(6 * (u - 0.5)) + 0.02 * Math.sin(40 * v + t) : 0.12 + 0.1 * v;
    const r = Math.hypot((u - 0.5 - 0.05 * t) / 0.1, (v - 0.25) / 0.08);
    if (r < 1) { rel[i] = 6 * (1 - r * r); agirlik[i] = Math.min(1, 2 * (1 - r)); }
  }
  for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) mask[y * MW + x] = inside((x + 0.5) / MW, (y + 0.5) / MH) ? 1 : 0;
  return { depth, mask: { data: mask, width: MW, height: MH }, face: { rel, agirlik },
    picture: { data: new Uint8ClampedArray(16), width: 2, height: 2 } };
}

const cases = {
  points: {}, splat: { renderModeName: 'splat' }, solid: { renderModeName: 'solid' },
  'whole scene': { objectSeparation: false }, paused: { paused: true }, body: { videoDerinlikOrani: 0.9 },
  'layer edit': { layerGap: 0.3 }, 'no face': { noFace: true }, 'no mask': { noMask: true },
};
const frames = Array.from({ length: 10 }, (_, k) => frame(k / 5));
const make = await engineFrom(here), makeOld = root ? await engineFrom(resolve(root)) : null;
const set = (engine, f, options, prepared) => {
  engine.yuzRolyefi = options.noFace ? null : f.face;
  const m = options.noMask ? null : f.mask;
  engine.setDepth(f.depth, W, H, m?.data, m?.width, m?.height, f.picture, undefined, undefined, prepared);
};
const output = engine => [engine.homeTexture.image.data, engine.videoSplatHome, engine.currentDepthTexture.image.data, engine.videoSamplingWindow];
// Bytes, not deepEqual: a million floats per frame.
const bytes = a => a ? Buffer.from(a.buffer, a.byteOffset, a.byteLength) : Buffer.alloc(0);
const same = (a, b) => a.every((v, i) => ArrayBuffer.isView(v) || ArrayBuffer.isView(b[i])
  ? bytes(v).equals(bytes(b[i])) : JSON.stringify(v) === JSON.stringify(b[i]));
const setup = (factory, { paused, noFace, noMask, ...fields }) => {
  const engine = Object.assign(factory(), fields);
  engine.videoElement.paused = !!paused;
  engine.homeTexture.image.data.fill(0); // starts random; splats never write it
  return engine;
};
for (const [name, options] of Object.entries(cases)) {
  const inline = setup(make, options), ahead = setup(make, options), old = makeOld && setup(makeOld, options);
  let state = ahead.videoSurfaceState;
  for (const f of frames) {
    set(inline, f, options);
    const input = ahead.videoSurfaceInput(f.depth, W, H, options.noMask ? null : f.mask, true, null, options.noFace ? null : f.face);
    const surface = computeVideoSurface(input, state);
    state = surface.state;
    set(ahead, f, options, { input, surface });
    assert.ok(same(output(ahead), output(inline)), `${name}: prepared ahead = computed when shown`);
    if (old) { set(old, f, options); assert.ok(same(output(inline), output(old)), `${name}: same as the old source tree`); }
  }
}
{
  const engine = setup(make, {}), [a, b] = frames;
  const input = engine.videoSurfaceInput(a.depth, W, H, a.mask, true, null, a.face);
  const wrong = { input, surface: { ...computeVideoSurface(input, engine.videoSurfaceState), positions: new Float32Array(4) } };
  for (const change of [{ data: b.depth }, { mask: b.mask }, { mask: null }, { face: null }, { grid: 256 }, { depthRatio: 0.9 }])
    assert.ok(!sameSurfaceInput(input, { ...input, ...change }), `another ${Object.keys(change)[0]} is another surface`);
  set(engine, b, {}, wrong);
  const fresh = setup(make, {});
  set(fresh, b, {});
  assert.ok(same(output(engine), output(fresh)), 'a surface of other inputs is ignored');
}
{
  const engine = setup(make, {}), plain = setup(make, { noFace: true }), body = setup(make, {});
  for (const e of [engine, body]) set(e, frames[0], {});
  set(plain, frames[0], { noFace: true });
  assert.ok(!same(output(engine).slice(0, 1), output(plain).slice(0, 1)), 'the face relief reaches the points');
  const span = engine.videoYuzSpan.deger;
  body.videoDerinlikOrani = 0.9;
  set(body, frames[1], {});
  assert.notEqual(body.videoYuzSpan.deger, span, 'a new depth ratio renews the face unit at once');
}
console.log(`OK video surface: ${Object.keys(cases).length} cases x ${frames.length} frames${root ? ', same as ' + root : ''}`);
