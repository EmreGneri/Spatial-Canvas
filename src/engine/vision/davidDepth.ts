import { currentPhotoMeasurement, type PhotoMeasurement } from '../photoMeasurement.ts';
// DAViD (Microsoft, ICCV 2025, MIT) insan derinliği + yumuşak ön plan maskesi.
//  - inferDavid: derinlik + maske, tarayıcıda; yalnız `?derinlik=david` (depth.ts).
//  - inferDavidMaske: yalnız maske; önce yerel yardımcı ('david-mask'), tarayıcı yalnız
//    çağıran `tarayici: true` verirse (`?maske=david`). Derinlik modeli hiç yüklenmez.
// Hata → null + uyarı; çağıran eski derinlik/maske ile devam eder. Ürün bayrağı burada YOK.
import * as ort from 'onnxruntime-web/webgpu';
import { ilerlemeliGetir } from '../../indirmeIlerleme.ts';
import { localInference, localModelAvailable } from '../sidecarClient.ts';
import { loadDavidMaskBytes, DAVID_MASK_INTEGRITY } from './davidMaskAsset.ts';

/**
 * depth.ts yardımcıları ÇAĞIRANDAN gelir, burada `import` edilmez: depth.ts → (dinamik) bu
 * modül → (statik) depth.ts döngüsü, iz sürücü işçisinin IIFE build'ini bozuyor
 * (detect.ts depth.ts'i işçiye taşıyor; Rolldown "IIFE code-splitting" hatası, ölçüldü).
 */
export interface DavidAraclari {
  gpuSirasinaGir: <T>(is: () => Promise<T>) => Promise<T>;
  onceRetry: <T>(f: () => Promise<T>) => () => Promise<T>;
  webgpuKullanilabilir: () => Promise<boolean>;
}

/** Resmî giriş: 512×512, BGR, [0,1], NCHW (model_cards/depth_model.md). */
export const DAVID_BOYUT = 512;
const KOK = '/models/microsoft-david/';
/**
 * DENEME (2026-10-24, görsel karşılaştırma): `&david=int8` → onnxruntime quantize_dynamic
 * (MatMul/Gemm ağırlıkları uint8) ile küçültülmüş kopyalar, 449 → 180 MB. Dosyalar yerelde
 * üretildi, fetch-assets'te yok; kalite kullanıcının gözüyle karşılaştırılacak.
 */
const INT8 = typeof location !== 'undefined' && new URLSearchParams(location.search).get('david') === 'int8';
const ek = INT8 ? '-int8' : '';
export const DAVID_DOSYALARI = {
  derinlik: `depth-model-vitb16_384${ek}.onnx`,
  maske: `foreground-segmentation-model-vitb16_384${ek}.onnx`,
} as const;

/** The pinned int8 mask ships through the deployment CDN; HF remains a fallback.
 * `&david=fp32` retains the local unquantized comparison path. */
const FP32_MASKE = typeof location !== 'undefined' && new URLSearchParams(location.search).get('david') === 'fp32';

const VITE_DEV = (import.meta as { env?: { DEV?: boolean } }).env?.DEV === true;
ort.env.wasm.wasmPaths = VITE_DEV ? '/node_modules/onnxruntime-web/dist/' : '/ort/';
ort.env.wasm.numThreads = 1;

export interface DavidHam {
  /** [S×S] ham derinlik (uzak = büyük, birimsiz). */
  derinlik: Float32Array;
  /** [S×S] yumuşak ön plan, 0..1'e kırpılmış. */
  maske: Float32Array;
  boyut: number;
  sureMs: { yukleme: number; cikarim: number };
}

/** RGBA (tuval) → BGR [0,1] NCHW. */
export function bgrTensoru(rgba: Uint8ClampedArray, S: number): Float32Array {
  const n = S * S, out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    out[i] = rgba[4 * i + 2] / 255;
    out[n + i] = rgba[4 * i + 1] / 255;
    out[2 * n + i] = rgba[4 * i] / 255;
  }
  return out;
}

let oturumlar: Record<keyof typeof DAVID_DOSYALARI, () => Promise<ort.InferenceSession>> | null = null;
let kapali = false;
let maskeKapali = false;
let yardimciKapali = false;

/** Maske baytları: önceden getirme ile oturum kurulumu AYNI indirmeyi paylaşır; oturum kurulunca bırakılır. */
let maskeBaytlari: Promise<ArrayBuffer> | null = null;
let maskeOturumuVar = false;
let maskeOturumuKuruluyor = false;
export interface DavidMaskPrefetchLease { released?: boolean; release?: () => void }
const prefetchLeases = new Set<DavidMaskPrefetchLease>();
function maskeBaytlariniGetir(getir?: typeof fetch) {
  const al = (url: string, ad: string) => ilerlemeliGetir(url, ad, getir, undefined, FP32_MASKE ? undefined : DAVID_MASK_INTEGRITY);
  if (maskeBaytlari) return maskeBaytlari;
  const pending = (FP32_MASKE ? al(KOK + DAVID_DOSYALARI.maske, 'DAViD maske') : loadDavidMaskBytes(al))
    .catch((err) => { if (maskeBaytlari === pending) maskeBaytlari = null; throw err; });
  return maskeBaytlari = pending;
}

/** Oturumlar tembel ve ayrı: maske yolu derinlik modelini (449 MB) hiç indirmez. */
function oturumlariHazirla({ gpuSirasinaGir, onceRetry }: DavidAraclari) {
  const kur = (bayt: ArrayBuffer) => gpuSirasinaGir(() => ort.InferenceSession.create(bayt, { executionProviders: ['webgpu'] }));
  return oturumlar ??= {
    derinlik: onceRetry(async () => kur(await ilerlemeliGetir(KOK + DAVID_DOSYALARI.derinlik, 'DAViD derinlik'))),
    maske: onceRetry(async () => {
      maskeOturumuKuruluyor = true;
      const bekleyen = maskeBaytlariniGetir();
      try {
        const s = await kur(await bekleyen);
        maskeOturumuVar = true;
        return s;
      } finally {
        maskeOturumuKuruluyor = false;
        if (maskeBaytlari === bekleyen) maskeBaytlari = null;
      } // 180 MB tutulmasın
    }),
  };
}

/** Save-Data ya da yavaş bağlantı: 180 MB önceden indirilmez (son yol gerekirse yine indirir). */
function agKisitli() {
  const c = (globalThis.navigator as { connection?: { saveData?: boolean; effectiveType?: string } } | undefined)?.connection;
  return c?.saveData === true || ['slow-2g', '2g', '3g'].includes(c?.effectiveType ?? '');
}

/**
 * Yalnız maske BAYTLARI (fetch + Cache Storage), düşük öncelikle: oturum/çıkarım yok, GPU sırası değişmez.
 * inferDavidMaske'nin tarayıcı yoluna gideceği bekleniyorsa indirir (plan, yardımcı, WebGPU, önceki hata, ağ);
 * hata çağırana döner, son yol baytları kendisi yeniden ister.
 */
export async function preloadDavidMaskBytes({ tarayici }: { tarayici: boolean }, araclar: Pick<DavidAraclari, 'webgpuKullanilabilir'>, lease?: DavidMaskPrefetchLease): Promise<void> {
  if (!tarayici || maskeKapali || maskeOturumuVar || maskeOturumuKuruluyor || agKisitli() || lease?.released) return;
  let pending: Promise<ArrayBuffer> | null = null;
  let settled = false;
  if (lease) {
    prefetchLeases.add(lease);
    lease.release = () => {
      lease.released = true;
      lease.release = undefined;
      prefetchLeases.delete(lease);
      if (!pending) return;
      const bytes = pending;
      // Finish an in-flight download for another source; discard only this completed promise's cache.
      const discard = () => {
        if (!prefetchLeases.size && !maskeOturumuKuruluyor && maskeBaytlari === bytes) maskeBaytlari = null;
      };
      if (settled) discard();
      else void bytes.then(discard, discard);
    };
  }
  try {
    if (!yardimciKapali && await localModelAvailable('david-mask')) return;
    if (!await araclar.webgpuKullanilabilir() || lease?.released) return;
    pending = maskeBaytlariniGetir((url, init) => fetch(url, { ...init, priority: 'low' }));
    void pending.then(() => { settled = true; }, () => { settled = true; });
    await pending;
  } finally { if (!pending || lease?.released) lease?.release?.(); }
}

function maskeyiKirp(maske: Float32Array) {
  for (let i = 0; i < maske.length; i++) maske[i] = Math.min(1, Math.max(0, maske[i]));
  return maske;
}

function ilkDuzlem(t: ort.Tensor, S: number): Float32Array | null {
  const d = t.data;
  if (!(d instanceof Float32Array) || d.length < S * S || t.dims.at(-1) !== S || t.dims.at(-2) !== S) return null;
  const p = d.slice(0, S * S);
  return p.every(Number.isFinite) ? p : null;
}

/** Tek modeli GPU kuyruğunda koşturur; ilk düzlem (S×S) ya da geçersizse null. */
function modeliKos(s: ort.InferenceSession, x: Float32Array, S: number, gpuSirasinaGir: DavidAraclari['gpuSirasinaGir'], trace: PhotoMeasurement | null, stage: string) {
  return gpuSirasinaGir(async () => {
    const girdi = new ort.Tensor('float32', x, [1, 3, S, S]);
    let o: Record<string, ort.Tensor> = {};
    try {
      const run = () => s.run({ [s.inputNames[0]]: girdi });
      o = await (trace ? trace.measure(stage, run) : run());
      return ilkDuzlem(o[s.outputNames[0]], S);
    } finally {
      girdi.dispose();
      for (const t of Object.values(o)) t.dispose?.();
    }
  });
}

export interface DavidMaskeHam {
  /** [S×S] yumuşak ön plan, 0..1'e kırpılmış. */
  maske: Float32Array;
  boyut: number;
  sureMs: number;
  arkaUc: 'sidecar' | 'webgpu';
}

/** Girdi: S×S letterbox RGBA. Yardımcı 'david-mask' listeliyorsa orada; yoksa yalnız `tarayici` ile WebGPU. */
export async function inferDavidMaske(
  rgba: Uint8ClampedArray, araclar: DavidAraclari, { tarayici }: { tarayici: boolean },
  trace: PhotoMeasurement | null = currentPhotoMeasurement(),
): Promise<DavidMaskeHam | null> {
  const S = DAVID_BOYUT, n = S * S, t0 = performance.now();
  if (!yardimciKapali && await localModelAvailable('david-mask')) {
    try {
      const run = () => localInference!.infer('david-mask', { data: bgrTensoru(rgba, S), dims: [1, 3, S, S] },
        async () => { throw new Error('DAViD maskesi yardımcıda başarısız'); });
      const raw = await (trace ? trace.measure('david.mask.sidecar.infer', run) : run());
      return { maske: maskeyiKirp(raw.data.slice(0, n)), boyut: S, sureMs: performance.now() - t0, arkaUc: 'sidecar' };
    } catch (err) {
      yardimciKapali = true; // isteğe bağlı ek: her fotoğrafta yeniden denenmez, DA3 yardımcısı açık kalır
      console.warn('DAViD maskesi yardımcıda başarısız; sayfa yenilenene kadar denenmeyecek.', err);
    }
  }
  if (!tarayici || maskeKapali) return null;
  if (!await araclar.webgpuKullanilabilir()) {
    maskeKapali = true;
    console.warn('DAViD maskesi: WebGPU yok; eski özne maskesiyle devam.');
    return null;
  }
  if (!maskeOturumuVar) {
    // A broken download says nothing about the model: the next photo tries again.
    try { await maskeBaytlariniGetir(); }
    catch (err) {
      console.warn('DAViD maskesi inmedi; bu fotoğraf eski özne maskesiyle.', err);
      return null;
    }
  }
  try {
    const maske = await modeliKos(await oturumlariHazirla(araclar).maske(), bgrTensoru(rgba, S), S, araclar.gpuSirasinaGir, trace, 'david.mask.run');
    if (!maske) throw new Error('DAViD maske çıktısı geçersiz (şekil/NaN)');
    return { maske: maskeyiKirp(maske), boyut: S, sureMs: performance.now() - t0, arkaUc: 'webgpu' };
  } catch (err) {
    maskeKapali = true;
    console.warn('DAViD maskesi başarısız; sayfa yenilenene kadar eski özne maskesiyle devam.', err);
    return null;
  }
}

/** Girdi: S×S letterbox RGBA. İki model sırayla (aynı GPU kuyruğu). */
export async function inferDavid(rgba: Uint8ClampedArray, araclar: DavidAraclari, trace: PhotoMeasurement | null = currentPhotoMeasurement()): Promise<DavidHam | null> {
  const S = DAVID_BOYUT;
  if (kapali) return null;
  const { gpuSirasinaGir, webgpuKullanilabilir } = araclar;
  oturumlariHazirla(araclar);
  if (!await webgpuKullanilabilir()) {
    kapali = true;
    console.warn('DAViD: WebGPU yok; sahne derinliğiyle devam.');
    return null;
  }
  try {
    const t0 = performance.now();
    const [sd, sm] = [await oturumlar!.derinlik(), await oturumlar!.maske()];
    const t1 = performance.now();
    const x = bgrTensoru(rgba, S);
    const derinlik = await modeliKos(sd, x, S, gpuSirasinaGir, trace, 'david.depth.run');
    const maske = await modeliKos(sm, x, S, gpuSirasinaGir, trace, 'david.mask.run');
    if (!derinlik || !maske) throw new Error('DAViD çıktısı geçersiz (şekil/NaN)');
    return { derinlik, maske: maskeyiKirp(maske), boyut: S, sureMs: { yukleme: t1 - t0, cikarim: performance.now() - t1 } };
  } catch (err) {
    kapali = true;
    console.warn('DAViD başarısız; sayfa yenilenene kadar sahne derinliğiyle devam.', err);
    return null;
  }
}
