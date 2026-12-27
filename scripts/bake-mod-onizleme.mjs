/**
 * AÇILIŞ SAHNESİNİN MOD KARELERİNİ BASAR → public/mod-onizleme/*.jpg
 *
 * NEDEN GÖMÜLÜ: uygulama sentetik açılış sahnesiyle başlar ve o sahne her
 * kullanıcıda birebir aynıdır. Şeritteki altı kareyi çalışma zamanında
 * üretmek, açılışta altı modu gezmek demekti — sahne gözle görülür şekilde
 * titriyordu. Sahne sabit olduğu için kareler önceden basılabilir.
 *
 * UYDURMA DEĞİL: her kare, o modun gerçek motor çıktısıdır; yalnız basıldığı
 * an farklıdır. Kullanıcı kendi görselini yükleyince bu kareler KULLANILMAZ
 * (bkz. modOnizleme.ts · gomuluKapakKullan).
 *
 * ÇALIŞTIRMA — önce `npm run dev`, sonra:
 *     node scripts/bake-mod-onizleme.mjs
 *
 * Geliştirme aracıdır; `npm run verify` bunu çalıştırmaz (tarayıcı ister).
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';

// Playwright projenin bağımlılığı DEĞİL (sadece bu araç kullanıyor).
// createRequire: global kurulumu da bulur, düz ESM import bulmaz.
const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  console.error('playwright bulunamadı. Kurulum: npm i -D playwright && npx playwright install chromium');
  process.exit(1);
}

const ADRES = process.env.SC_ADRES ?? 'http://localhost:5173/';
const MODLAR = ['Point Cloud', 'ASCII', 'Neon', 'Solid', 'Splat', 'Crystal'];
const DOSYA = ['points', 'ascii', 'neon', 'solid', 'splat', 'crystal'];
const EN = 192;
const BOY = 120;

const hedef = new URL('../public/mod-onizleme/', import.meta.url);
mkdirSync(hedef, { recursive: true });

const tarayici = await chromium.launch({
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const sayfa = await tarayici.newPage({ viewport: { width: 1440, height: 900 } });
await sayfa.goto(ADRES, { waitUntil: 'networkidle', timeout: 120000 });
await sayfa.waitForTimeout(12000);

/**
 * ARAYÜZÜ GİZLE / GÖSTER. Tuval tam ekran ve arayüz ONUN ÜSTÜNDE duruyor;
 * sayfadan kırpılan kare uyarı bandını ve şeridi de içine alıyordu (ilk
 * basımda altı kapağın altısında sarı WebGPU bandı vardı). Tuvalin
 * atalarının kardeşleri YALNIZ kare alınırken gizlenir — sürekli gizli
 * kalırsa mod düğmeleri tıklanamaz.
 */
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

for (let i = 0; i < MODLAR.length; i++) {
  await sayfa.getByRole('button', { name: MODLAR[i], exact: true }).click();
  // Malzeme yeniden kurulur; bir kare beklenmezse önceki mod yakalanır.
  await sayfa.waitForTimeout(1600);
  await arayuz(false);
  await sayfa.waitForTimeout(350);
  const tuval = sayfa.locator('canvas').first();
  const kutu = await tuval.boundingBox();
  // Sahnenin ortasından 192x120 oranında kırp — kapakta konu görünsün.
  /* Sahne kadrajın ortasında ve küçük duruyor; tam kareyi 64x40'a indirince
     konu birkaç piksele düşüyordu. Ortadan %58 genişlikte kırpılır — ölçüldü,
     açılış sahnesinin binaları ve küresi bu pencereye sığıyor. */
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
  // Kırpılan kare tuval ölçüsünde (≈1440x900); 192x120'ye İNDİRİLİR.
  // İndirmeden JPEG yazmak dosya başına ~70 KB veriyordu, altı kare ~420 KB.
  const resim = await sayfa.evaluate(async ([b64, en, boy]) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + b64;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = en; c.height = boy;
    c.getContext('2d').drawImage(img, 0, 0, en, boy);
    return c.toDataURL('image/jpeg', 0.78).split(',')[1];
  }, [buyuk.toString('base64'), EN, BOY]);
  await arayuz(true);
  const bayt = Buffer.from(resim, 'base64');
  writeFileSync(new URL(`${DOSYA[i]}.jpg`, hedef), bayt);
  console.log(`${DOSYA[i]}.jpg  ${EN}x${BOY}  ${(bayt.length / 1024).toFixed(1)} KB`);
}

await tarayici.close();
console.log('\nBasıldı. Kareler 192x120 ölçüsünde kırpılır, şeritte 64x40 çizilir.');
