/**
 * DAR EKRAN DÜZENİ — telefon ve tablette ekranın sözleşmesi.
 *
 * Dar düzen geniş düzenden AYRI dallarda çiziliyor, o yüzden geniş ekranda
 * yapılan bir düzeltme dar ekrana kendiliğinden geçmiyor. Burada tutulan
 * dört şey, dar ekranda ÖLÇÜLEREK bulunmuş hatalar:
 *
 *  1. Çıktı şeridi katlı. Açık hâli dokuz kumanda (PNG · boyut · WebM · üç
 *     süre · PLY · imza · AR) ve tuvalin altındaki bütün yeri yiyordu.
 *  2. Tuvalin taban yüksekliği var. 16/10 oranı yüksekliği GENİŞLİKTEN
 *     türetiyor: 390 px'lik telefonda sahne 844 px'lik ekranın %27'siydi.
 *  3. İpucu tek kopya ve ekrana göre değişiyor. İki yerde birden
 *     çiziliyordu, üstelik dokunmatikte Shift ve hover'dan söz ediyordu.
 *  4. İleri araçlar tek kopya. Hem şeritte hem sayfada çiziliyordu.
 *  5. Efektler bir kapının arkasında değil: geniş ekranda sağ üstteki düğme,
 *     dar ekranda rafın kendi katlı çubuğu.
 */
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const kok = new URL('../', import.meta.url);
const app = readFileSync(new URL('src/App.tsx', kok), 'utf8');
const serit = readFileSync(new URL('src/ui/TransportSerit.tsx', kok), 'utf8');
const mod = readFileSync(new URL('src/ui/ModeSelector.tsx', kok), 'utf8');

// 1 — çıktı dar ekranda katlı
assert.match(app, /ciktiKatlanir=\{sunum \|\| dar\}/,
  'çıktı şeridi dar ekranda katlanmıyor — dokuz kumanda tuvalin altını dolduruyor');
assert.match(serit, /<button\s+type="button"\s+style=\{komut\(ciktiGucu\)\}/,
  'katlı çıktı düğmesi komut sınıfında değil — dar ekranda hiç tam güçte komut kalmaz');

// 2 — tuvalin tabanı
assert.match(app, /\.\.\.\(dar \? \{ minHeight: '[^']+' \} : null\)/,
  'dar ekranda tuvalin taban yüksekliği yok — sahne ekranın dörtte birine düşüyor');

// 3 — ipucu tek kopya, ekrana göre
const ipuclari = app.match(/sürükle-bırak · tıkla-döndür/g) ?? [];
assert.equal(ipuclari.length, 1, `masaüstü ipucu ${ipuclari.length} yerde — tek kopya olmalı`);
assert.match(app, /tek parmak = döndür/, 'dokunmatik ipucu yok');
const dokunmatik = app.slice(app.indexOf('tek parmak = döndür'));
assert.ok(!/Shift|hover/.test(dokunmatik.slice(0, 80)),
  'dokunmatik ipucu Shift ya da hover diyor — ikisi de parmakla yok');

// 4 — ileri araçlar ve sahne araçları tek kopya
assert.ok(!/\{!tamEkran && advancedTools\}/.test(app),
  'ileri araçlar hem şeritte hem sayfada çiziliyor');
assert.match(app, /advancedTools=\{advancedTools\}/,
  'ileri araçlar transport şeridine verilmiyor — dar ekranda hiç görünmez');
const canli = mod.match(/<LivePhotoControls engine=\{engine\} \/>/g) ?? [];
assert.equal(canli.length, 1, `canlı fotoğraf kumandası ${canli.length} kez çiziliyor`);
assert.match(mod, /\{!araclarAyri && <SahneAraclari/,
  'sahne araçları araclarAyri ile ayrılmıyor — dar ekranda hem şeritte hem kapıda çıkar');

// 5 — efektler göz önünde
assert.equal((app.match(/setEfektAcik\(\(v\) => !v\)/g) ?? []).length, 1, 'efektler düğmesi tek kopya olmalı');
assert.ok(app.indexOf('setEfektAcik((v) => !v)') > app.indexOf("'scene-vision-controls'"),
  'efektler düğmesi yine ileri araçlar kapısının arkasında');
assert.match(app, /display: \(dar \? !sunum : efektAcik\) \? 'contents' : 'none'/,
  'dar ekranda efekt rafı gizli — orada onu açan düğme yok');

console.log('verify-dar-duzen: OK · çıktı katlı, tuvalin tabanı var, ipucu ve araçlar tek kopya');
