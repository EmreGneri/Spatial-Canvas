// KATEGORİ ÖLÇÜMÜ — etiketli fotoğraf setinde `classifyCategory` karışıklık matrisi.
//   node scripts/olc-kategori.mjs [--set assets/kategori/set] [--chrome] [--yalniz-analiz]
// Set düzeni: <set>/<etiket>/<dosya>; etiket ∈ portre, vucut, mimari, sahne, nesne.
// Tarayıcı (bench/kategori.html) sinyalleri toplar → olcum-out/kategori/sinyaller.json;
// sınıflandırma burada yapılır, --yalniz-analiz kayıtlı sinyallerle tarayıcısız yeniden koşar.
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyCategory } from '../src/ui/category.ts';

const KOK = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = process.argv.slice(2);
const deger = (ad, vars) => { const i = arg.indexOf(ad); return i >= 0 ? arg[i + 1] : vars; };
const SET = resolve(KOK, deger('--set', 'assets/kategori/set'));
const CIKTI = join(KOK, 'olcum-out', 'kategori');
const SINYAL = join(CIKTI, 'sinyaller.json');
export const BEKLENEN = { portre: 'portre/selfie', vucut: 'vücut', mimari: 'mimari', sahne: 'doğa/sahne', nesne: 'bilinmiyor' };
const KISI = new Set(['portre/selfie', 'vücut']);

async function topla() {
  const { tarayiciOturumu } = await import('./tarayici-oturumu.mjs');
  const ogeler = [];
  for (const etiket of Object.keys(BEKLENEN)) {
    let dosyalar = [];
    try { dosyalar = (await readdir(join(SET, etiket))).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort(); } catch { /* boş etiket */ }
    for (const f of dosyalar) {
      const p = join(SET, etiket, f).split(sep).join('/');
      ogeler.push({ etiket, dosya: `${etiket}/${f}`, url: encodeURI(`/@fs${p.startsWith('/') ? '' : '/'}${p}`) });
    }
  }
  if (!ogeler.length) throw new Error(`set boş: ${SET}`);
  const oturum = await tarayiciOturumu({ chrome: arg.includes('--chrome'), fsAllow: [SET] });
  try {
    // Vercel ile aynı yol: yerel yardımcı kapalı (tarayıcı BiRefNet → IS-Net).
    await oturum.page.goto(oturum.url('/bench/kategori.html?inference=browser'), { waitUntil: 'load' });
    await oturum.page.waitForFunction(() => typeof window.__kategoriBaslat === 'function', undefined, { timeout: 60_000 });
    await oturum.page.evaluate((u) => { window.__kategoriBaslat(u); }, ogeler.map((o) => o.url));
    await oturum.page.waitForFunction(() => window.__kategori || window.__kategoriHata, undefined, { timeout: 60 * 60_000, polling: 2000 });
    const hata = await oturum.page.evaluate(() => window.__kategoriHata ?? null);
    if (hata) throw new Error(hata);
    const sonuc = await oturum.page.evaluate(() => window.__kategori);
    const kayit = ogeler.map((o, i) => ({ etiket: o.etiket, dosya: o.dosya, model: sonuc[i].model, yuzKaynagi: sonuc[i].yuzKaynagi, sinyal: sonuc[i].sinyal }));
    await mkdir(CIKTI, { recursive: true });
    await writeFile(SINYAL, JSON.stringify(kayit, null, 1));
    return kayit;
  } finally {
    await oturum.kapat();
  }
}

export function analiz(kayit) {
  const siniflar = [...Object.values(BEKLENEN)];
  const matris = Object.fromEntries(Object.keys(BEKLENEN).map((e) => [e, Object.fromEntries(siniflar.map((s) => [s, 0]))]));
  const yanlis = [];
  let dogru = 0, kisiHatasi = 0;
  for (const k of kayit) {
    const r = classifyCategory(k.sinyal);
    matris[k.etiket][r.kategori]++;
    if (r.kategori === BEKLENEN[k.etiket]) dogru++;
    else yanlis.push({ dosya: k.dosya, sonuc: r.kategori, yuz: k.sinyal.faceHeight?.toFixed(3) ?? '-', ozne: k.sinyal.subjectHeight?.toFixed(3) ?? '-' });
    if (KISI.has(r.kategori) !== KISI.has(BEKLENEN[k.etiket])) kisiHatasi++;
  }
  return { toplam: kayit.length, dogru, kisiHatasi, matris, yanlis, siniflar };
}

function rapor(a) {
  const satir = (c) => `| ${c.join(' | ')} |`;
  return [
    `# Kategori ölçümü`, '',
    `${a.toplam} fotoğraf · doğru ${a.dogru} (%${((100 * a.dogru) / a.toplam).toFixed(1)}) · kişi/kişi-değil hatası ${a.kisiHatasi}`, '',
    satir(['etiket \\ sonuç', ...a.siniflar]), satir(['---', ...a.siniflar.map(() => '---')]),
    ...Object.entries(a.matris).map(([e, m]) => satir([e, ...a.siniflar.map((s) => m[s])])), '',
    '## Yanlışlar', '', satir(['dosya', 'sonuç', 'yüz/kare', 'özne/kare']), satir(['---', '---', '---', '---']),
    ...a.yanlis.map((y) => satir([y.dosya, y.sonuc, y.yuz, y.ozne])), '',
  ].join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const kayit = arg.includes('--yalniz-analiz') ? JSON.parse(await readFile(SINYAL, 'utf8')) : await topla();
  const md = rapor(analiz(kayit));
  await mkdir(CIKTI, { recursive: true });
  await writeFile(join(CIKTI, 'rapor.md'), md);
  console.log(md);
}
