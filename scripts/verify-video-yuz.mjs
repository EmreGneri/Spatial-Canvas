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
  y.iste(a, 6, 4, 1, true);
  y.iste(b, 6, 4, 1, true);
  assert.equal(isci.gonderilen.length, 1, 'one job at a time: a frame grabbed meanwhile is skipped');
  assert.deepEqual([isci.gonderilen[0].tip, isci.gonderilen[0].izgaraG, isci.gonderilen[0].izgaraY], ['bul', 6, 4]);
  assert.notEqual(isci.gonderilen[0].veri, a.data.buffer, 'the worker gets its own copy of the pixels');
  assert.equal(y.al(a, 6, 4), null, 'nothing before the first reply');
  const r = rolyef(24);
  isci.onmessage({ data: { tip: 'rolyef', id: isci.gonderilen[0].id, rolyef: r } });
  assert.equal(y.al(a, 6, 4), r, "the frame's own relief");
  assert.equal(y.al(a, 8, 4), null, 'grid changed: not applied');
  simdi += VIDEO_YUZ_OMUR_MS - 1;
  assert.equal(y.al(b, 6, 4), r, 'recent relief stands in for a frame without one');
  simdi += 2;
  assert.equal(y.al(b, 6, 4), null, 'too old to stand in');
  assert.equal(y.al(a, 6, 4), r, 'its own frame still gets it');
  y.iste(b, 6, 4, 1, true);
  assert.equal(isci.gonderilen.length, 2, 'next job starts once the previous replied');
  isci.onmessage({ data: { tip: 'rolyef', id: 999, rolyef: rolyef(24) } });
  assert.equal(y.al(a, 6, 4), r, 'a reply for another job is ignored');
  isci.onmessage({ data: { tip: 'rolyef', id: isci.gonderilen[1].id, rolyef: null } });
  assert.equal(y.al(b, 6, 4), null, 'no face in the frame: plain depth');
  y.sifirla();
  assert.equal(y.al(a, 6, 4), null, 'seek/cut drops the kept relief');
}
{
  const isci = sahte(), y = new VideoYuz(isci);
  y.iste(kare(1), 6, 4, 1, true);
  isci.onmessage({ data: { tip: 'hata', id: isci.gonderilen[0].id, mesaj: 'x' } });
  assert.ok(y.bozuk && isci.sonlandi, 'a failed job stops the face path; video depth goes on without it');
  y.iste(kare(2), 6, 4, 1, true);
  assert.equal(isci.gonderilen.length, 1);
}
performance.now = gercekNow;

const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
assert.match(app, /setYuzRolyefi\(videoYuz\?\.al\(d\.colorFrame, d\.width, d\.height\) \?\? null\);\s*engineRef\.current\?\.setDepth\(/, 'relief is set for the same depth frame, before setDepth');
assert.match(app, /get\('videoYuz'\) !== '0'/, '?videoYuz=0 restores plain model depth');
const engine = readFileSync(new URL('../src/engine/Engine.ts', import.meta.url), 'utf8');
assert.match(engine, /if \(rolyefler\.length && !metricProjection\) \{/, 'engine applies the relief on video too');
console.log('OK video face relief: worker client, stand-in window, failure, App/Engine wiring');
