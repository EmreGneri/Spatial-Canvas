/**
 * Anonim kullanım sayacı (Vercel işlevi). Depoda yalnız "ay → gün + ad → sayı" durur:
 * IP, çerez, kimlik, tarayıcı bilgisi ya da dosya adı yazılmaz.
 *
 * POST /api/sayac  gövde = ad     bir sayıyı bir artırır (yalnız kendi sitemizden)
 * GET  /api/sayac?ay=2026-12      tabloyu gösterir (tarayıcı parola sorar, SAYAC_SIFRE)
 *
 * Depo: Upstash Redis. KV_REST_API_URL ve KV_REST_API_TOKEN'ı Vercel bağlantısı kendisi yazar.
 * Depo bağlı değilken POST sessizce hiçbir şey yapmaz.
 * ponytail: kaynak denetimi yalnız Sec-Fetch-Site; betikle şişirilebilir. Olursa Vercel güvenlik duvarına hız sınırı.
 */
import { createHash, timingSafeEqual } from 'node:crypto';

const GIRIS = 'ornek|foto|video|kamera|sahne|egitim';
const AD = new RegExp(`^(tanitim|uygulama|ciktili-ziyaret|giris (${GIRIS})|cikti (${GIRIS}) (png|webm|mp4|ply))$`);
const YAZI = {
  tanitim: 'Tanıtım sayfası açıldı', uygulama: 'Uygulama açıldı', 'ciktili-ziyaret': 'Çıktı alınan ziyaret',
  giris: 'Giriş:', cikti: 'Çıktı:', ornek: 'örnek sahne', foto: 'fotoğraf', video: 'video', kamera: 'kamera',
  sahne: '3D sahne dosyası', egitim: '3D eğitim',
};

const bugun = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10); // Türkiye günü
const ozet = (s) => createHash('sha256').update(s).digest();
const yazi = (metin, status, headers = {}) =>
  new Response(metin, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers } });

async function redis(...komut) {
  const r = await fetch(process.env.KV_REST_API_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.KV_REST_API_TOKEN}` },
    body: JSON.stringify(komut),
  });
  if (!r.ok) throw new Error(`depo ${r.status}`);
  return (await r.json()).result;
}

function sifreDogru(request, sifre) {
  const [tur, kod = ''] = (request.headers.get('authorization') ?? '').split(' ');
  if (tur !== 'Basic') return false;
  const giren = Buffer.from(kod, 'base64').toString('utf8');
  return timingSafeEqual(ozet(giren.slice(giren.indexOf(':') + 1)), ozet(sifre));
}

function tablo(ay, duz) {
  const sayilar = new Map(); // ad → { toplam, gün → sayı }
  const gunler = new Set();
  for (let i = 0; i + 1 < duz.length; i += 2) {
    const gun = duz[i].slice(0, 10), ad = duz[i].slice(11), n = Number(duz[i + 1]);
    if (!AD.test(ad) || !/^\d{4}-\d\d-\d\d$/.test(gun) || !Number.isFinite(n)) continue;
    const satir = sayilar.get(ad) ?? { toplam: 0 };
    satir[gun] = n; satir.toplam += n;
    sayilar.set(ad, satir); gunler.add(gun);
  }
  const sutun = [...gunler].sort().reverse();
  const satirlar = [...sayilar].sort((a, b) => b[1].toplam - a[1].toplam).map(([ad, s]) =>
    `<tr><th>${ad.split(' ').map((p) => YAZI[p] ?? p.toUpperCase()).join(' ')}<td><b>${s.toplam}</b>${sutun.map((g) => `<td>${s[g] ?? ''}`).join('')}`);
  const [yil, a] = ay.split('-').map(Number);
  const onceki = new Date(Date.UTC(yil, a - 2, 1)).toISOString().slice(0, 7);
  return `<!doctype html><html lang="tr"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Sayaç ${ay}</title><style>:root{color-scheme:light dark}body{font:15px system-ui;margin:24px;overflow-x:auto}
td,th{padding:6px 12px;text-align:right;border-bottom:1px solid #8884}th:first-child{text-align:left}</style>
<h1>Sayaç ${ay}</h1>${satirlar.length
    ? `<table><tr><th>Ne<th>Ay${sutun.map((g) => `<th>${Number(g.slice(8))}`).join('')}${satirlar.join('')}</table>`
    : '<p>Bu ay kayıt yok.</p>'}<p><a href="?ay=${onceki}">Önceki ay</a></p></html>`;
}

export default {
  async fetch(request) {
    const depoVar = !!process.env.KV_REST_API_URL && !!process.env.KV_REST_API_TOKEN;
    if (request.method === 'POST') {
      if (request.headers.get('sec-fetch-site') !== 'same-origin') return yazi('yalnız kendi sitemizden', 403);
      const ad = await request.text();
      if (!AD.test(ad)) return yazi('bilinmeyen ad', 400);
      if (depoVar) await redis('HINCRBY', `sayac:${bugun().slice(0, 7)}`, `${bugun()} ${ad}`, 1);
      return new Response(null, { status: 204 });
    }
    if (request.method !== 'GET') return yazi('yalnız GET ve POST', 405);
    const sifre = process.env.SAYAC_SIFRE;
    if (!sifre) return yazi('SAYAC_SIFRE ayarlanmamış', 503);
    if (!sifreDogru(request, sifre)) return yazi('parola gerekli', 401, { 'www-authenticate': 'Basic realm="Sayac", charset="UTF-8"' });
    if (!depoVar) return yazi('Depo bağlı değil: Vercel > Storage > Upstash for Redis', 503);
    const istenen = new URL(request.url).searchParams.get('ay') ?? '';
    const ay = /^\d{4}-(0[1-9]|1[0-2])$/.test(istenen) ? istenen : bugun().slice(0, 7);
    return yazi(tablo(ay, (await redis('HGETALL', `sayac:${ay}`)) ?? []), 200, { 'content-type': 'text/html; charset=utf-8' });
  },
};
