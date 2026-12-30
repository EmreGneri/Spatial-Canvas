/**
 * MOD KLİPLERİNİ BASAR → landing/kare/*.mp4 + *.jpg (poster)
 *
 * NEDEN: landing kartları durağan jpg'di. Ürün gerçek zamanlı bir render
 * motoru; altı modu fotoğrafla göstermek onu olduğundan ölü gösteriyordu.
 *
 * UYDURMA DEĞİL: her klip, o modun gerçek motor çıktısıdır. Sahne duruyor,
 * hareket YALNIZ kameranın yavaş yörüngesinden geliyor — parçacıklara
 * sahte bir canlılık eklenmiyor.
 *
 * GİRDİ: landing/kare/form.jpg, yani landing'deki organik formun bir karesi.
 * Motora sıradan bir fotoğraf gibi yüklenir; derinliği ürün kendisi çıkarır.
 *
 * ÇALIŞTIRMA — önce `npm run dev`, sonra:
 *     node scripts/bake-mod-video.mjs
 * Süreyi yarılamak için iki parça halinde, aynı anda:
 *     SC_MODLAR=points,ascii,neon node scripts/bake-mod-video.mjs &
 *     SC_MODLAR=solid,splat,crystal node scripts/bake-mod-video.mjs & wait
 *
 * Geliştirme aracıdır; `npm run verify` bunu çalıştırmaz (tarayıcı + ffmpeg).
 */
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdirSync, existsSync } from 'node:fs';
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
const HEPSI  = { points: 'Point Cloud', ascii: 'ASCII', neon: 'Neon', solid: 'Solid', splat: 'Splat', crystal: 'Crystal' };
const DOSYA  = (process.env.SC_MODLAR ?? Object.keys(HEPSI).join(',')).split(',');
const MODLAR = DOSYA.map((d) => HEPSI[d]);
const KOK    = fileURLToPath(new URL('../', import.meta.url));
const GORSEL = process.env.SC_GORSEL ?? `${KOK}landing/kare/form.jpg`;
const CIKTI  = process.env.SC_CIKTI ?? `${KOK}landing/kare`;
/* 8:5 pencere; görselin kendi kenarını dışarıda bırakır. */
const KIRP   = process.env.SC_KIRP ?? '656:410:376:245';
const SANIYE = Number(process.env.SC_SANIYE ?? 5);   // mod başına yörünge
/* YÖRÜNGE GENLİĞİ. 110 px'te formun yan yüzü açılıyor ve görülmeyen tarafı
   yırtık çıkıyor; 70 px yüz yüze aralıkta kalıyor. */
const PIKSEL = { points: 70, ascii: 70, neon: 70, splat: 70, solid: 24, crystal: 24 };
/* solid ve crystal kapalı yüzey çizer: derinlik sıçramasında yüzey perde gibi
   uzar, o yüzden yörüngeleri dar. */
const CRF    = { points: 27, ascii: 31, neon: 31, solid: 25, splat: 25, crystal: 26 };
const EN = 1440, BOY = 900;

const kayitDizin = `${tmpdir()}/sc-mod-video-${Date.now()}-${process.pid}`;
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
/* Tek bağlam, mod başına ayrı sayfa: modeller önbellekten gelir, kayıt yine ayrı. */
const baglam = await tarayici.newContext({
  viewport: { width: EN, height: BOY },
  recordVideo: { dir: kayitDizin, size: { width: EN, height: BOY } },
});
/* Büyük maske modeli (172 MB) klip için gerekmez; inerken kare hızını düşürüyor. */
await baglam.route(/huggingface\.co|hf\.co/, (r) => r.abort());
mkdirSync(CIKTI, { recursive: true });
for (let i = 0; i < MODLAR.length; i++) {
  const sayfa = await baglam.newPage();
  await sayfa.goto(ADRES, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await sayfa.waitForSelector('canvas', { timeout: 20000 });
  await sayfa.waitForTimeout(3000);
  await sayfa.locator('input[type=file][accept*="image"]').first().setInputFiles(GORSEL);
  await sayfa.waitForTimeout(6000);          // derinlik çıkarımı + parçacıkların oturması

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
  await yorunge(SANIYE * 1000, PIKSEL[DOSYA[i]]);
  const sure = (Date.now() - bas) / 1000;
  // arayuz(true) YOK: son kare yörüngenin son karesi olsun, arayüz geri gelmesin.
  await sayfa.close();
  /* saveAs kaydın kapanmasını bekler. path() beklemiyor; yarım webm'de süre
     bilgisi olmadığı için -sseof yok sayılıp videonun BAŞI kesiliyordu. */
  const yol = `${kayitDizin}/${DOSYA[i]}.webm`;
  await sayfa.video().saveAs(yol);
  /* Son SANIYE kadarı alınır, ileri-geri birleştirilir: döngü zıplamaz. */
  const mp4 = `${CIKTI}/${DOSYA[i]}.mp4`;
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-sseof', `-${SANIYE}`, '-i', yol, '-filter_complex',
    `crop=${KIRP},scale=528:330:flags=lanczos,split[a][b];[b]reverse[c];[a][c]concat=n=2,format=yuv420p`,
    '-c:v', 'libx264', '-crf', String(CRF[DOSYA[i]]), '-preset', 'slow', '-movflags', '+faststart', '-an', mp4]);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', mp4, '-frames:v', '1', '-q:v', '3', `${CIKTI}/${DOSYA[i]}.jpg`]);
  console.log(`${DOSYA[i].padEnd(8)} ${sure.toFixed(1)} sn yörünge`);
}

/* Klipler yazıldı. Kapanış bazen asılı kalıyor; en çok 5 sn beklenir. */
await Promise.race([tarayici.close(), new Promise((r) => setTimeout(r, 5000))]);
process.exit(0);
