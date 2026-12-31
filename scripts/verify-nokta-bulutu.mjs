// Point cloud of a 3D scene (`noktaBulutu.ts`): a wall 4 units away, filmed by three cameras side by side.
import assert from 'node:assert/strict';
import { bulutKur, GOK_EN, splatDerinligi } from '../src/engine/reconstruction/noktaBulutu.ts';

const w = 160, h = 120, Z = 4;
const satirlar = [];
for (let x = -3.5; x <= 3.5; x += 0.04) for (let y = -2.5; y <= 2.5; y += 0.04) {
  satirlar.push(x, y, Z, ...Array(3).fill(Math.log(0.03)), 1, 0, 0, 0, 0, 0, 0, 5, 0, 0);
}
const data = new Float32Array(satirlar), n = data.length / 16;
const kamera = (x) => ({ R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [-x, 0, 0], f: 160, cx: w / 2, cy: h / 2, w, h });

const sahne = splatDerinligi(data, n, kamera(0));
assert.equal(sahne.length, (w / 4) * (h / 4));
assert.ok(sahne.every((z) => Math.abs(z - Z) < 1e-4), 'scene depth of the wall');

// The model's disparity has an unknown scale (7); the top 40 rows are sky, red on the left and blue on the right.
const resim = Uint32Array.from({ length: w * h }, (_, i) => (i >= 40 * w ? 0xff332211 : i % w < w / 2 ? 0xff0000ff : 0xffff0000));
const gorunumler = [-0.2, 0, 0.2].map((x) => ({
  kamera: kamera(x), rgba: new Uint8ClampedArray(resim.slice().buffer),
  d: Float32Array.from({ length: w * h }, (_, i) => (i < 40 * w ? 0 : 7 / Z)),
}));
// One picture claims a box in front of the wall that the other two look straight through.
for (let y = 60; y < 80; y++) for (let x = 70; x < 90; x++) gorunumler[1].d[y * w + x] = 14 / Z;

let nefes = 0;
const up = [0, -1, 0]; // y down
const b = await bulutKur(gorunumler, data, n, up, async () => { nefes++; });
assert.equal(nefes, 9, 'the page breathes after every picture');
// Without the picture's rim, the sky, the row at the sky's edge, the box and the pixels around it.
assert.equal(b.n, 3 * 158 * 78 - 20 * 20 - 4 * 20);
for (let i = 0; i < b.n; i++) {
  assert.ok(Math.abs(b.xyzr[i * 4 + 2] - Z) < 1e-3, `point ${i} lies on the wall`);
  assert.ok(Math.abs(b.xyzr[i * 4 + 3] - Z / 160) < 1e-5, 'size of the pixel at that depth');
  assert.equal(b.renk[i], 0xff332211);
}
// Backdrop: column 0 is the first camera's right, a quarter turn on is straight ahead. 15 degrees up is filmed sky.
const gok = (sutun) => [...b.gok.renk.slice((5 * GOK_EN + sutun) * 4, (5 * GOK_EN + sutun) * 4 + 4)];
assert.deepEqual(gok(28), [0, 0, 255, 255], 'right of the view');
assert.deepEqual(gok(36), [255, 0, 0, 255], 'left of the view');
assert.ok(gok(96)[0] + gok(96)[2] > 240 && gok(96)[1] === 0, 'behind the cameras: sky colours, not black');
const duvar = gorunumler.map((g) => ({ ...g, d: new Float32Array(w * h).fill(7 / Z) }));
assert.equal((await bulutKur(duvar, data, n, up, async () => {})).gok, null, 'no sky in the picture, no backdrop');
await assert.rejects(bulutKur(gorunumler.map((g) => ({ ...g, d: new Float32Array(w * h) })), data, n, up, async () => {}), /kurulamadı/);
console.log('nokta bulutu: OK');
