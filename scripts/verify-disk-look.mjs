// Point Cloud's disc look: layout, coverage, what Engine adds and hides, and the framing of the flat background.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import * as THREE from 'three';
register('./ts-extension-loader.mjs', import.meta.url);
const { Engine } = await import('../src/engine/Engine.ts');
const { createPointCloudMaterial, POINTS_PARAMS } = await import('../src/shaders/pointCloudMaterial.ts');
const { diskTile, diskRows, diskInstances, backdropPlacement } = await import('../src/engine/diskLook.ts');

// Even but irregular: no two discs clump, also across the seam, and the nearest directions follow no square grid.
const tile = diskTile(), count = tile.length / 3, side = Math.sqrt(count);
let c4 = 0, s4 = 0;
for (let i = 0; i < count; i++) {
  let nearest = 9, angle = 0;
  assert.ok(tile[i * 3] >= 0 && tile[i * 3] < 1 && tile[i * 3 + 1] >= 0 && tile[i * 3 + 1] < 1);
  for (let j = 0; j < count; j++) if (j !== i) {
    const d = [0, 1].map(k => { const v = tile[i * 3 + k] - tile[j * 3 + k]; return (v - Math.round(v)) * side; });
    if (Math.hypot(...d) < nearest) { nearest = Math.hypot(...d); angle = Math.atan2(d[1], d[0]); }
  }
  assert.ok(nearest > 0.6 && nearest < 1.3, `disc ${i}: nearest neighbour at ${nearest}`);
  c4 += Math.cos(4 * angle); s4 += Math.sin(4 * angle);
}
assert.ok(Math.hypot(c4, s4) / count < 0.15, 'no square grid');

assert.equal(diskRows(6, 0.75), 150);
assert.equal(diskRows(20, 1), 45);
assert.equal(diskRows(2, 1), 256);
for (const aspect of [0.3, 0.75, 1, 1.78, 4]) for (const size of [2, 6, 20]) {
  const rows = diskRows(size, aspect), across = Math.ceil(rows * aspect / side);
  assert.ok(rows * aspect <= 340.001, 'never finer than the data');
  assert.ok(across * side >= rows * aspect - 1e-6 && diskInstances(rows, aspect) / across * side >= rows, 'tiles cover the picture');
}

function makeEngine() {
  const engine = Object.create(Engine.prototype), material = createPointCloudMaterial();
  Object.assign(engine, { videoOcclusion: 0, videoOcclusionTuning: { bias: 0.03, core: 0.5 }, occlusion: null,
    occlusionIgnoredLogged: '', layerVisible: new THREE.Vector3(1, 1, 1), videoTexture: null, renderModeName: 'points',
    pointsMaterial: material, points: new THREE.Points(new THREE.BufferGeometry(), material), scene: new THREE.Scene(),
    renderModes: new Map(), viewportPx: new THREE.Vector2(1200, 900), photoGridAspect: 0.5, videoAspect: 1,
    videoSamplingWindow: null, objectSeparation: false, useTextureColor: true, metricPhotoGeometry: null });
  return engine;
}
const drawn = (engine) => engine.points.layers.test(new THREE.Layers());

// Off by default, and off means nothing is added or changed.
assert.equal(POINTS_PARAMS.find(p => p.key === 'uDiskLook').default, 0);
const engine = makeEngine(), uniforms = engine.pointsMaterial.uniforms;
engine.syncVideoOcclusion();
assert.equal(engine.points.children.length, 0);
assert.ok(drawn(engine));

// On: discs and dark copy, the soft cloud leaves the camera's layer, its material stays additive.
uniforms.uDiskLook.value = 1;
engine.syncVideoOcclusion();
const { points: discs, underlay } = engine.diskLook;
assert.deepEqual(engine.points.children, [underlay, discs]);
assert.ok(discs.visible && underlay.visible && !drawn(engine));
assert.equal(engine.pointsMaterial.blending, THREE.AdditiveBlending);
assert.equal(engine.pointsMaterial.depthWrite, false);
assert.equal(discs.material.depthWrite, true);
assert.equal(discs.material.blending, THREE.NormalBlending);
assert.equal(underlay.material.transparent, false, 'drawn before the discs');
assert.equal(discs.material.uniforms.uBrightness, uniforms.uBrightness, 'sliders arrive by reference');
assert.deepEqual(discs.material.uniforms.uDisk.value.toArray(), [150, 75, 900, 2 / 150]);
assert.equal(discs.geometry.instanceCount, diskInstances(150, 0.5));
assert.equal(discs.material.uniforms.uDiskDepth, uniforms.uDiskDepth);
assert.match(discs.material.vertexShader, /exp2\(uDiskDepth \* \(2\.0 \* vDepth - 1\.0\)\)/, 'near discs grow');

// A hidden layer, another mode or switching off brings the soft cloud back.
engine.layerVisible.set(1, 0, 1); engine.syncVideoOcclusion();
assert.ok(!discs.visible && drawn(engine));
engine.layerVisible.set(1, 1, 1); engine.syncVideoOcclusion();
assert.ok(discs.visible && !drawn(engine));

// A separated photo gets one flat plate behind everything. It follows the photo, not the mode.
const w = 80, h = 100, mask = new Float32Array(w * h), depth = new Float32Array(w * h).fill(0.2), rgb = new Float32Array(w * h * 3);
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
  const i = y * w + x, subject = x >= 30 && x < 50 && y >= 40 && y < 80;
  mask[i] = Number(subject);
  if (subject) depth[i] = 0.8;
  rgb.set(subject ? [1, 0, 0] : [0, 0.5, 0.5], i * 3);
}
Object.assign(engine, { objectSeparation: true, mediaType: 'upload', photoData: rgb, photoWidth: w, photoHeight: h, lastFgMask: mask,
  currentDepthTexture: new THREE.DataTexture(depth, w, h) });
engine.syncVideoOcclusion();
const plate = engine.diskBackdrop;
assert.ok(plate.mesh.visible && plate.mesh.position.z < -1);
const pixels = plate.mesh.material.map.image.data;
for (let i = 0; i < pixels.length; i += 4) assert.ok(pixels[i] < 30, 'the subject is not in its own background');
engine.pointsMaterial = new THREE.ShaderMaterial({ name: 'ascii' });
engine.syncVideoOcclusion();
assert.ok(!plate.mesh.visible && !discs.visible && drawn(engine), 'other modes neither draw it nor fail');
engine.clearHiddenSurface();
assert.equal(engine.diskBackdrop, undefined);
assert.equal(plate.mesh.parent, null);

// From the reference camera the plate has the same framing as the subject's grid.
const rect = { x0: 25, y0: 35, x1: 55, y1: 85 }, at = backdropPlacement(w, h, rect, 2, 3.5);
const seen = (value) => value / (1 - at.z / 3.5);
const onScreen = (px, py) => [seen(at.x + (px / w - 0.5) * at.width), seen(at.y - (py / h - 0.5) * at.height)];
const grid = (px, py) => [((px - 25) / 30 - 0.5) * 2 * 30 / 50, -((py - 35) / 50 - 0.5) * 2];
for (const [px, py] of [[25, 35], [55, 85], [40, 60], [0, 0], [80, 100]]) {
  const a = onScreen(px, py), b = grid(px, py);
  assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9, `${px},${py}: ${a} / ${b}`);
}
console.log('verify-disk-look: ok');
