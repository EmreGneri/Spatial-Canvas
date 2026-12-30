/**
 * AÇILIŞ SAHNESİNİN MOD KLİPLERİNİ BASAR → landing/kare/*.mp4 + *.webm
 *
 * NEDEN: landing kartları durağan jpg'di. Ürün gerçek zamanlı bir render
 * motoru; altı modu fotoğrafla göstermek onu olduğundan ölü gösteriyordu.
 *
 * UYDURMA DEĞİL: her klip, o modun gerçek motor çıktısıdır. Sahne duruyor,
 * hareket YALNIZ kameranın yavaş yörüngesinden geliyor — parçacıklara
 * sahte bir canlılık eklenmiyor.
 *
 * bake-mod-onizleme.mjs ile aynı kırpma (%58 orta pencere) ve aynı arayüz
 * gizleme kuralını kullanır, böylece klipler kapaklarla aynı kadrajda olur.
 *
 * ÇALIŞTIRMA — önce `npm run dev`, sonra:
 *     node scripts/bake-mod-video.mjs
 *
 * Geliştirme aracıdır; `npm run verify` bunu çalıştırmaz (tarayıcı + ffmpeg).
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright-core')); }
catch { console.error('playwright-core bulunamadı.'); process.exit(1); }

const CHROME = process.env.SC_CHROME
  ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
if (!existsSync(CHROME)) {
  console.error('Chrome bulunamadı: ' + CHROME + '\nSC_CHROME ile yol verin.');
  process.exit(1);
}

const ADRES  = process.env.SC_ADRES ?? 'http://localhost:5173/';
const MODLAR = ['Point Cloud', 'ASCII', 'Neon', 'Solid', 'Splat', 'Crystal'];
const DOSYA  = ['points', 'ascii', 'neon', 'solid', 'splat', 'crystal'];
const SANIYE = Number(process.env.SC_SANIYE ?? 5);   // mod başına yörünge
/* YÖRÜNGE GENLİĞİ. 300 px denendi: döngünün ortasında sahne profile
   dönüyor ve kart ince bir dilime iniyor. 110 px, sahneyi yüz yüze
   kalacağı aralıkta tutuyor — ölçüldü, kart hep okunur kalıyor. */
const PIKSEL = Number(process.env.SC_PIKSEL ?? 110);
const EN = 1440, BOY = 900;

const kayitDizin = `${tmpdir()}/sc-mod-video-${Date.now()}`;
mkdirSync(kayitDizin, { recursive: true });

const tarayici = await chromium.launch({
  executablePath: CHROME,
  headless: process.env.SC_GORUNUR ? false : true,
  args: [
    '--no-sandbox',
    // rAF kısılmasın: gizli/arka plan sayfada 1 fps'e düşüyor, video donuk çıkıyor.
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--autoplay-policy=no-user-gesture-required',
  ],
});

/**
 * MOD BAŞINA AYRI KAYIT. Tek videoyu işaretlere göre kesmek denendi ve
 * tutmadı: Playwright'ın video saati sayfa saatiyle sabit bir farkla
 * ilerlemiyor, kesilen parçalar yanlış moda düşüyordu. Mod başına ayrı
 * kayıtta yörünge her zaman videonun SONUNDA olduğu için `-sseof` ile
 * sondan kırpmak yeter — hizalama hesabı kalmıyor.
 */
const ciktilar = [];
for (let i = 0; i < MODLAR.length; i++) {
  const baglam = await tarayici.newContext({
    viewport: { width: EN, height: BOY },
    recordVideo: { dir: kayitDizin, size: { width: EN, height: BOY } },
  });
  const sayfa = await baglam.newPage();
  await sayfa.goto(ADRES, { waitUntil: 'networkidle', timeout: 120000 });
  await sayfa.waitForTimeout(12000);

  if (i === 0) {
    const gl = await sayfa.evaluate(() => {
      const c = document.querySelector('canvas');
      const g = c && (c.getContext('webgl2') || c.getContext('webgl'));
      if (!g) return null;
      const d = g.getExtension('WEBGL_debug_renderer_info');
      return { en: c.width, boy: c.height, surucu: d ? g.getParameter(d.UNMASKED_RENDERER_WEBGL) : '?' };
    });
    if (!gl) { console.error('WebGL bağlamı yok, durdum.'); await tarayici.close(); process.exit(1); }
    console.log(`tuval ${gl.en}x${gl.boy} · sürücü: ${gl.surucu}\n`);
  }

  /** Tuvalin ata zincirindeki kardeşleri gizler — kare yalnız sahneyi alsın. */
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

  /** Yavaş yatay yörünge. Sahne duruyor; hareketin tamamı bu sürükleme. */
  async function yorunge(ms, piksel) {
    const kutu = await sayfa.locator('canvas').first().boundingBox();
    const y = kutu.y + kutu.height / 2;
    const x0 = kutu.x + kutu.width / 2 - piksel / 2;
    await sayfa.mouse.move(x0, y);
    await sayfa.mouse.down();
    const adim = Math.round(ms / 40);
    for (let j = 1; j <= adim; j++) {
      await sayfa.mouse.move(x0 + (piksel * j) / adim, y);
      await sayfa.waitForTimeout(40);
    }
    await sayfa.mouse.up();
  }

  await sayfa.getByRole('button', { name: MODLAR[i], exact: true }).click();
  await sayfa.waitForTimeout(1600);           // malzeme yeniden kurulur
  await arayuz(false);
  await sayfa.waitForTimeout(400);
  const bas = Date.now();
  await yorunge(SANIYE * 1000, PIKSEL);
  const sure = (Date.now() - bas) / 1000;
  // arayuz(true) YOK: son kare yörüngenin son karesi olsun, arayüz geri gelmesin.
  await sayfa.close();
  const yol = await sayfa.video().path();
  await baglam.close();
  ciktilar.push({ ad: DOSYA[i], yol, sure });
  console.log(`${DOSYA[i].padEnd(8)} ${sure.toFixed(1)} sn · ${yol.split('/').pop()}`);
}

await tarayici.close();
writeFileSync(`${kayitDizin}/ciktilar.json`, JSON.stringify(ciktilar, null, 2));
console.log(`\nham kayıtlar: ${kayitDizin}`);
console.log(`liste: ${kayitDizin}/ciktilar.json`);
