/**
 * Saved Gaussian scenes: standard 3DGS `.ply` (INRIA layout, also what `.ply indir` writes) and 32-byte `.splat`.
 * Pure parsing, no GPU. `sahneAc` (egitim3dgs.ts) puts the result on screen.
 *
 * Our own exports carry the capture in one PLY comment line (cameras, up axis, pivot, first view), so a reopened
 * scene keeps its path, its bounds and its start view. Other files have none of that and get guessed cameras.
 */
import type { GsKamera } from './egitim3dgs.ts';

type Vec3 = [number, number, number];

export interface CekimBilgisi {
  /** First view, at the size it was exported with. */
  kamera: GsKamera;
  yukari: Vec3;
  pivot: Vec3;
  /** Capture cameras in order: centre xyz, view direction xyz. */
  yol: number[][];
}

export interface SahneDosyasi {
  /** Trainer rows (stride 16); colour is SH-DC. */
  data: Float32Array;
  n: number;
  /** View-dependent colour, channel-major, `shK` × 3 per splat. */
  sh: Float32Array | null;
  shK: ShK;
  /** Splats in the file that can be seen at all. */
  toplam: number;
  /** `shK` of the file itself; larger than `shK` when the adapter could not hold it. */
  dosyaShK: ShK;
  cekim: CekimBilgisi | null;
}

type ShK = 0 | 3 | 8 | 15;

export const SAHNE_DOSYASI = /\.(ply|splat)$/i;
/** More splats than this are thinned out: the tile renderer sorts and draws every one of them each frame. */
export const SPLAT_TAVANI = 2_000_000;

const SH_C0 = 0.28209479177387814;
const STRIDE = 16;
/** Bytes per splat of the widest buffer besides colour (projection row + its tail). */
const SATIR_BAYT = STRIDE * 4 + 4;
/** Logit of alpha 1/255: nothing below it is ever visible. */
const OLU = Math.log(1 / 254);
const YORUM = 'comment spatial-canvas ';
const PLY_BAS = 'ply\nformat binary_little_endian 1.0\n';

// ── capture data inside our own PLY ───────────────────────────────────────

/** Splat converters look for the end of the header in the first 10 KB, so a long path is thinned. */
const EN_COK_POZ = 64;

/** Adds the capture to an exported PLY as a header comment, which other programs skip. */
export function cekimiEkle(ply: Blob, c: CekimBilgisi): Blob {
  const kisa = (v: number) => Number(v.toPrecision(6));
  const m = Math.min(EN_COK_POZ, c.yol.length);
  const yol = Array.from({ length: m }, (_, i) =>
    c.yol[m > 1 ? Math.round(i * (c.yol.length - 1) / (m - 1)) : 0].map((v) => Number(v.toPrecision(4))));
  const k = c.kamera;
  const json = JSON.stringify({
    v: 1, yukari: c.yukari.map(kisa), pivot: c.pivot.map(kisa), yol,
    kamera: { R: k.R.map(kisa), t: k.t.map(kisa), f: kisa(k.f), ...(k.fy != null ? { fy: kisa(k.fy) } : {}),
      cx: kisa(k.cx), cy: kisa(k.cy), w: k.w, h: k.h },
  });
  return new Blob([PLY_BAS, `${YORUM}${json}\n`, ply.slice(PLY_BAS.length)], { type: ply.type });
}

/** Null for anything that is not complete and finite: the scene then opens like a foreign file. */
export function cekimiOku(baslik: string): CekimBilgisi | null {
  const satir = baslik.split('\n').find((s) => s.startsWith(YORUM));
  if (!satir) return null;
  try {
    const c = JSON.parse(satir.slice(YORUM.length)) as CekimBilgisi;
    const dizi = (v: unknown, n: number) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);
    const k = c.kamera;
    const tamam = dizi(c.yukari, 3) && dizi(c.pivot, 3) && dizi(k.R, 9) && dizi(k.t, 3)
      && [k.f, k.w, k.h].every((v) => Number.isFinite(v) && v > 0) && [k.cx, k.cy].every(Number.isFinite)
      && k.w / k.h > 0.375 && k.w / k.h < 5 // taller than that would not fit the renderer at 960 px width
      && (k.fy == null || (Number.isFinite(k.fy) && k.fy > 0))
      && Array.isArray(c.yol) && c.yol.length > 0 && c.yol.every((p) => dizi(p, 6));
    return tamam ? { kamera: k, yukari: c.yukari, pivot: c.pivot, yol: c.yol } : null;
  } catch { return null; }
}

// ── reading ───────────────────────────────────────────────────────────────

interface Yerlesim {
  /** Byte offset of the first splat, bytes per splat, splats in the file. */
  bas: number; adim: number; sayi: number;
  shK: ShK;
  /** Writes one splat into `out` at row `w`; false = unusable or invisible, the row is reused. */
  oku(dv: DataView, o: number, out: Float32Array, w: number): boolean;
  shOku?(dv: DataView, o: number, out: Float32Array, w: number, k: number): void;
  cekim: CekimBilgisi | null;
}

const PLY_TIPLERI: Record<string, number> = {
  char: 1, uchar: 1, int8: 1, uint8: 1, short: 2, ushort: 2, int16: 2, uint16: 2,
  int: 4, uint: 4, int32: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8,
};

/** Finite position and shape, clamped so one broken row cannot cover the screen; false drops the splat. */
function satirTamam(out: Float32Array, b: number): boolean {
  for (let j = 0; j < 13; j++) {
    // A flat splat may store its size as log 0; everything else must be a real number.
    if (Number.isNaN(out[b + j]) || ((j < 3 || j > 5) && !Number.isFinite(out[b + j]))) return false;
  }
  if (!(out[b + 13] > OLU)) return false;
  out[b + 13] = Math.min(out[b + 13], 12); // some writers store 1.0 as +Infinity
  for (let j = 3; j < 6; j++) out[b + j] = Math.max(-20, Math.min(20, out[b + j]));
  if (!(Math.hypot(out[b + 6], out[b + 7], out[b + 8], out[b + 9]) > 1e-6)) out[b + 6] = 1;
  return true;
}

export function plyYerlesimi(baslik: string, bas: number): Yerlesim {
  const satirlar = baslik.split('\n').map((s) => s.trim());
  if (!satirlar.includes('format binary_little_endian 1.0')) {
    throw new Error('Yalnız ikili (binary little-endian) .ply okunuyor; dosyayı SuperSplat gibi bir araçta yeniden kaydet.');
  }
  const elemanlar = satirlar.filter((s) => s.startsWith('element '));
  if (elemanlar.some((s) => s.startsWith('element chunk'))) {
    throw new Error('Bu sıkıştırılmış bir .ply. SuperSplat’ta açıp sıkıştırmasız .ply olarak kaydet.');
  }
  if (!elemanlar[0]?.startsWith('element vertex ')) throw new Error('.ply dosyasında Gaussian listesi bulunamadı.');
  const sayi = Number(elemanlar[0].split(' ')[2]);
  const yer = new Map<string, number>();
  let adim = 0;
  for (const s of satirlar.slice(satirlar.indexOf(elemanlar[0]) + 1)) {
    if (s.startsWith('element ')) break;
    if (!s.startsWith('property ')) continue;
    const [, tip, ad] = s.split(' ');
    const boy = PLY_TIPLERI[tip];
    if (!boy) throw new Error(`.ply özelliği okunamadı: ${s}`);
    if (tip === 'float' || tip === 'float32') yer.set(ad, adim);
    adim += boy;
  }
  const gerekli = ['x', 'y', 'z', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3',
    'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity'];
  if (!Number.isSafeInteger(sayi) || sayi <= 0 || gerekli.some((ad) => !yer.has(ad))) {
    throw new Error('Bu .ply bir 3D Gaussian sahnesi değil (nokta bulutu ya da mesh olabilir).');
  }
  const alan = gerekli.map((ad) => yer.get(ad)!);
  let dosyaK = 0;
  while (yer.has(`f_rest_${dosyaK}`)) dosyaK++;
  dosyaK = Math.floor(dosyaK / 3);
  const shK = ([15, 8, 3] as const).find((k) => dosyaK >= k) ?? 0;
  const rest = Array.from({ length: 3 * dosyaK }, (_, j) => yer.get(`f_rest_${j}`)!);
  return {
    bas, adim, sayi, shK, cekim: cekimiOku(baslik),
    oku(dv, o, out, w) {
      const b = w * STRIDE;
      for (let j = 0; j < 14; j++) out[b + j] = dv.getFloat32(o + alan[j], true);
      return satirTamam(out, b);
    },
    shOku(dv, o, out, w, k) {
      for (let c = 0; c < 3; c++) for (let j = 0; j < k; j++) {
        const v = dv.getFloat32(o + rest[c * dosyaK + j], true);
        out[w * 3 * k + c * k + j] = Number.isFinite(v) ? v : 0;
      }
    },
  };
}

/** antimatter15 `.splat`: position and size as floats, colour, opacity and rotation (w first) as bytes. */
export function splatYerlesimi(boyut: number): Yerlesim {
  if (boyut === 0 || boyut % 32 !== 0) throw new Error('.splat dosyası bozuk ya da eksik.');
  return {
    bas: 0, adim: 32, sayi: boyut / 32, shK: 0, cekim: null,
    oku(dv, o, out, w) {
      const b = w * STRIDE;
      for (let j = 0; j < 3; j++) {
        out[b + j] = dv.getFloat32(o + j * 4, true);
        out[b + 3 + j] = Math.log(Math.max(dv.getFloat32(o + 12 + j * 4, true), 1e-9));
        out[b + 10 + j] = (dv.getUint8(o + 24 + j) / 255 - 0.5) / SH_C0;
      }
      for (let j = 0; j < 4; j++) out[b + 6 + j] = (dv.getUint8(o + 28 + j) - 128) / 128;
      const a = Math.min(1 - 1e-6, dv.getUint8(o + 27) / 255);
      out[b + 13] = a > 0 ? Math.log(a / (1 - a)) : -Infinity;
      return satirTamam(out, b);
    },
  };
}

/** What the adapter can hold: whole splats first, then as much view-dependent colour as still fits. */
export function sigdir(sayi: number, dosyaK: ShK, baglamaSiniri: number): { n: number; shK: ShK } {
  const n = Math.min(sayi, SPLAT_TAVANI, Math.floor(baglamaSiniri / SATIR_BAYT) - 1);
  const shK = ([15, 8, 3] as const).find((k) => k <= dosyaK && n * k * 12 <= baglamaSiniri) ?? 0;
  return { n, shK };
}

/** Log of opacity × visible area: what the picture loses when the splat goes. */
function onem(d: Float32Array, b: number): number {
  const enKucuk = Math.min(d[b + 3], d[b + 4], d[b + 5]);
  return d[b + 3] + d[b + 4] + d[b + 5] - enKucuk - Math.log1p(Math.exp(-d[b + 13]));
}

const PARCA = 1 << 16;

/** Reads in slices, so a file of several hundred MB never sits in memory twice. */
export async function sahneOku(
  dosya: Blob & { name?: string }, baglamaSiniri: number,
  ilerleme?: (oran: number) => void, signal?: AbortSignal,
): Promise<SahneDosyasi> {
  const y = await yerlesimBul(dosya);
  if (y.bas + y.adim * y.sayi > dosya.size) throw new Error('Dosya eksik: başlıktaki kadar Gaussian yok.');
  const gez = async (satir: (dv: DataView, o: number) => void, pay: number, basla: number) => {
    for (let i = 0; i < y.sayi; i += PARCA) {
      signal?.throwIfAborted();
      const adet = Math.min(PARCA, y.sayi - i);
      const a = y.bas + i * y.adim;
      const dv = new DataView(await dosya.slice(a, a + adet * y.adim).arrayBuffer());
      for (let j = 0; j < adet; j++) satir(dv, j * y.adim);
      ilerleme?.(basla + pay * (i + adet) / y.sayi);
    }
  };

  const { n: tavan, shK } = sigdir(y.sayi, y.shK, baglamaSiniri);
  let toplam = 0, esik = -Infinity;
  if (y.sayi > tavan) {
    // First pass: rank everything, find the cut that keeps the `tavan` most visible splats.
    const tek = new Float32Array(STRIDE), puan = new Float32Array(y.sayi);
    await gez((dv, o) => { if (y.oku(dv, o, tek, 0)) puan[toplam++] = onem(tek, 0); }, 0.5, 0);
    if (toplam > tavan) esik = puan.subarray(0, toplam).sort()[toplam - tavan];
  }
  // One spare row: a rejected splat is written there and overwritten by the next one.
  const data = new Float32Array((tavan + 1) * STRIDE);
  const sh = shK ? new Float32Array(tavan * shK * 3) : null;
  let n = 0;
  await gez((dv, o) => {
    if (n >= tavan || !y.oku(dv, o, data, n) || Math.fround(onem(data, n * STRIDE)) < esik) return; // esik was rounded by its Float32Array
    if (sh) y.shOku!(dv, o, sh, n, shK);
    n++;
  }, y.sayi > tavan ? 0.5 : 1, y.sayi > tavan ? 0.5 : 0);
  if (n === 0) throw new Error('Dosyada görünür Gaussian yok.');
  return {
    data: data.subarray(0, n * STRIDE), n, sh: sh ? sh.subarray(0, n * shK * 3) : null, shK,
    toplam: Math.max(toplam, n), dosyaShK: y.shK, cekim: y.cekim,
  };
}

async function yerlesimBul(dosya: Blob & { name?: string }): Promise<Yerlesim> {
  const metin = new TextDecoder('latin1').decode(await dosya.slice(0, 1 << 17).arrayBuffer());
  if (/^ply\r?\n/.test(metin)) {
    const son = /end_header\r?\n/.exec(metin);
    if (!son) throw new Error('.ply başlığı okunamadı.');
    return plyYerlesimi(metin.slice(0, son.index).replace(/\r/g, ''), son.index + son[0].length);
  }
  if (/\.splat$/i.test(dosya.name ?? '')) return splatYerlesimi(dosya.size);
  throw new Error('Dosya .ply ya da .splat sahnesi değil.');
}

// ── cameras for files that carry none ─────────────────────────────────────

/** Up axes to try, the usual one first: files written from photographs have y pointing down. */
export const YUKARI_EKSENLERI: readonly Vec3[] = [[0, -1, 0], [0, 0, 1], [0, 1, 0], [0, 0, -1], [1, 0, 0], [-1, 0, 0]];

/** Half of the guessed arc. */
const YAY = Math.PI / 3;
const YAY_KAMERA = 9;

/** Middle of the scene and the distance the first view stands at. Medians, because a few splats lie far outside. */
export function sahneOlcusu(data: Float32Array, n: number): { pivot: Vec3; uzaklik: number } {
  const adim = Math.max(1, Math.floor(n / 20000));
  const orta = (f: (b: number) => number) => {
    const v: number[] = [];
    for (let i = 0; i < n; i += adim) v.push(f(i * STRIDE));
    return v.sort((a, b) => a - b)[v.length >> 1];
  };
  const pivot: Vec3 = [orta((b) => data[b]), orta((b) => data[b + 1]), orta((b) => data[b + 2])];
  const r = orta((b) => Math.hypot(data[b] - pivot[0], data[b + 1] - pivot[1], data[b + 2] - pivot[2]));
  // The renderer drops anything closer than 0.05; a smaller distance would show an empty picture.
  return { pivot, uzaklik: Math.max(1.6 * r, 0.1) };
}

/** Guessed capture: cameras on a level arc around the middle, as `CekimBilgisi.yol` rows; the middle one is the start. */
export function tahminiYol(pivot: Vec3, uzaklik: number, yukari: Vec3): number[][] {
  // Any level direction will do as the front; photographed scenes usually look along +z.
  const on: Vec3 = Math.abs(yukari[2]) > 0.5 ? [0, 1, 0] : [0, 0, 1];
  const sag: Vec3 = [
    on[1] * yukari[2] - on[2] * yukari[1], on[2] * yukari[0] - on[0] * yukari[2], on[0] * yukari[1] - on[1] * yukari[0],
  ];
  return Array.from({ length: YAY_KAMERA }, (_, i) => {
    const a = YAY * (2 * i / (YAY_KAMERA - 1) - 1);
    const bak = [0, 1, 2].map((j) => on[j] * Math.cos(a) + sag[j] * Math.sin(a));
    return [...bak.map((v, j) => pivot[j] - v * uzaklik), ...bak];
  });
}
