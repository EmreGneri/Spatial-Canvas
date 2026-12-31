/** Sayaç: istemcinin gönderdiği her ad sunucuda geçerli mi, yabancı istek ve parolasız okuma kapalı mı. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import sunucu from '../api/sayac.js';
import { sayacAc, sayacCikti, sayacGiris } from '../src/sayac.ts';

const depo = new Map();
const govdeler = [];
let bekleyen = [];
const istek = (yol, o = {}) => new Request(`https://ornek.test${yol}`, o);
const post = (ad, site = 'same-origin') =>
  sunucu.fetch(istek('/api/sayac', { method: 'POST', body: ad, headers: site ? { 'sec-fetch-site': site } : {} }));
const oku = (sifre, ay = '') => sunucu.fetch(istek(`/api/sayac${ay}`, {
  headers: sifre ? { authorization: `Basic ${Buffer.from(`x:${sifre}`).toString('base64')}` } : {} }));

globalThis.fetch = async (url, o) => {
  if (url === '/api/sayac') {
    govdeler.push(o.body);
    const cevap = post(o.body);
    bekleyen.push(cevap);
    return cevap;
  }
  assert.equal(url, 'https://depo.test');
  assert.equal(o.headers.Authorization, 'Bearer anahtar');
  const [komut, k, alan, n] = JSON.parse(o.body);
  const h = depo.get(k) ?? depo.set(k, new Map()).get(k);
  if (komut === 'HINCRBY') h.set(alan, (h.get(alan) ?? 0) + n);
  else assert.equal(komut, 'HGETALL');
  return Response.json({ result: komut === 'HGETALL' ? [...h].flatMap(([a, b]) => [a, String(b)]) : h.get(alan) });
};
globalThis.location = { search: '' };
const yerel = new Map();
globalThis.localStorage = { getItem: (k) => yerel.get(k) ?? null, setItem: (k, v) => yerel.set(k, v) };

// Açılmadan (geliştirme, embed) ve ?sayma=0 iken hiçbir şey gitmez.
sayacGiris('foto'); sayacCikti('a.png');
location.search = '?sayma=0'; sayacAc(); sayacGiris('foto');
location.search = ''; sayacAc(); sayacGiris('foto');
assert.deepEqual(govdeler, [], 'kapalıyken istek gitmemeli');

// Depo bağlı değilken kabul edilir ama yazılmaz.
assert.equal((await post('uygulama')).status, 204);
assert.equal(depo.size, 0);

process.env.KV_REST_API_URL = 'https://depo.test';
process.env.KV_REST_API_TOKEN = 'anahtar';
location.search = '?sayma=1'; sayacAc();
for (const g of ['ornek', 'foto', 'video', 'kamera', 'sahne', 'egitim']) {
  sayacGiris(g);
  for (const u of ['png', 'webm', 'mp4', 'ply']) sayacCikti(`Özel Ad ${g}.${u}`);
}
sayacCikti('ayar.json');
for (const c of await Promise.all(bekleyen)) assert.equal(c.status, 204, 'istemcinin her adı sunucuda geçerli olmalı');
assert.equal(govdeler.length, 1 + 6 + 24 + 1, 'açılış, 6 giriş, 24 çıktı, bir kez çıktılı ziyaret');
assert.ok(!govdeler.some((g) => /Özel|json/.test(g)), 'dosya adı gönderilmemeli');

// Yalnız kendi sitemiz, yalnız bilinen adlar.
assert.equal((await post('uygulama', 'cross-site')).status, 403);
assert.equal((await post('uygulama', null)).status, 403);
for (const kotu of ['', 'x', 'uygulama\n', 'giris foto png', '<script>', 'cikti foto exe']) assert.equal((await post(kotu)).status, 400, kotu);

// Okuma: parola yoksa kapalı, yanlışsa kapalı, doğruysa tablo.
assert.equal((await oku('')).status, 503, 'SAYAC_SIFRE yokken açık kalmamalı');
process.env.SAYAC_SIFRE = 'uzun parola ğ';
assert.equal((await oku('')).status, 401);
assert.equal((await oku('yanlış')).status, 401);
await post('giris foto');
const html = await (await oku('uzun parola ğ')).text();
assert.match(html, /<th>Giriş: fotoğraf<td><b>2<\/b><td>2/);
assert.match(html, /<th>Çıktı: video MP4<td><b>1<\/b>/);
assert.match(await (await oku('uzun parola ğ', '?ay=2020-01')).text(), /Bu ay kayıt yok[\s\S]*\?ay=2019-12/);
assert.doesNotMatch(await (await oku('uzun parola ğ', '?ay=%22%3E%3Cb%3E')).text(), /"><b>/, 'ay değeri sayfaya ham yazılmaz');

// Bağlantılar: indirmeler tek kapıdan, sayaç yalnız yayında açılır.
const kaynak = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
assert.match(kaynak('src/engine/export.ts'), /sayacCikti\(filename\)/);
assert.doesNotMatch(kaynak('src/ui/Egitim3D.tsx'), /\.download\s*=/, '3D indirmeler de downloadBlob ile');
assert.match(kaynak('src/main.tsx'), /import\.meta\.env\.PROD\) sayacAc\(\)/);
assert.match(kaynak('landing/index.html'), /'\/api\/sayac'[^\n]*body: 'tanitim'/);
console.log('verify-sayac: OK');
