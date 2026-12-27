/**
 * MOD ÖNİZLEMELERİ — şerit kapaklarının sözleşmesi.
 *
 * Neyi koruyor:
 *  1. Altı gömülü kare VAR, boş değil ve BİRBİRİNDEN FARKLI. Basma betiği
 *     mod değişimini beklemezse altı karenin altısı da aynı çıkar ve şerit
 *     sessizce anlamsızlaşır — gözle fark edilmesi zor, bu yüzden ölçülür.
 *  2. Kapaklar preset deposuyla aynı KAYNAK ayrımını kullanır: başka bir
 *     görsele geçince bu sahnenin kareleri gösterilmez.
 *  3. Gömülü kareler YALNIZ açılışın sentetik sahnesinde kullanılır.
 *  4. Kapağı olmayan mod için görüntü UYDURULMAZ.
 */
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';

const MODLAR = ['points', 'ascii', 'neon', 'solid', 'splat', 'crystal'];
const kok = new URL('../', import.meta.url);

// 1 — altı kare, dolu ve farklı
const ozetler = new Map();
for (const mod of MODLAR) {
  const yol = new URL(`public/mod-onizleme/${mod}.jpg`, kok);
  const boyut = statSync(yol).size;
  assert.ok(boyut > 600, `${mod}.jpg çok küçük (${boyut} bayt) — kare boş basılmış olabilir`);
  assert.ok(boyut < 20_000, `${mod}.jpg çok büyük (${boyut} bayt) — 192x120'ye indirilmemiş`);
  const ozet = createHash('sha256').update(readFileSync(yol)).digest('hex');
  const ikiz = ozetler.get(ozet);
  assert.ok(!ikiz, `${mod}.jpg ile ${ikiz}.jpg birebir aynı — basma betiği mod değişimini beklememiş`);
  ozetler.set(ozet, mod);
}

// 2 — paylaşılan depo, kaynak başına ayrım
const kaynak = readFileSync(new URL('src/ui/modOnizleme.ts', kok), 'utf8');
assert.match(kaynak, /from '\.\/presetOnizleme'/, 'mod kapakları preset deposunu kullanmıyor — kaynak ayrımı kaybolur');
assert.match(kaynak, /const ONEK = 'mod:'/, 'mod kapakları ön eki yok — preset adlarıyla çakışabilir');

// 3 — gömülü kareler yalnız sentetik sahnede
const app = readFileSync(new URL('src/App.tsx', kok), 'utf8');
// Dört kaynak bayrağı tek yerde (kendiKaynagiVar) toplanıyor; onun dördünü
// de saydığını verify-komut-gucu tutuyor. Burada bağlantının o bayrağa
// yapıldığı aranır — kopyalanmış bir koşul listesi ikisinden biri
// güncellenmeyince sessizce ayrışır.
const baglantilar = app.match(/gomuluKapakKullan=\{([^}]*)\}/g) ?? [];
assert.ok(baglantilar.length >= 2,
  `gomuluKapakKullan ${baglantilar.length} yerde bağlı — mod şeridi ve preset kütüphanesi için ikisi de gerekli`);
for (const b of baglantilar) {
  assert.match(b, /\{!kendiKaynagiVar\}/,
    `gömülü kareler kendiKaynagiVar'a bağlı değil: ${b}`);
}

// 4 — kapağı olmayan mod için uydurma yok
const secici = readFileSync(new URL('src/ui/ModeSelector.tsx', kok), 'utf8');
assert.match(secici, /opacity: kapak \?/, 'kapağı olmayan mod sönük gösterilmiyor — boş kare "bu mod böyle görünür" der');
assert.ok(!/linear-gradient/.test(secici), 'mod karesinde uydurma gradyan var');

console.log(`verify-mod-onizleme: OK · ${MODLAR.length} gömülü kare, hepsi farklı, kaynak ayrımı ve dürüstlük kuralı yerinde`);
