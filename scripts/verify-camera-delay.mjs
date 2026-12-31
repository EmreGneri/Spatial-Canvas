// Camera (src/engine/vision/cameraDelay.ts, carryDepth.ts): a picture waits for its own mask and relief,
// an old depth map is carried to it, and the face relief follows the face to it.
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./ts-extension-loader.mjs', import.meta.url);

// A bright, patterned block runs over a still patterned wall; it is near, the wall is far.
const W = 192, H = 144, SIDE = 48, STEP = 5;
const noise = (x, y) => { const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453; return s - Math.floor(s); };
const layer = (x, y, size) => { const cx = Math.floor(x / size), cy = Math.floor(y / size), fx = x / size - cx, fy = y / size - cy;
  return (noise(cx, cy) * (1 - fx) + noise(cx + 1, cy) * fx) * (1 - fy) + (noise(cx, cy + 1) * (1 - fx) + noise(cx + 1, cy + 1) * fx) * fy; };
const texture = (x, y) => (layer(x, y, 4) + 2 * layer(x, y, 14)) / 3;
const inside = (n, x, y) => x >= 10 + n * STEP && x < 10 + n * STEP + SIDE && y >= 50 && y < 50 + SIDE;
const plane = value => { const data = new Float32Array(W * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data[y * W + x] = value(x, y); return { data, width: W, height: H }; };
const luma = n => plane((x, y) => inside(n, x, y) ? 120 + 130 * texture(x - n * STEP + 500, y) : 100 * texture(x, y));
const mask = n => plane((x, y) => inside(n, x, y) ? 1 : 0);
// The relief of the block is its own: it slopes along it.
const depth = n => plane((x, y) => inside(n, x, y) ? 0.5 + 0.4 * (x - 10 - n * STEP) / SIDE : 0.1);
const error = (map, n) => { const own = depth(n).data, m = mask(n).data; let sum = 0, count = 0;
  for (let i = 0; i < own.length; i++) if (m[i]) { sum += Math.abs(map[i] - own[i]); count++; } return sum / count; };
{
  const { DepthCarrier } = await import('../src/engine/vision/carryDepth.ts');
  for (const masked of [true, false]) {
    const picture = n => ({ time: n / 30, luma: luma(n), mask: masked ? mask(n) : null }), carrier = new DepthCarrier();
    assert.equal(carrier.next(picture(0)), null, 'no depth map yet');
    for (let n = 1; n < 6; n++) assert.equal(carrier.next(picture(n)), null);
    // The map of picture 0 arrives with picture 6.
    let map = carrier.next(picture(6), { ...picture(0), depth: depth(0) });
    assert.ok(error(depth(0).data, 6) > 0.2, 'standing still it is far off');
    assert.ok(error(map, 6) < 0.05, `carried over six pictures: ${error(map, 6)}`);
    for (let n = 7; n < 12; n++) map = carrier.next(picture(n));
    assert.ok(error(map, 11) < 0.1 && error(depth(0).data, 11) > 0.35, `and on without a new one: ${error(map, 11)}`);
    // Pictures may be skipped, and the picture of a map need not be among them.
    carrier.reset();
    for (const n of [0, 2, 4]) carrier.next(picture(n));
    map = carrier.next(picture(6), { ...picture(1), depth: depth(1) });
    assert.ok(error(map, 6) < 0.06, `between two pictures: ${error(map, 6)}`);
    assert.equal(carrier.next(picture(2)), null, 'time went back: start over');
  }
}
{
  // Pictures wait only while something is made for them, and never go back.
  let now = 1000, callback = null, stamp = 5e6;
  performance.now = () => now;
  const pixels = { data: new Uint8ClampedArray(24 * 24 * 4) };
  const canvas = () => ({ width: 0, height: 0, picture: NaN, getContext() { return { drawImage: from => { this.picture = from.picture; }, getImageData: () => pixels }; } });
  globalThis.document = { createElement: canvas };
  globalThis.OffscreenCanvas = class { constructor() { Object.assign(this, canvas()); } };
  let open = 0;
  globalThis.VideoFrame = class { constructor(source, init) { open++; this.picture = source.picture; this.timestamp = init?.timestamp ?? stamp; this.displayWidth = 640; this.displayHeight = 480; } close() { open--; } };
  const video = { srcObject: {}, videoWidth: 640, videoHeight: 480, readyState: 4, paused: false, duration: Infinity, currentTime: 2, picture: 0, requestVideoFrameCallback(run) { const before = callback; callback = before ? (...a) => { before(...a); run(...a); } : run; } };
  const { CameraDelay, cameraDelaySupported } = await import('../src/engine/vision/cameraDelay.ts');
  assert.ok(cameraDelaySupported(video, ''));
  assert.ok(!cameraDelaySupported(video, '?kameraGecikme=0'));
  assert.ok(!cameraDelaySupported({ ...video, srcObject: null }, ''), 'a file is read ahead instead');
  const camera = new CameraDelay(video);
  assert.equal(camera.next(), null, 'nothing yet: the element itself');
  const come = () => { now += 33; stamp += 33_000; video.currentTime += 0.033; video.picture++; const run = callback; callback = null; run(now, { mediaTime: video.currentTime, expectedDisplayTime: now }); };
  for (let i = 0; i < 5; i++) come();
  assert.equal(camera.next().image.picture, 5, 'nothing is made for the pictures: the newest one at once');
  assert.ok(Math.abs(camera.next().time - video.currentTime) < 0.001, "labels are on the element's clock");
  camera.waits = () => true;
  let last = 5;
  for (let i = 0; i < 40; i++) {
    come();
    const shown = camera.next();
    camera.picture(shown.time);
    assert.ok(shown.image.picture >= last, 'never back');
    last = shown.image.picture;
  }
  assert.ok(video.picture - last >= 3 && video.picture - last <= 4, `0.1 s behind: ${video.picture - last} pictures`);
  assert.ok(Math.abs(camera.ahead(video.currentTime) - (video.picture - last) * 0.033) < 0.002);
  for (let i = 0; i < 60; i++) camera.latency(5000);
  for (let i = 0; i < 20; i++) come();
  assert.ok(video.picture - camera.next().image.picture <= 5, 'a slow device does not hold them back for longer than 0.16 s');
  assert.equal(open, 0, 'every picture of the camera is given back');
  camera.stop();
  assert.equal(camera.next(), null);
}
{
  // The relief read from one picture sits on the face in another.
  const { VideoYuz } = await import('../src/engine/vision/videoYuz.ts');
  const isci = { postMessage(m) { this.son = m; }, terminate() {} }, yuz = new VideoYuz(isci);
  const kare = n => { const l = luma(n).data, data = new Uint8ClampedArray(W * H * 4); for (let i = 0; i < l.length; i++) data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = l[i]; return { data, width: W, height: H }; };
  const eski = kare(0);
  yuz.iste(eski, 1, true, 1);
  isci.onmessage({ data: { tip: 'rolyef', id: isci.son.id, rolyef: { rel: depth(0).data, agirlik: mask(0).data } } });
  assert.equal(yuz.yakin(1, eski).rel, depth(0).data.length && yuz.yakin(1).rel, 'its own picture: as it is');
  assert.ok(error(yuz.yakin(1.1, kare(3)).rel, 3) < 0.03, `moved with the face: ${error(yuz.yakin(1.1, kare(3)).rel, 3)}`);
}
console.log('verify-camera-delay: OK');
