/**
 * PRESET KAPAKLARI — kütüphanenin açılışta boş olmaması.
 *
 * Kütüphane sekiz "önizleme yok" kutusuyla açılıyordu ve dolması
 * kullanıcının kendi sahnesini gerektirdiği için ilk açılışta dolu olması
 * mümkün değildi. Gömülü kareler bunu çözüyor; burada tutulanlar:
 *
 *  1. Her hazır preset'in bir karesi VAR, dolu ve BİRBİRİNDEN FARKLI.
 *  2. Ad eşlemesi üç yerde tutarlı: presets.ts (gerçek adlar),
 *     presetOnizleme.ts (arayüzün haritası), bake betiği (basılan dosyalar).
 *     Bir ad değişip öteki unutulursa kart sessizce yer tutucuya döner.
 *  3. Gömülü kareler yalnız açılış sahnesinde kullanılır.
 *  4. Kapağı olan preset "eksik" sayılmaz, yoksa dolu kütüphanenin üstünde
 *     "8 kapağı bu sahneden üret" yazar.
 */
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';

const kok = new URL('../', import.meta.url);
const oku = (y) => readFileSync(new URL(y, kok), 'utf8');

// Gerçek preset adları
const presets = oku('src/shaders/presets.ts');
const govde = presets.slice(presets.indexOf('BUILT_IN_PRESETS'));
const adlar = [...govde.matchAll(/\{\s*\n?\s*(?:\/\/[^\n]*\n\s*)*name: '([^']+)'/g)].map((m) => m[1]);
assert.ok(adlar.length >= 8, `hazır preset bulunamadı (${adlar.length})`);

// Arayüzün haritası
const onizleme = oku('src/ui/presetOnizleme.ts');
const harita = onizleme.slice(onizleme.indexOf('GOMULU_PRESET_KAPAK'));
const haritaGovde = harita.slice(0, harita.indexOf('};'));
const yollar = new Map(
  [...haritaGovde.matchAll(/'?([^':\n]+)'?:\s*'\/preset-onizleme\/([a-z0-9-]+)\.jpg'/g)]
    .map((m) => [m[1].trim().replace(/^'|'$/g, ''), m[2]]),
);

// 2 — her gerçek adın haritada karşılığı var
for (const ad of adlar) {
  assert.ok(yollar.has(ad), `"${ad}" preset'inin gömülü kapağı yok — kart yer tutucuya düşer`);
}
// ve haritada gerçek olmayan ad yok
for (const ad of yollar.keys()) {
  assert.ok(adlar.includes(ad), `GOMULU_PRESET_KAPAK'ta "${ad}" var ama böyle bir preset yok`);
}
// basma betiği aynı listeyi tutuyor
const betik = oku('scripts/bake-preset-onizleme.mjs');
for (const [ad, dosya] of yollar) {
  assert.ok(betik.includes(`'${ad}'`) || betik.includes(`['${ad}'`),
    `basma betiği "${ad}" preset'ini basmıyor`);
  assert.ok(betik.includes(`'${dosya}'`), `basma betiği ${dosya}.jpg üretmiyor`);
}

// 1 — kareler dolu ve farklı
const ozetler = new Map();
for (const [ad, dosya] of yollar) {
  const yol = new URL(`public/preset-onizleme/${dosya}.jpg`, kok);
  const boyut = statSync(yol).size;
  assert.ok(boyut > 600, `${dosya}.jpg çok küçük (${boyut} bayt) — kare boş basılmış olabilir`);
  assert.ok(boyut < 20_000, `${dosya}.jpg çok büyük (${boyut} bayt) — 192x120'ye indirilmemiş`);
  const ozet = createHash('sha256').update(readFileSync(yol)).digest('hex');
  const ikiz = ozetler.get(ozet);
  assert.ok(!ikiz, `${dosya}.jpg ile ${ikiz}.jpg birebir aynı — betik preset uygulanmasını beklememiş`);
  ozetler.set(ozet, dosya);
  void ad;
}

// 3 ve 4
const bolum = oku('src/ui/PresetSection.tsx');
assert.match(bolum, /kapaklar\[ad\] \?\? \(gomuluKapakKullan \? GOMULU_PRESET_KAPAK\[ad\] : undefined\)/,
  'gömülü kapaklar kaynak koşuluna bağlı değil — kullanıcının sahnesinde yanlış kare gösterilir');
assert.match(bolum, /const eksikKapak = tumPresetler\.reduce\(\(n, p\) => \(kapakBul\(p\.name\)/,
  'eksik kapak sayımı gömülü kareleri saymıyor — dolu kütüphanede "üret" uyarısı çıkar');

console.log(`verify-preset-onizleme: OK · ${yollar.size} gömülü kare, hepsi farklı, ad eşlemesi üç yerde tutarlı`);
