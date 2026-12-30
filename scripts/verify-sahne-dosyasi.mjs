// Opening a saved 3DGS scene, its drawing size, walking and disc look. No GPU.
import assert from 'node:assert/strict';
import { gaussiansToPly } from '../src/vendor/splat.js/io/ply.js';
import { DISC_SIGMA, discRenderSrc, makeRenderSrc } from '../src/vendor/splat.js/gs/shaders.js';
import {
  cekimiEkle, sahneOku, sahneOlcusu, sigdir, tahminiYol, SAHNE_DOSYASI, SPLAT_TAVANI, YUKARI_EKSENLERI,
} from '../src/engine/reconstruction/sahneDosyasi.ts';
import { bakanKamera, kadrajaSigdir, kameraMerkezi } from '../src/engine/reconstruction/egitim3dgs.ts';
import { diskGaussians, DISK_SIGMA } from '../src/engine/reconstruction/gaussianDeform.ts';
import { cekimTuru, flyHizi, flyStep, kureSiniri } from '../src/ui/egitimControls.ts';
import { cizimBoyutu, hareketOrani } from '../src/ui/cizimOlcusu.ts';

const near = (a, b, msg, eps = 1e-5) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} != ${b}`);
const GENIS = 1 << 30;

/** `n` splats on a line; the opacity logit falls with the index, colour is SH-DC. */
function sahne(n, shK = 3) {
  const data = new Float32Array(n * 16), sh = new Float32Array(n * shK * 3);
  for (let i = 0; i < n; i++) {
    data.set([i, 2 * i, -i, -3, -3.5, -5, 1, 0, 0, 0, 0.1, 0.2, 0.3, 2 - i * 0.01, 0, 0], i * 16);
    for (let j = 0; j < shK * 3; j++) sh[i * shK * 3 + j] = i + j / 100;
  }
  return { data, sh, shK };
}

// ── our own export comes back unchanged, with its capture ──
const s = sahne(50);
const cekim = {
  kamera: { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 2], f: 700, cx: 480, cy: 270, w: 960, h: 540 },
  yukari: [0, -1, 0], pivot: [1, 2, 3], yol: Array.from({ length: 200 }, (_, i) => [i, 0, 0, 0, 0, 1]),
};
const ply = gaussiansToPly(s.data, 50, s.sh, 3, 'sh');
const geri = await sahneOku(cekimiEkle(ply, cekim), GENIS);
assert.equal(geri.n, 50);
assert.equal(geri.shK, 3);
for (let i = 0; i < 50 * 16; i++) near(geri.data[i], s.data[i], `row value ${i}`);
assert.deepEqual([...geri.sh], [...s.sh], 'view-dependent colour keeps its order');
assert.deepEqual(geri.cekim.pivot, [1, 2, 3]);
assert.equal(geri.cekim.kamera.f, 700);
assert.equal(geri.cekim.yol.length, 64, 'long paths are thinned');
assert.equal(geri.cekim.yol[0][0], 0);
assert.equal(geri.cekim.yol[63][0], 199);
// Without the comment it is a foreign file; a damaged comment must not break it either.
assert.equal((await sahneOku(ply, GENIS)).cekim, null);
assert.equal((await sahneOku(cekimiEkle(ply, { ...cekim, pivot: [NaN, 0, 0] }), GENIS)).cekim, null);

// ── adapter limits: the faintest splats go first, then view-dependent colour ──
assert.deepEqual(sigdir(1000, 15, GENIS), { n: 1000, shK: 15 });
assert.deepEqual(sigdir(1000, 15, 100_000), { n: 1000, shK: 8 });
assert.equal(sigdir(9e6, 0, 2 ** 31).n, SPLAT_TAVANI);
const az = await sahneOku(ply, 68 * 21);
assert.equal(az.n, 20);
assert.equal(az.toplam, 50);
assert.deepEqual([...Array(20).keys()], Array.from({ length: 20 }, (_, i) => az.data[i * 16]), 'the most visible stay, in file order');

// ── .splat ──
const kayit = new DataView(new ArrayBuffer(64));
[1, 2, 3, 0.1, 0.2, 0.3].forEach((v, j) => kayit.setFloat32(j * 4, v, true));
[255, 128, 0, 200, 255, 128, 128, 128].forEach((v, j) => kayit.setUint8(24 + j, v)); // the second splat stays invisible
const splat = await sahneOku(Object.assign(new Blob([kayit.buffer]), { name: 'oda.splat' }), GENIS);
assert.equal(splat.n, 1);
near(splat.data[3], Math.log(0.1), 'size becomes a logarithm');
near(1 / (1 + Math.exp(-splat.data[13])), 200 / 255, 'opacity');
near(0.5 + 0.28209479 * splat.data[10], 1, 'red');
near(splat.data[6], 127 / 128, 'rotation w first');

// ── files that must be refused with a readable reason ──
const metin = (t) => new Blob([t]);
await assert.rejects(sahneOku(metin('ply\nformat ascii 1.0\nelement vertex 1\nend_header\n0'), GENIS), /binary/);
await assert.rejects(sahneOku(metin('ply\nformat binary_little_endian 1.0\nelement vertex 1\nproperty float x\nend_header\n0000'), GENIS), /Gaussian sahnesi değil/);
await assert.rejects(sahneOku(metin('ply\nformat binary_little_endian 1.0\nelement chunk 1\nproperty float min_x\nend_header\n'), GENIS), /sıkıştır/);
await assert.rejects(sahneOku(ply.slice(0, ply.size - 40), GENIS), /eksik/);
await assert.rejects(sahneOku(metin('merhaba'), GENIS));
assert.ok(SAHNE_DOSYASI.test('Oda.PLY') && SAHNE_DOSYASI.test('a.splat') && !SAHNE_DOSYASI.test('ply.mp4'));

// ── guessed cameras of a foreign file look at the middle, level, from the same distance ──
const { pivot, uzaklik } = sahneOlcusu(s.data, 50);
for (const yukari of YUKARI_EKSENLERI) {
  const pozlar = tahminiYol(pivot, uzaklik, yukari).map((p) => bakanKamera(cekim.kamera, p.slice(0, 3), p.slice(3), yukari));
  for (const k of pozlar) {
    const C = kameraMerkezi(k), d = pivot.map((v, i) => v - C[i]);
    near(Math.hypot(...d), uzaklik, 'distance', 1e-3);
    near(d.reduce((a, v, i) => a + v * k.R[6 + i], 0), uzaklik, 'looks at the middle', 1e-3);
    near(yukari.reduce((a, v, i) => a + v * k.R[i], 0), 0, 'horizon is level');
    assert.ok(yukari.reduce((a, v, i) => a + v * k.R[3 + i], 0) < 0, 'up is up in the picture (y points down)');
  }
  assert.equal(cekimTuru(pozlar, pivot), 'yorunge');
}

// ── drawing size ──
const oran = { w: 960, h: 540 };
assert.deepEqual(cizimBoyutu(1000, 1000, 1, oran), { w: 1000, h: 563 }, 'keeps the picture shape');
assert.deepEqual(cizimBoyutu(1000, 800, 1.5, null), { w: 1500, h: 1200 }, 'fills the panel');
for (const [en, boy] of [[3840, 2160], [1200, 3000], [5000, 900]]) {
  const { w, h } = cizimBoyutu(en, boy, 2, null);
  assert.ok(Math.max(w, h) <= 2560 && Math.min(w, h) <= 1440, `${w}×${h} fits the renderer`);
}
assert.equal(hareketOrani(10, 2000), 1);
near(hareketOrani(80, 2000), 0.5, 'four times too slow: half the side');
near(hareketOrani(5000, 2000), 640 / 2000, 'never below the floor');

// The lens keeps the whole original frame and its centre, whatever the size; the same size gives the same lens.
const k = cekim.kamera;
assert.deepEqual(kadrajaSigdir(k, 960, 540), { f: 700, fy: 700, cx: 480, cy: 270, w: 960, h: 540 });
for (const [w, h] of [[1920, 1080], [1000, 1000], [600, 1400], [2560, 800]]) {
  const m = kadrajaSigdir(k, w, h);
  assert.ok(m.f >= k.f * Math.min(w / k.w, h / k.h) - 1e-9, 'never smaller than the whole frame inside');
  assert.ok(m.f <= k.f * Math.max(w / k.w, h / k.h) + 1e-9, 'never closer than covering the panel');
  near(m.cx, w / 2, 'centre x'); near(m.cy, h / 2, 'centre y');
}

// ── walking ──
const yukari = [0, -1, 0], a = Math.PI / 4;
const asagi = { ...k, R: [1, 0, 0, 0, Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a)], t: [0, 0, 0] };
const sinir = kureSiniri([0, 0, 0], 4), ileri = { forward: 1, right: 0, vertical: 0 };
let C = kameraMerkezi(flyStep(asagi, ileri, 1, sinir, yukari, undefined, true));
near(C[1], 0, 'looking down does not sink the camera'); near(C[2], 1, 'full speed along the ground');
C = kameraMerkezi(flyStep(asagi, ileri, 1, sinir, yukari));
near(C[1], Math.SQRT1_2, 'without eye level W follows the view');
C = kameraMerkezi(flyStep(asagi, ileri, 100, sinir, yukari, undefined, true));
assert.ok(Math.hypot(...C) <= 4 + 1e-6, 'stays inside the ball');

let hiz = { forward: 0, right: 0, vertical: 0 };
hiz = flyHizi(hiz, ileri, 1, 1 / 60);
assert.ok(hiz.forward > 0 && hiz.forward < 0.3, 'starts gently');
for (let i = 0; i < 60; i++) hiz = flyHizi(hiz, ileri, 1, 1 / 60);
near(hiz.forward, 1, 'reaches full speed', 0.01);
for (let i = 0; i < 60; i++) hiz = flyHizi(hiz, { forward: 0, right: 0, vertical: 0 }, 1, 1 / 60);
assert.equal(hiz.forward, 0, 'and really stops');

// ── disc look: round, opaque, no haze, source untouched; the shader anchor still exists ──
assert.equal(DISK_SIGMA, DISC_SIGMA);
const once = s.data.slice();
once[13] = -3; // faint
const disk = diskGaussians(once, 50, 1);
assert.equal(disk[13], -20);
for (let i = 1; i < 50; i++) {
  const b = i * 16;
  assert.ok(disk[b + 3] === disk[b + 4] && disk[b + 4] === disk[b + 5] && disk[b + 13] === 9);
  assert.deepEqual([...disk.slice(b, b + 3)], [...once.slice(b, b + 3)]);
}
near(diskGaussians(once, 50, 2)[19] - disk[19], Math.log(2), 'size slider');
assert.throws(() => diskGaussians(once, 50, 0), RangeError);
const cekirdek = makeRenderSrc();
assert.notEqual(discRenderSrc(cekirdek), cekirdek);
console.log('verify-sahne-dosyasi: ok');
