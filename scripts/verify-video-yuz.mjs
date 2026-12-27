// Live video face relief (src/engine/vision/videoYuz.ts): the Worker client never queues behind the
// model, a frame's own relief wins, a recent one stands in, and the App applies it per depth frame.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
register('./ts-extension-loader.mjs', import.meta.url);
const { VideoYuz, VIDEO_YUZ_OMUR_MS } = await import('../src/engine/vision/videoYuz.ts');

const sahte = () => ({ gonderilen: [], sonlandi: false, postMessage(m) { this.gonderilen.push(m); }, terminate() { this.sonlandi = true; } });
const kare = (n) => ({ width: 4, height: 2, data: new Uint8ClampedArray(32).fill(n) });
const rolyef = (n) => ({ rel: new Float32Array(n), agirlik: new Float32Array(n) });
let simdi = 1000;
const gercekNow = performance.now.bind(performance);
performance.now = () => simdi;

{
  const isci = sahte(), y = new VideoYuz(isci);
  const a = kare(1), b = kare(2);
  y.iste(a, 1, true);
  y.iste(b, 1, true);
  assert.equal(isci.gonderilen.length, 1, 'one job at a time: a frame grabbed meanwhile is skipped');
  assert.deepEqual([isci.gonderilen[0].tip, isci.gonderilen[0].genislik, isci.gonderilen[0].yukseklik], ['bul', 4, 2]);
  assert.notEqual(isci.gonderilen[0].veri, a.data.buffer, 'the worker gets its own copy of the pixels');
  assert.equal(y.al(a), null, 'nothing before the first reply');
  const r = rolyef(24);
  isci.onmessage({ data: { tip: 'rolyef', id: isci.gonderilen[0].id, rolyef: r } });
  assert.equal(y.al(a)?.rel, r.rel, "the frame's own relief");
  simdi += VIDEO_YUZ_OMUR_MS - 1;
  assert.equal(y.al(b)?.rel, r.rel, 'recent relief stands in for a frame without one');
  simdi += 2;
  assert.equal(y.al(b), null, 'too old to stand in');
  assert.equal(y.al(a)?.rel, r.rel, 'its own frame still gets it');
  y.iste(b, 1, true);
  assert.equal(isci.gonderilen.length, 2, 'next job starts once the previous replied');
  isci.onmessage({ data: { tip: 'rolyef', id: 999, rolyef: rolyef(24) } });
  assert.equal(y.al(a)?.rel, r.rel, 'a reply for another job is ignored');
  isci.onmessage({ data: { tip: 'rolyef', id: isci.gonderilen[1].id, rolyef: null } });
  assert.equal(y.al(b), null, 'no face in the frame: plain depth');
  y.sifirla();
  assert.equal(y.al(a), null, 'seek/cut drops the kept relief');
}
{
  // sonuc(): the category reads it; "no answer yet" must stay unknown, not "no face".
  const isci = sahte(), y = new VideoYuz(isci);
  const a = kare(1), b = kare(2);
  assert.equal(y.sonuc(a), undefined, 'no reply yet: unknown');
  y.iste(a, 1, true);
  isci.onmessage({ data: { tip: 'rolyef', id: isci.gonderilen[0].id, rolyef: null } });
  assert.equal(y.sonuc(a), null, 'Worker looked, no face');
  const r = rolyef(24);
  y.iste(b, 1, true);
  isci.onmessage({ data: { tip: 'rolyef', id: isci.gonderilen[1].id, rolyef: r } });
  assert.equal(y.sonuc(b)?.rel, r.rel, 'face found');
  simdi += VIDEO_YUZ_OMUR_MS + 1;
  assert.equal(y.sonuc(a), undefined, 'stale answer for another frame: unknown');
  assert.equal(y.sonuc(b)?.rel, r.rel, 'its own frame keeps its answer');
}
{
  // Pictures read ahead of the screen: the answer closest in media time, never one from another moment.
  const isci = sahte(), y = new VideoYuz(isci), r = [rolyef(8), rolyef(8), null];
  [1, 1.1, 1.3].forEach((zaman, i) => {
    y.iste(kare(i), 1, true, zaman);
    isci.onmessage({ data: { tip: 'rolyef', id: isci.gonderilen[i].id, rolyef: r[i] } });
  });
  assert.equal(y.yakin(1.04).rel, r[0].rel);
  assert.equal(y.yakin(1.06).rel, r[1].rel);
  assert.equal(y.yakin(1.3), null, 'looked, no face');
  assert.equal(y.yakin(2), undefined, 'nothing near');
  y.sifirla();
  assert.equal(y.yakin(1), undefined);
}
{
  // The depth grid changes with the crop: the relief used to be dropped whenever it did.
  const { yuzRolyefiBoyutla } = await import('../src/engine/reconstruction/yuzRolyef.ts');
  const r = { rel: new Float32Array(8).fill(3), agirlik: new Float32Array(8).fill(1), izgara: { genislik: 4, yukseklik: 2 } };
  assert.equal(yuzRolyefiBoyutla(r, 4, 2), r);
  const b = yuzRolyefiBoyutla(r, 9, 4);
  assert.deepEqual([b.rel.length, b.rel[20], b.agirlik[20]], [36, 6, 1], 'heights are in pixels of the grid, weights are not');
}
{
  const { faceHeightFromWeight } = await import('../src/ui/category.ts');
  const w = new Float32Array(10 * 20);
  for (let y = 4; y < 9; y++) for (let x = 3; x < 6; x++) w[y * 10 + x] = 1;
  w[9 * 10 + 4] = 0.3; // soft falloff below 0.5 is not face
  assert.equal(faceHeightFromWeight(w, 10, 20), 5 / 20, 'face height = oval rows / grid height');
}
{
  const isci = sahte(), y = new VideoYuz(isci);
  y.iste(kare(1), 1, true);
  isci.onmessage({ data: { tip: 'hata', id: isci.gonderilen[0].id, mesaj: 'x' } });
  assert.ok(y.bozuk && isci.sonlandi, 'a failed job stops the face path; video depth goes on without it');
  y.iste(kare(2), 1, true);
  assert.equal(isci.gonderilen.length, 1);
}
performance.now = gercekNow;

const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
assert.match(app, /setYuzRolyefi\(\(heldFace \? heldFace\.relief : videoYuz\?\.al\(d\.colorFrame\)\) \?\? null\);\s*engineRef\.current\?\.setDepth\(/, 'relief is set for the same depth frame, before setDepth');
assert.match(app, /get\('videoYuz'\) !== '0'/, '?videoYuz=0 restores plain model depth');
const engine = readFileSync(new URL('../src/engine/Engine.ts', import.meta.url), 'utf8');
// Body depth ratio: reset per video, switched only after two agreeing person categories.
const has = (src, text, msg) => assert.ok(src.replace(/\r\n/g, '\n').includes(text), msg);
has(app, "let govdeAday: 'govde' | 'portre' | null = null, govdeAdaySayi = 0;\n    engineRef.current?.setVideoDerinlikOrani(undefined);", 'each video starts at the reference ratio');
has(app, "if (govdeAdaySayi >= 2) engineRef.current?.setVideoDerinlikOrani(aday === 'govde' ? VIDEO_BODY_DEPTH_RATIO : undefined);", 'two agreeing votes switch the ratio');
has(engine, 'referenceVideo: { aspect: sourceAspect, depthRatio: this.videoDerinlikOrani }', 'shell mesh uses the ratio');
// Relief, ratio and points of a video frame: verify-video-surface.mjs.
console.log('OK video face relief: worker client, stand-in window, failure, App/Engine wiring');
