/**
 * KOMUT GÜCÜ — ekranda aynı anda TEK tam güçte komut.
 *
 * Kural (tema.ts · komut, docs/ui-inspo/OKU.md): birincil eylem dolgulu
 * değil ÇERÇEVELİ gösterilir, ve ekranda bir anda yalnız biri tam güçte
 * durur. Vurgu dolguyla değil çerçeve gücüyle verilir.
 *
 * İki komut var ve birbirinin tersi olmak ZORUNDA:
 *   kendi görüntün yokken → ＋ Kaynak tam,      dışa aktar sakin
 *   kendi görüntün varken → ＋ Kaynak sakin,    dışa aktar tam
 *
 * Biri değişip öteki unutulursa ya ekranda iki tam güçte komut olur (vurgu
 * her yerdeyse vurgu yok) ya da hiç olmaz — sahne geldiğinde "şimdi ne
 * yapmalıyım" sorusunun görsel cevabı kalmaz. İkisi ayrı dosyada olduğu
 * için bu sessizce bozulur; o yüzden ölçülür.
 */
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const kok = new URL('../', import.meta.url);
const app = readFileSync(new URL('src/App.tsx', kok), 'utf8');
const serit = readFileSync(new URL('src/ui/TransportSerit.tsx', kok), 'utf8');

// Kaynak bayrağı dört kaynağın hepsini kapsar
const bayrak = app.match(/const kendiKaynagiVar = ([^;]+);/);
assert.ok(bayrak, 'kendiKaynagiVar tanımlı değil');
for (const kosul of ['videoDosya', 'cameraOn', 'egitimDosya', 'photoPreview']) {
  assert.ok(bayrak[1].includes(kosul), `kendiKaynagiVar ${kosul} durumunu saymıyor`);
}

// İki komut birbirinin tersi
assert.match(
  app,
  /komut\(kendiKaynagiVar \? 'sakin' : 'tam'\)/,
  '＋ Kaynak kapısı komut gücünü kendiKaynagiVar\'a bağlamıyor',
);
assert.match(
  app,
  /ciktiGucu=\{kendiKaynagiVar \? 'tam' : 'sakin'\}/,
  'dışa aktar kapısı kaynak kapısının TERSİ değil — ikisi aynı anda tam ya da ikisi birden sakin kalır',
);

// Komut çerçevelidir, dolgulu değil
const tema = readFileSync(new URL('src/ui/tema.ts', kok), 'utf8');
const govde = tema.slice(tema.indexOf('export function komut('));
const komutGovde = govde.slice(0, govde.indexOf('\n}'));
assert.match(komutGovde, /background: 'transparent'/, 'komut dolgulu — çerçeveli olmalı');
assert.match(komutGovde, /borderColor:\s*\n?\s*guc === 'tam'/, 'komut gücü çerçeveye bağlı değil');

// Çıktı kapısı komut sınıfını kullanıyor
assert.match(serit, /<summary style=\{komut\(ciktiGucu\)\}>/, 'dışa aktar komut sınıfını kullanmıyor');

// Kelime işareti makine sesinde
assert.ok(
  !/fontWeight: 600, letterSpacing: 0\.2 \}\}>spatial-canvas/.test(app),
  'kelime işareti hâlâ kalın sans — makine sesinde olmalı',
);
assert.match(app, /makineSesi\([^)]*\), textTransform: 'none'[^>]*>spatial-canvas/,
  'kelime işareti makineSesi kullanmıyor, ya da textTransform açık (sayfa dili tr: "i" → "İ")');

console.log('verify-komut-gucu: OK · iki komut birbirinin tersi, çerçeveli, kelime işareti makine sesinde');
