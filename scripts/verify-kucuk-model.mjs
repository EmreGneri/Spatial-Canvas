/** Küçük model: paket açılınca aynı graf ve aynı boy çıkar, ağırlık yalnız bir ölçek adımının yarısı kadar oynar. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { assetManifest } from './asset-manifest.mjs';
import { agirliklar, KUCUK_BLOK, KUCUK_IMZA, kucult } from './kucuk-model.mjs';
import * as istemci from '../src/kucukModel.ts';

const { kucukAc, yarimBit: bitten } = istemci;
assert.deepEqual([istemci.KUCUK_IMZA, istemci.KUCUK_BLOK], [KUCUK_IMZA, KUCUK_BLOK], 'paketleyen ve açan aynı biçimi kullanır');

const yarimBit = (v) => bitten(new Uint32Array(Float32Array.of(v).buffer)[0]);

// Küçük bir ONNX iskeleti: ModelProto { ir_version, graph { node, initializer[] } }.
const vi = (n) => { const o = []; do { o.push((n & 127) | (n > 127 ? 128 : 0)); n = Math.floor(n / 128); } while (n); return Buffer.from(o); };
const parca = (no, b) => Buffer.concat([vi(no * 8 + 2), vi(b.length), b]);
const tam = (no, n) => Buffer.concat([vi(no * 8), vi(n)]);
const agirlik = (ad, tur, ham) => parca(5, Buffer.concat([tam(1, 1), tam(2, tur), parca(8, Buffer.from(ad)), parca(9, ham)]));
let tohum = 1;
const rast = () => ((tohum = (tohum * 48271) % 2147483647) / 2147483647 - .5) * .3;
const N = 5000; // 64'ün katı değil: son blok kısa kalır
const f32 = Float32Array.from({ length: N }, rast), f16 = Uint16Array.from({ length: N + 1 }, () => yarimBit(rast()));
f32.fill(0, 64, 128); // bütünüyle sıfır blok
const az = Float32Array.from({ length: 10 }, rast);
const onnx = Buffer.concat([tam(1, 8), parca(7, Buffer.concat([
  parca(1, Buffer.from('dugum')), agirlik('a', 1, Buffer.from(f32.buffer)), agirlik('kucuk', 1, Buffer.from(az.buffer)),
  agirlik('tam sayi', 7, Buffer.alloc(40000, 3)), agirlik('b', 10, Buffer.from(f16.buffer)), parca(2, Buffer.from('graf'))])), parca(8, Buffer.from('opset'))]);

const bolge = agirliklar(onnx);
assert.deepEqual(bolge.map(([, adet, tur]) => [adet, tur]), [[N, 1], [N + 1, 10]], 'yalnız büyük float ağırlıklar seçilir');
const paket = kucult(onnx), kopya = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
assert.ok(onnx.length - paket.length > (N * 6) * .6, 'ağırlıklar yaklaşık üçte birine iner');
assert.deepEqual(kucult(onnx), paket, 'aynı girdi aynı paketi verir');
const acik = Buffer.from(await kucukAc(kopya(paket)));
assert.equal(acik.length, onnx.length);
const disi = (b) => { const c = Buffer.from(b); for (const [konum, adet, tur] of bolge) c.fill(0, konum, konum + adet * (tur === 1 ? 4 : 2)); return c; };
assert.deepEqual(disi(acik), disi(onnx), 'ağırlık dışındaki her bayt aynı');

const yarim = (h) => { const us = (h >> 10) & 31, m = h & 1023; return (h & 0x8000 ? -1 : 1) * (us ? (1 + m / 1024) * 2 ** (us - 15) : m * 2 ** -24); };
for (const [konum, adet, tur] of bolge) {
  const oku = (b, i) => tur === 1 ? b.readFloatLE(konum + i * 4) : yarim(b.readUInt16LE(konum + i * 2));
  for (let a = 0; a < adet; a += KUCUK_BLOK) {
    const s = Math.min(adet, a + KUCUK_BLOK);
    let en = 0, hata = 0;
    for (let i = a; i < s; i++) { en = Math.max(en, Math.abs(oku(onnx, i))); hata = Math.max(hata, Math.abs(oku(onnx, i) - oku(acik, i))); }
    assert.ok(hata <= en / 127 * .5 + en * 2 ** -11 + 1e-9, `blok ${a}: hata ${hata}, en büyük ağırlık ${en}`);
  }
}
for (let h = 0; h < 0x7bff; h += 7) {
  const v = yarim(h), ara = yarim(h + 1) - v;
  assert.equal(yarimBit(v), h); assert.equal(yarimBit(-v), h | 0x8000);
  assert.equal(yarimBit(v + ara / 2), h & 1 ? h + 1 : h, 'tam ortada çifte yuvarlanır');
  assert.equal(yarimBit(v + ara * .6), h + 1);
}

const tamModel = new ArrayBuffer(64);
assert.equal(await kucukAc(tamModel), tamModel, 'paket olmayan dosya (HF yedeği) olduğu gibi geçer');

// Yayın listesi: küçük kopya girer, asıl dosya girmez; yerelde dosya varsa sabitlenen özetle aynıdır.
const yayin = assetManifest({}), kucukler = yayin.filter((a) => a.asil);
assert.equal(kucukler.length, 2);
for (const a of kucukler) {
  assert.ok(!yayin.some((b) => b.path === a.asil.path), `${a.asil.path} yayına girmemeli`);
  assert.ok(a.size < a.asil.size * .65 && /^[a-f0-9]{64}$/.test(a.sha256) && /^[a-f0-9]{64}$/.test(a.asil.sha256));
  const yerel = new URL(`../public/${a.path}`, import.meta.url);
  if (existsSync(yerel)) assert.equal(createHash('sha256').update(readFileSync(yerel)).digest('hex'), a.sha256, a.path);
}
const kaynak = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
assert.match(kaynak('src/engine/reconstruction/segmentation.ts'), /birefnetAsset\.kucuk\)\.then\(kucukAc\)/);
assert.match(kaynak('scripts/fetch-assets.mjs'), /kucult\(await readFile\(asil\)\)/);
console.log('verify-kucuk-model: OK');
