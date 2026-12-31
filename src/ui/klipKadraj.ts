/**
 * KADRAJ TAKİBİ. Klip karesi resimden darsa (9:16'da yatay video) yanlar kesilir; nereden kesileceğini kişi
 * belirler. Yol çekimden önce, videonun küçük kopyasından çıkarılır: ileriyi de bildiği için kişinin gerisinde
 * kalmaz, geri sarılan yarıda da aynı yoldan döner. Konumlar resim genişliğinin 0..1 payıdır.
 */

export interface KisiYeri {
  /** Bulunan yüzler; `alan` resmin payı. */
  yuz: { x: number; alan: number }[];
  /** Yüz yoksa kişi maskesinin yeri. */
  govde: number | null;
}

/** Saniyede bu kadar ölçüm yeter: yol zaten yumuşatılıyor, yüz bulmak kare başına en pahalı adım. */
export const OLCUM_HZ = 10;
/** Yumuşatma (sn): baş sallanınca kadraj titremez, kişi yürüyünce gider. */
const YUMUSAK_SN = 0.3;
/** Benzerlik bunun altındaysa çekim değişmiştir. Bir sahne videosunda ölçüldü: kesmeler 0,04-0,17, ışık patlaması en az 0,36. */
const KESME = 0.25;

/** Ağırlığın yatay ortancası. Ortalama değil: kenardaki ikinci kişi ortalamayı araya çeker. */
export function yatayOrtanca(agirlik: Float32Array, w: number, h: number): { x: number; alan: number } | null {
  const sutun = new Float64Array(w);
  let toplam = 0;
  for (let i = 0; i < w * h; i++) { sutun[i % w] += agirlik[i]; toplam += agirlik[i]; }
  if (toplam < 0.002 * w * h) return null;
  let x = 0, sol = 0;
  while (x < w - 1 && sol + sutun[x] < toplam / 2) sol += sutun[x++];
  return { x: (x + (toplam / 2 - sol) / (sutun[x] || 1)) / w, alan: toplam / (w * h) };
}

/** Küçük RGBA resmin aydınlıktan ve kontrasttan arınmış hâli: iki tanesinin çarpım toplamı benzerliktir (1 = aynı). */
export function parmakIzi(rgba: ArrayLike<number>): Float32Array {
  const n = rgba.length / 4, iz = new Float32Array(n);
  let orta = 0, kare = 0;
  for (let i = 0; i < n; i++) orta += (iz[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]) / n;
  for (let i = 0; i < n; i++) kare += (iz[i] -= orta) ** 2;
  const boy = Math.sqrt(kare);
  return boy > n ** 0.5 ? iz.map((v) => v / boy) : iz.fill(0); // düz renk kare: benzerliği ölçülemez
}

/** Çekim bu iki resim arasında mı değişti. Düz renk (kararma) kesme sayılmaz: iki yanındaki yol yumuşak bağlanır. */
export function kesmeMi(a: Float32Array, b: Float32Array): boolean {
  let benzer = 0, dolu = 0;
  for (let i = 0; i < a.length; i++) { benzer += a[i] * b[i]; dolu += a[i] * a[i] * b[i] * b[i]; }
  return dolu > 0 && benzer < KESME;
}

/** Bir çekimin ölçümleri: yüz ölçülen karelerin yarısında varsa yüz, yoksa gövde. Kareler arasında karışmazlar. */
function cekimOlcumleri(yerler: readonly (KisiYeri | null)[], bas: number, son: number, fps: number): { i: number; x: number }[] {
  const olculen: { i: number; yer: KisiYeri }[] = [];
  for (let i = bas; i < son; i++) if (yerler[i]) olculen.push({ i, yer: yerler[i]! });
  // En büyük yüzden başlanıp iki yana gidilir; yanından geçen başka yüze atlanmaz.
  let ilk = -1, enBuyuk = 0, ilkX = 0;
  olculen.forEach(({ yer }, k) => { for (const y of yer.yuz) if (y.alan > enBuyuk) { enBuyuk = y.alan; ilk = k; ilkX = y.x; } });
  const yuzler: { i: number; x: number }[] = [];
  if (ilk >= 0) for (const yon of [1, -1]) {
    let x = ilkX, i = olculen[ilk].i;
    for (let k = yon > 0 ? ilk : ilk - 1; k >= 0 && k < olculen.length; k += yon) {
      const o = olculen[k], erim = 0.15 + 0.5 * Math.abs(o.i - i) / fps;
      const yakin = o.yer.yuz.filter((y) => Math.abs(y.x - x) <= erim).sort((a, b) => Math.abs(a.x - x) - Math.abs(b.x - x))[0];
      if (yakin) { ({ x } = yakin); ({ i } = o); yuzler.push({ i, x }); }
    }
  }
  if (yuzler.length && yuzler.length * 2 >= olculen.length) return yuzler.sort((a, b) => a.i - b.i);
  const govde = olculen.flatMap(({ i, yer }) => yer.govde === null ? [] : [{ i, x: yer.govde }]);
  return govde.length ? govde : yuzler.sort((a, b) => a.i - b.i);
}

/** Her karede kadrajın ortası. `yerler[i]` ölçülmemiş karede null; `kesmeler` yeni çekimin ilk kareleridir. */
export function kadrajYolu(yerler: readonly (KisiYeri | null)[], kesmeler: readonly number[], fps: number): number[] {
  const n = yerler.length, yol = new Array<number>(n).fill(0.5), sinirlar = [0, ...kesmeler, n];
  const s = YUMUSAK_SN * fps, r = Math.ceil(3 * s);
  for (let c = 0; c + 1 < sinirlar.length; c++) {
    const bas = sinirlar[c], son = sinirlar[c + 1], olcum = cekimOlcumleri(yerler, bas, son, fps);
    if (!olcum.length) continue;
    const ham: number[] = [];
    for (let i = bas, k = 0; i < son; i++) {
      while (k + 1 < olcum.length && olcum[k + 1].i <= i) k++;
      const a = olcum[k], b = olcum[k + 1];
      ham.push(!b || i <= a.i ? a.x : a.x + (b.x - a.x) * (i - a.i) / (b.i - a.i));
    }
    for (let i = 0; i < ham.length; i++) {
      let top = 0, agirlik = 0;
      for (let j = Math.max(0, i - r); j <= Math.min(ham.length - 1, i + r); j++) {
        const g = Math.exp(-((j - i) ** 2) / (2 * s * s));
        top += g * ham[j]; agirlik += g;
      }
      yol[bas + i] = top / agirlik;
    }
  }
  return yol;
}
