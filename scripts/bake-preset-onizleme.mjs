/**
 * AÇILIŞ SAHNESİNİN PRESET KAPAKLARINI BASAR → public/preset-onizleme/*.jpg
 *
 * Mod kapaklarıyla AYNI gerekçe (bkz. bake-mod-onizleme.mjs): açılış sahnesi
 * her kullanıcıda birebir aynı, o yüzden kapakları önceden basılabilir.
 * Kütüphane sekiz "önizleme yok" kutusuyla açılıyordu; kapak üretmek
 * kullanıcının sahnesini gerektirdiği için ilk açılışta dolu olması zaten
 * mümkün değildi.
 *
 * UYDURMA DEĞİL: her kare, o preset'in açılış sahnesine uygulanmış gerçek
 * motor çıktısı. Kullanıcı kendi görselini yükleyince bu kareler KULLANILMAZ
 * (bkz. presetOnizleme.ts · gomuluKapakKullan).
 *
 * ÇALIŞTIRMA — önce `npm run dev`, sonra:
 *     node scripts/bake-preset-onizleme.mjs
 *
 * Geliştirme aracıdır; `npm run verify` bunu çalıştırmaz (tarayıcı ister).
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  console.error('playwright bulunamadı. Kurulum: npm i -D playwright && npx playwright install chromium');
  process.exit(1);
}

const ADRES = process.env.SC_ADRES ?? 'http://localhost:5173/';
const EN = 192;
const BOY = 120;

/** Preset adı → dosya adı. Ad Türkçe ve " · " içeriyor; eşleme AÇIK yazılır
 *  ki ad değişince sessizce yanlış kapak gösterilmesin (presetOnizleme.ts
 *  aynı listeyi kullanır, verify-preset-onizleme ikisini karşılaştırır). */
const KAPAKLAR = [
  ['kristal · buz', 'kristal-buz'],
  ['kristal · obsidyen', 'kristal-obsidyen'],
  ['kristal · prizma', 'kristal-prizma'],
  ['sis', 'sis'],
  ['negatif', 'negatif'],
  ['terminal', 'terminal'],
  ['akış', 'akis'],
  ['iskelet', 'iskelet'],
];

const hedef = new URL('../public/preset-onizleme/', import.meta.url);
mkdirSync(hedef, { recursive: true });

const tarayici = await chromium.launch({
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const sayfa = await tarayici.newPage({ viewport: { width: 1440, height: 900 } });
await sayfa.goto(ADRES, { waitUntil: 'networkidle', timeout: 120000 });
await sayfa.waitForTimeout(12000);

/** Tuval tam ekran ve arayüz ONUN ÜSTÜNDE; kare alırken gizlenir, yoksa
 *  kapaklara uyarı bandı ve şerit giriyor. Sürekli gizli kalırsa düğmeler
 *  tıklanamaz, o yüzden yalnız yakalama anında. */
async function arayuz(gorunur) {
  await sayfa.evaluate((g) => {
    const tuval = document.querySelector('canvas');
    for (let n = tuval; n && n.parentElement && n !== document.body; n = n.parentElement) {
      for (const kardes of n.parentElement.children) {
        if (kardes !== n) kardes.style.visibility = g ? '' : 'hidden';
      }
    }
  }, gorunur);
}

// Kütüphane iki kapının arkasında: ileri araçlar → presetler.
await sayfa.locator('summary', { hasText: 'ileri araçlar' }).first().click();
await sayfa.waitForTimeout(500);
await sayfa.getByRole('button', { name: 'presetler', exact: true }).first().click();
await sayfa.waitForTimeout(800);

for (const [ad, dosya] of KAPAKLAR) {
  await sayfa.getByRole('button', { name: ad, exact: true }).first().click();
  // Preset mod da değiştirebiliyor (kristal presetleri); malzeme yeniden
  // kurulurken alınan kare bir öncekini gösterir.
  await sayfa.waitForTimeout(1600);
  await arayuz(false);
  await sayfa.waitForTimeout(350);
  const kutu = await sayfa.locator('canvas').first().boundingBox();
  const YAKINLIK = 0.58;
  const oran = EN / BOY;
  let sw = kutu.width * YAKINLIK;
  let sh = sw / oran;
  if (sh > kutu.height) { sh = kutu.height; sw = sh * oran; }
  const buyuk = await sayfa.screenshot({
    clip: { x: kutu.x + (kutu.width - sw) / 2, y: kutu.y + (kutu.height - sh) / 2, width: sw, height: sh },
    type: 'png',
    scale: 'css',
  });
  const kucuk = await sayfa.evaluate(async ([b64, en, boy]) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + b64;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = en; c.height = boy;
    c.getContext('2d').drawImage(img, 0, 0, en, boy);
    return c.toDataURL('image/jpeg', 0.78).split(',')[1];
  }, [buyuk.toString('base64'), EN, BOY]);
  await arayuz(true);
  const bayt = Buffer.from(kucuk, 'base64');
  writeFileSync(new URL(`${dosya}.jpg`, hedef), bayt);
  console.log(`${dosya}.jpg  ${EN}x${BOY}  ${(bayt.length / 1024).toFixed(1)} KB  ← ${ad}`);
}

await tarayici.close();
console.log('\nBasıldı. Kareler 192x120; kütüphanede 2 sütunlu ızgarada çizilir.');
