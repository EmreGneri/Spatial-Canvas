// Kare kare fotoğraf/video klibinin saf parçaları: hazır kamera hareketleri kapalı döngü mü, video
// zamanları ve çözme parçaları doğru mu. GPU/DOM gerekmez.
//   node scripts/verify-mp4-klip.mjs
import assert from 'node:assert/strict';
import { cameraMove } from '../src/engine/cameraMove.ts';
import { kadrajYolu, kesmeMi, parmakIzi, yatayOrtanca } from '../src/ui/klipKadraj.ts';
import { cozmeParcalari, geriDonus, hareketTuru, klipZamanlari } from '../src/ui/mp4Cek.ts';

const yakin = (a, b, eps = 1e-9, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} != ${b}`);

// ── hareketler: t = 0 ve t = 1 ekrandaki poz, dikişte hız da sürekli ──
for (const hareket of ['yaklas', 'yay', 'salla']) {
  const [bas, son] = [cameraMove(hareket, 0), cameraMove(hareket, 1)];
  for (const k of ['yaw', 'pitch']) { yakin(bas[k], 0, 1e-9, hareket); yakin(son[k], 0, 1e-9, hareket); }
  yakin(bas.distance, 1); yakin(son.distance, 1);
  const e = 1e-4, a = cameraMove(hareket, e), b = cameraMove(hareket, 1 - e);
  for (const k of ['yaw', 'pitch', 'distance']) {
    yakin(a[k] - bas[k], son[k] - b[k], 1e-7, `${hareket}/${k} dikişte hız değişmemeli`);
  }
  for (let t = 0; t < 1; t += 0.01) assert.ok(cameraMove(hareket, t).distance > 0.5, 'kamera hedefe girmez');
}

// ── uzun klip hareketi yavaşlatmaz, tur tam sayı kalır ──
assert.deepEqual([45, 150, 300, 600].map((n) => hareketTuru(n)), [1, 1, 2, 4]);

// ── video zamanları ──
{
  const duz = klipZamanlari(2, 0, 20, 5, false);
  assert.equal(duz.length, 150);
  yakin(duz[0], 2); yakin(duz[149], 2 + 5 * 149 / 150);
  // Sona yakın başlatılırsa başlangıç geri çekilir, sondan taşmaz.
  const sonda = klipZamanlari(19, 0, 20, 5, false);
  yakin(sonda[0], 15); assert.ok(Math.max(...sonda) < 20);
  // Kısa video: klip kısalır.
  assert.equal(klipZamanlari(1, 0, 3, 10, false).length, 90);
  // İlk karesi sıfırda olmayan dosya.
  assert.ok(Math.min(...klipZamanlari(0, 0.5, 8, 5, false)) >= 0.5);
  // İleri-geri: uç nokta bir kez geçer, son kare ilk karenin komşusudur.
  const sar = klipZamanlari(2, 0, 20, 5, true);
  assert.equal(sar.length, 150);
  yakin(sar[75], 4.5); yakin(sar[149], sar[1]);
}

// ── çözme parçaları: birleşince aynı sıra, her parça ileri çözülür ──
for (const geri of [false, true]) {
  const z = klipZamanlari(2, 0, 20, 5, geri), p = cozmeParcalari(z);
  assert.deepEqual(p.flatMap((x) => x.ters ? [...x.zamanlar].reverse() : x.zamanlar), z);
  for (const { zamanlar, ters } of p) {
    for (let i = 1; i < zamanlar.length; i++) assert.ok(zamanlar[i] >= zamanlar[i - 1], 'çözücü yalnız ileri gider');
    if (ters) assert.ok(zamanlar.length <= 8, 'geri parça belleği sınırlı');
  }
  if (!geri) assert.equal(p.length, 1);
}

// ── kadraj takibi ──
{
  // Ortanca: büyük kişi solda (0,2-0,4), küçük kişi sağda. Ortalama araya düşerdi.
  const w = 100, m = Float32Array.from({ length: w * 10 }, (_, i) => +((i % w >= 20 && i % w < 40) || i % w >= 95));
  const o = yatayOrtanca(m, w, 10);
  assert.ok(o.x > 0.2 && o.x < 0.4); yakin(o.alan, 0.25, 1e-6);
  assert.equal(yatayOrtanca(new Float32Array(w * 10), w, 10), null);

  // Kesme: ışığın açılıp kısılması kesme değildir, başka resim kesmedir, kararma sayılmaz.
  const resim = (f) => parmakIzi(Array.from({ length: 1024 * 4 }, (_, i) => f((i >> 2) % 32, i >> 7)));
  const a = (x, y) => 60 + 5 * Math.abs(x - 10) + y, b = (x, y) => 200 - 6 * Math.abs(y - 20) + (x % 3);
  assert.equal(kesmeMi(resim(a), resim((x, y) => 0.4 * a(x, y) + 20)), false);
  assert.equal(kesmeMi(resim(a), resim(b)), true);
  assert.equal(kesmeMi(resim(a), resim(() => 0)), false);

  // Yol: yüzü izler, eksik ölçümü doldurur, yandaki yüze atlamaz, kesmede eski yerden sürüklenmez.
  const yer = (i) => (i % 3 ? null : i < 60
    ? { yuz: i % 12 ? [{ x: 0.3, alan: 0.02 }, { x: 0.8, alan: 0.01 }] : [{ x: 0.8, alan: 0.01 }], govde: null }
    : { yuz: [], govde: 0.7 });
  const yol = kadrajYolu(Array.from({ length: 90 }, (_, i) => yer(i)), [60], 30);
  yol.forEach((x, i) => yakin(x, i < 60 ? 0.3 : 0.7, 1e-9, `kare ${i}`));
  // Kimse bulunmazsa ortada kalır.
  assert.ok(kadrajYolu(new Array(30).fill(null), [], 30).every((x) => x === 0.5));

  // İleri-geri: dönüşte aynı an aynı yolu okur.
  for (const sure of [5, 4.9]) {
    const z = klipZamanlari(2, 0, 20, sure, true), { ileri, sira } = geriDonus(z);
    sira.forEach((j, i) => { assert.ok(j < ileri); yakin(z[j], z[i], 1e-9); });
  }
  assert.deepEqual(geriDonus([1, 2, 3]), { ileri: 3, sira: [0, 1, 2] });
}

console.log('verify-mp4-klip: OK');
