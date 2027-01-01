import { promptGpuResults } from './engine/promptGpuResults.ts';
import { drawReduced } from './engine/drawReduced.ts';
import { currentPhotoMeasurement, type PhotoMeasurement } from './engine/photoMeasurement.ts';
import type { pipeline, RawImage } from '@huggingface/transformers';
import type { DavidMaskPrefetchLease } from './engine/vision/davidDepth.ts';
// Saf CPU yeniden örnekleme (silhouette.ts hiçbir şey import etmez — model
// yığınına bağımlılık YOK, eval harness bağımsızlığı korunur).
import { resampleBilinear } from './engine/reconstruction/silhouette.ts';
import { delikleriDoldur, type DelikOlcum } from './engine/reconstruction/maskeDelik.ts';
import { da3Plausible, da3Preprocess, da3ToDisparity, da3DisparityShift, SHIFT_K } from './engine/vision/da3Mono.ts';
import { kenarHizala, mergeTileDetail, settleContour, tileGrid, type TileResult } from './engine/reconstruction/derinlikDetay.ts';
import { localInference, localInferenceAvailable, localModelAvailable, type RawTensor } from './engine/sidecarClient.ts';
import type { MetricPhotoGeometry } from './engine/reconstruction/metricPhotoGeometry.ts';
import { relativePhotoGeometry, type PhotoCameraInput } from './engine/reconstruction/photoPerspective.ts';
import { davidCiktisiniCoz, davidFuzyon } from './engine/vision/davidFuzyon.ts';
import { davidKesisiminiDogrula } from './ui/maskeKarari.ts';

/**
 * GÜN D/1 (M6 düzeltmesi) — transformers TEMBEL yüklenir.
 *
 * Eskiden bu modül `@huggingface/transformers`'ı statik import ediyor ve
 * `env` yapılandırmasını import anında çalıştırıyordu. Sonuç: luminance
 * çekirdeğini kullanan her tüketici (eval harness, verify-eval) hiç
 * kullanmadığı bir ML kütüphanesini yüklüyordu — "eval harness ASLA
 * KESİLMEZ" kuralı için gereksiz kırılganlık (kütüphanenin Node tarafındaki
 * herhangi bir sorunu eval'ı öldürürdü). Model gerçekten istendiğinde
 * (`loadDepthModel` / `estimateDepth`) yüklenir; `env` ayarları model
 * yüklenmeden ÖNCE, aynı yerde uygulanır — sıra korunur.
 *
 * Tip import'u (`import type`) derlemede silinir, çalışma zamanında modül
 * çekmez.
 */
export type Transformers = typeof import('@huggingface/transformers');
let transformersPromise: Promise<Transformers> | null = null;

/**
 * E1.4 — reddi cache'lemeyen tek-seferlik yükleyici.
 *
 * Sorun: yükleyici promise'i reddedildiğinde ESKİ kod onu modül seviyesinde
 * KALICI cache'liyordu — tek seferlik ağ/modül hatası oturumu sonsuza dek
 * bozuyordu (her sonraki çağrı aynı reddedilmiş promise'i alıyordu). Ayrıca
 * eşzamanlı iki çağrı iki pipeline() edinimi yarıştırıyordu (webgpu cihaz
 * kilidi çift edinilir).
 *
 * Sözleşme: (a) ilk çağrı reddederse cache DÜŞER — sonraki çağrı yeniden
 * dener; (b) başarı sonrası cache kalıcıdır; (c) eşzamanlı çağrılar TEK
 * yüklemeye birleşir. try/finally'nin "hata sonrası serbest bırakma"
 * güvencesinin aynısını daha az kodla verir (catch'te cache düşürme).
 */
export function onceRetry<T>(loader: () => Promise<T>): () => Promise<T> {
  let cached: Promise<T> | null = null;
  return () => {
    if (!cached) {
      cached = loader().catch((err) => {
        cached = null;
        throw err;
      });
    }
    return cached;
  };
}

// Every WebGPU network of the app comes through this module, on the page and in the workers.
promptGpuResults();

export const loadTransformers = onceRetry<Transformers>(() =>
  import('@huggingface/transformers').then((tf) => {
    const { env } = tf;
    // Model weights and the ORT runtime both live locally — no CDN, no network.
    env.allowRemoteModels = false;
    env.allowLocalModels = true; // off by default in the browser build
    env.localModelPath = '/models/';
    // Dev: Vite refuses module imports from /public (500 on `?import`), so point
    // at the onnxruntime-web dist inside node_modules (served through the
    // transform pipeline). Prod: static /ort/ files from public/ go into dist.
    // `import.meta.env` Vite'a özgüdür; Node bu modülü import edebilir —
    // DEV olmayan yol orada da güvenlidir (yalnızca tarayıcıda işlenir).
    const VITE_DEV = (import.meta as { env?: { DEV?: boolean } }).env?.DEV === true;
    env.backends.onnx.wasm!.wasmPaths = VITE_DEV
      ? '/node_modules/onnxruntime-web/dist/'
      : '/ort/';
    env.backends.onnx.wasm!.numThreads = 1; // single-thread => no COOP/COEP headers
    return tf;
  }),
);

/**
 * GPU MODEL SIRASI — aynı anda TEK model çalıştırması.
 *
 * ÖLÇÜLDÜ (2026-08-22, gerçek klip, Intel UHD iGPU): canlı derinlik döngüsü
 * koşarken RMBG maskesi başlatılınca derinlik çıkarımı üst üste patladı:
 *
 *   failed to call OrtRun(). ERROR_CODE: 1 ... buffer_manager.cc:553
 *   Failed to download data from buffer: Buffer was unmapped before mapping
 *   was resolved.
 *
 * İki ayrı ORT WebGPU oturumu aynı cihazda eşzamanlı koşunca birinin çıktı
 * tamponu diğerinin arasına giren komutlarıyla geçersizleşiyor. Üç ardışık
 * hatadan sonra canlı kol teslim olup parlaklık vekiline dönüyordu — yani
 * maskeyi açmak derinliği KAPATIYORDU.
 *
 * Çözüm en ucuzu: tek kuyruk. Her model çağrısı sıraya girer; iş bitene kadar
 * sıradaki bekler. Paralellik ZATEN kazanç getirmiyordu (tek GPU), kaybettiren
 * sadece çakışmaydı.
 *
 * KURULUM DA SIRAYA GİRER (2026-08-23 — ilk sürüm yalnız ÇIKARIMI sarıyordu ve
 * hata sürdü). Ölçüldü: derinlik döngüsü koşarken RMBG oturumu kurmak
 * `TypeError: Cannot read properties of undefined (reading 'getBindGroupLayout')`
 * veriyor; aynı iki oturum SIRAYLA kurulduğunda (maske → derinlik → maske) üçü
 * de sorunsuz koşuyor. Yani kırılgan olan eşzamanlı çıkarım değil, çıkarım
 * uçuştayken yapılan `from_pretrained`. Bu yüzden hem kurulum hem çalıştırma
 * aynı kuyruktan geçer.
 *
 * Kuyruk YENİDEN GİRİŞLİ DEĞİL: sıradaki bir işin içinden `gpuSirasinaGir`
 * çağırmak kilitlenir. Çağrı yerleri bilerek ARDIŞIK tutulmuştur (önce yükle,
 * sonra çalıştır — iç içe değil).
 *
 * Hata da sırayı bırakır (`then(..., ...)` iki kolu da zincirler) — bir çağrı
 * patlayınca kuyruk kilitlenmez.
 */
let gpuKuyrugu: Promise<unknown> = Promise.resolve();

/**
 * Takılan bir iş (sürücü kilitlenmesi) sırayı ve origin genelindeki Web Lock'u
 * çağıranı bekletmesin: süre dolunca çağrı REDDEDİLİR, kaynak bırakılmaz.
 * İş gerçekte durmaz (iptal edilemez); sıra ve Web Lock gerçek bitişi bekler. Sınır, ilk
 * model indirme + kurulumu da kapsayacak kadar geniştir.
 */
export const GPU_ZAMAN_ASIMI_MS = 180_000;

/**
 * Zaman aşımına uğrayıp HÂLÂ bitmemiş işler. Bu iş sırayı ve Web Lock'u tutmaya devam ettiği için arkasına
 * gelen iş kendi zamanlayıcısını ancak sırası gelince kurardı ve süresiz beklerdi. Takılmış bir iş varken:
 *  - sıraya YENİ giren iş hemen açıklayıcı bir hatayla reddedilir,
 *  - o ana kadar sırada BEKLEYEN işler de reddedilir ve sıraları gelince çalıştırılmaz.
 * Kilit gerçek iş bitmeden bırakılmaz; iş sonunda biterse takılma durumu kalkar.
 */
const takilanIsler = new Set<symbol>();
const bekleyenIsler = new Set<{ reddet: (reason: unknown) => void; iptal: boolean }>();

function takiliHatasi(zamanAsimiMs: number) {
  return new Error(`GPU sırası takılı: önceki bir GPU işi ${Math.round(zamanAsimiMs / 1000)} sn içinde bitmedi (sürücü takılmış olabilir); bu iş başlatılmadı. Sayfayı yenileyip tekrar deneyin`);
}

export function gpuSirasinaGir<T>(is: () => Promise<T>, zamanAsimiMs = GPU_ZAMAN_ASIMI_MS): Promise<T> {
  let coz!: (value: T) => void;
  let reddet!: (reason: unknown) => void;
  const sonuc = new Promise<T>((resolve, reject) => { coz = resolve; reddet = reject; });
  if (takilanIsler.size > 0) {
    reddet(takiliHatasi(zamanAsimiMs));
    return sonuc;
  }
  const bekleyen = { reddet: reddet as (reason: unknown) => void, iptal: false };
  bekleyenIsler.add(bekleyen);
  const kilitKontrol = new AbortController();
  // Queue/lock contention is not a stuck driver: expire only this waiter, never the running job.
  const beklemeZamanlayici = setTimeout(() => {
    bekleyen.iptal = true;
    bekleyenIsler.delete(bekleyen);
    const error = new Error(`GPU sırası bekleme süresi doldu (${Math.round(zamanAsimiMs / 1000)} sn); başka bir sekme veya model GPU kullanıyor olabilir. Bu iş başlatılmadı, tekrar deneyin`);
    reddet(error);
    kilitKontrol.abort(error);
  }, zamanAsimiMs);
  const gercekIs = async () => {
    clearTimeout(beklemeZamanlayici);
    bekleyenIsler.delete(bekleyen);
    if (bekleyen.iptal) return; // çağıran zaten hata aldı: bayat iş başlatılmaz
    const kimlik = Symbol('gpu-is');
    const zamanlayici = setTimeout(() => {
      takilanIsler.add(kimlik);
      for (const b of bekleyenIsler) { b.iptal = true; b.reddet(takiliHatasi(zamanAsimiMs)); }
      bekleyenIsler.clear();
      reddet(new Error(`GPU işi ${Math.round(zamanAsimiMs / 1000)} sn içinde bitmedi (sürücü takılmış olabilir); sıra gerçek işin bitmesini bekliyor`));
    }, zamanAsimiMs);
    try { coz(await is()); }
    catch (error) { reddet(error); }
    finally { clearTimeout(zamanlayici); takilanIsler.delete(kimlik); }
  };
  const siraliIs = () => {
    if (bekleyen.iptal) { clearTimeout(beklemeZamanlayici); return; }
    // Web Locks share one queue across the page and the tracker worker.
    // Serializing only each realm's promise chain would let two ORT WebGPU
    // sessions initialize or infer on the same device at the same time.
    if (typeof navigator !== 'undefined' && navigator.locks?.request) {
      return navigator.locks.request('spatial-canvas-gpu-model', { signal: kilitKontrol.signal }, gercekIs);
    }
    return gercekIs();
  };
  const tamamlanma = gpuKuyrugu.then(siraliIs, siraliIs).finally(() => clearTimeout(beklemeZamanlayici));
  gpuKuyrugu = tamamlanma.then(
    () => undefined,
    (error) => { reddet(error); },
  );
  return sonuc;
}

/**
 * FOTOĞRAF YOLU DERİNLİK MODELİ.
 *
 * ── LİSANS KISITI (ticari ürün kararı, 2026-09-24) ────────────────────────
 * `-base` sürümü **CC-BY-NC-4.0** yani TİCARİ KULLANIMA KAPALI; abonelikli
 * bir üründe kullanılamaz (ağırlıkları kendi sunucumuzdan servis etmek
 * dağıtım sayılır). `-small` **Apache-2.0** ve ticari kullanıma açıktır.
 *
 * Bu seçim kalite değil HUKUK gerekçesiyle yapıldı — kalite farkı ölçülüp
 * CHANGELOG'a yazılır. Lisanslı bir `-base` anlaşması yapılırsa geri dönmek
 * tek satırdır.
 */
const MODEL = 'onnx-community/depth-anything-v2-small';

// Depth Anything V2 training resolution. The image processor resizes every
// input to this square, so we letterbox to the same size: the model then sees
// its native square without any aspect distortion.
const MODEL_INPUT_SIZE = 518;

/** Parça çıkarımı yalnız kaynak bunun üstündeyse anlamlı: parça girdisi 518'den küçükse ek bilgi yok. */
export const TILE_MIN_LONG_SIDE = 800;

/** Deneysel MoGe-2 fotoğraf geometrisi YALNIZ `?derinlik=moge` ile açılır; başka her değer varsayılan yol. */
export const mogeIstendi = (search: string) => new URLSearchParams(search).get('derinlik') === 'moge';

/** Deneysel DAViD insan derinliği füzyonu YALNIZ `?derinlik=david` ile; sahne modeli varsayılan zincirde kalır. */
export const davidIstendi = (search: string) => new URLSearchParams(search).get('derinlik') === 'david';

/**
 * DAViD ön plan maskesi seçimi (kullanıcı kararı 2026-10-24: DAViD MASKESİ daha iyi, varsayılan
 * DERİNLİK daha iyi — yüz sınırları, yüksek açı selfie'de gövde ayrımı):
 *  - bayraksız 'otomatik': yerel yardımcı 'david-mask' listeliyorsa orada (localhost, DirectML);
 *    yoksa (Vercel) tarayıcıda, Hugging Face'teki 180 MB int8 kopyayla (kullanıcı kararı
 *    2026-10-24: "vercelde olsun"). WebGPU yoksa ya da hata → eski maske.
 *  - `?maske=david`: tarayıcıda da (A/B; `&david=int8` küçük kopya). `?maske=isnet` kapatır.
 * Derinlik her durumda eskisi; maske yalnız çıktıdaki subjectMask'i (Engine/ayırma) değiştirir.
 */
export function insanMaskesiSecimi(search: string): DepthEstimateOptions['insanMaskesi'] {
  const m = new URLSearchParams(search).get('maske');
  return m === 'david' ? 'david' : m === 'isnet' || m === 'varsayilan' ? undefined : 'otomatik';
}

/** DAViD koşacak mı, koşarsa tarayıcıya düşebilir mi? null → hiçbir şey değişmez. */
export function davidPlani(secim: 'david' | 'otomatik' | undefined, ozneVar: boolean, yardimciVar: boolean) {
  // Özne maskesi şart: DAViD maskesi tek başına sandalye/duvar desenine sızdı (d93ef…, çekirdek %83).
  if (!ozneVar) return null;
  if (secim === 'david') return { tarayici: true };
  if (secim === 'otomatik') return { tarayici: !yardimciVar };
  return null;
}

/** DAViD ∩ özne: piksel başına min — özne dışı (sandalye/duvar) ve DAViD'in dışladığı yer düşer, kenar yumuşak. */
export function davidMaskeKesisimi(ozne: Float32Array, david: Float32Array): Float32Array {
  return Float32Array.from(ozne, (v, i) => Math.min(v, david[i]));
}

/** Fotoğraf yolu için önerilen kalite seçenekleri (App/embed). */
const insanSecimi = insanMaskesiSecimi(typeof location !== 'undefined' ? location.search : '');
export const FOTO_KALITE: Pick<DepthEstimateOptions, 'tileDetay' | 'kenarHizalama' | 'sobelRelief' | 'detailStrength' | 'model' | 'insanDerinligi' | 'insanMaskesi'> = {
  // The model's own surface is the best one we have. Against the surface normals of a much larger model
  // (23 licensed photos, inside the subject) each of these three moved it away: 26.5 degrees of mean error
  // with all, 21.9 with none. They also drew a second contour line beside every edge. CHANGELOG 2026-12-31.
  tileDetay: false,
  kenarHizalama: 0,
  sobelRelief: 0,
  // Parlaklık yüksek frekansı geometri değildir (saç teli, makyaj, parlama): derinliğe eklenince
  // yüz yüzeyi dağılıyor, ham model çıktısı (önizleme) daha temiz görünüyordu. Ölçüldü
  // 2026-11-11, AESPA-KARINA-5: yüz pürüzü 36,2 → 6,7 (önizleme 4,4). Canlı/video yolu aynen.
  detailStrength: 0,
  // DA3 yardımcı ya da VITE_DA3_MONO_URL varsa devreye girer; yoksa/başarısızsa V2-small.
  model: typeof location !== 'undefined' && mogeIstendi(location.search) ? 'moge-2' : 'da3-mono',
  ...(insanSecimi ? { insanMaskesi: insanSecimi } : {}),
  // Derinlik füzyonu yalnız açık istekle (anahtar bayraksız hiç eklenmez).
  ...(typeof location !== 'undefined' && davidIstendi(location.search) ? { insanDerinligi: 'david' as const } : {}),
};

export type DepthResult = {
  /** İstenen değil, gerçekten çıktı üreten fotoğraf modeli. */
  sourceModel?: 'da3-mono' | 'v2-small' | 'moge-2';
  /** MoGe camera geometry bypasses artistic normalization in the renderer. */
  metricGeometry?: MetricPhotoGeometry;
  moge?: { backend: 'webgpu' | 'sidecar'; focal: number; shift: number; projectionRmse: number; metricScale: number };
  /** Normalized 0..1, 0 = far, 1 = near. Row 0 is the TOP of the image. */
  data: Float32Array;
  width: number;
  height: number;
  /** Present only when a refined foreground mask enabled the head detail pass. */
  /** Yalnız DAViD füzyonu GERÇEKTEN uygulandıysa (tanı/ölçüm). */
  david?: { olcek: number; kayma: number; korelasyon: number; cekirdekOrani: number; yuklemeMs: number; cikarimMs: number };
  /** Yalnız DAViD maskesi GERÇEKTEN uygulandıysa (subjectMask = DAViD ∩ özne). */
  davidMaske?: { arkaUc: 'sidecar' | 'webgpu'; sureMs: number; reddedildi?: string };
  /** Delikleri kapatılmış özne maskesi (depth ızgarasında, width×height). Yalnız `delikDoldur: true` ve maske verildiyse. */
  subjectMask?: Float32Array;
  /** Maskedeki kapalı deliklerin ölçümü (alan, derinlik farkı, doldu mu). */
  delikTani?: DelikOlcum[];
  /**
   * Özne germesinden ÖNCEKİ derinlik (aynı eğim sınırlayıcıdan geçmiş). Germe öznenin rölyefini
   * öznenin genişliğine göre ölçeklenen çizim için açar; nesne ayırma KAPALIYKEN motor tüm kareyi
   * sabit ölçekle çizer ve gerilmiş özne öne fırlar — o mod bunu kullanır. Yalnız germe uygulandıysa.
   */
  sahneDerinligi?: Float32Array;
};

export type DepthEstimateOptions = {
  /** Return the model's own disparity (0 = infinitely far), cropped to the picture; every other step is skipped. */
  ham?: boolean;
  /** Publish an isolated coarse result before loading photo-only refinement models. */
  onPreview?: (depth: DepthResult) => void | Promise<void>;
  /** Delays segmentation until the first depth result is visible; inference is reused. */
  prepareSubjectMask?: () => Promise<DepthEstimateOptions['subjectMask']>;
  /** Yalnız açık fotoğraf deneyi: normalize edilmemiş dispariteden perspektif geometri. */
  photoCamera?: PhotoCameraInput;
  /**
   * Özne maskesindeki derinlik-tutarlı kapalı delikleri doldur. Varsayılan KAPALI.
   * DAVIS 2017'de ölçüldü (2026-10-10, IS-Net maskeleri): kapalı deliklerin piksel
   * bazında yalnız %15–21'i gerçekten özne; doldurma isabeti %16 (val) / %22 (train),
   * J&F 0.681 → 0.677, 30 dizinin 21'inde kötü. Ayırt edici güvenli bir ölçüt bulunamadı
   * (docs/benchmarks/maske-olcumu.md). Yalnız bilerek açılır.
   */
  delikDoldur?: boolean;
  /**
   * 'da3-mono': Depth Anything 3 Mono-Large (Apache-2.0, ~1,3 GB) — yalnız
   * `VITE_DA3_MONO_URL` ayarlıysa ve model yüklenip makul çıktı veriyorsa;
   * aksi hâlde sessizce V2-small. Varsayılan 'v2-small'.
   */
  model?: 'v2-small' | 'da3-mono' | 'moge-2';
  /**
   * 'david': sahne derinliği bittikten sonra kişi maskesi içini DAViD insan derinliğiyle
   * değiştirir (davidFuzyon.ts; konum/genlik sahneden, şekil DAViD'den). Herhangi bir
   * hata → uyarı + füzyonsuz sonuç. Verilmezse yol birebir eskisi.
   */
  insanDerinligi?: 'david';
  /**
   * DAViD ön plan maskesi ∩ özne maskesi → çıktı subjectMask (derinlik DEĞİŞMEZ). 'otomatik': yalnız
   * yardımcı listeliyorsa; 'david': yoksa tarayıcıda. Özne maskesi yoksa ya da hata → eski maske.
   */
  insanMaskesi?: 'david' | 'otomatik';
  /**
   * true dönerse DAViD insan maskesi atlanır (kişi olmayan sahne; ui/category.ts). Özne maskesi
   * hazır olduktan sonra çağrılır. Hata ya da false → eski yol.
   */
  insanMaskesiniAtla?: () => Promise<boolean>;
  /** DA3 disparite kayması (yalnız yardımcı yolunda); varsayılan SHIFT_K=0.5. SfM'e afin hizalanan yollar 0 verir. */
  da3Kayma?: number;
  /**
   * Büyük fotoğraflarda 2×2 örtüşen parçayı ayrı ayrı çıkarıp YALNIZ yüksek
   * frekansı global derinliğe ekler (bkz. derinlikDetay.ts). Her parça
   * 518²'de, yani 2× yakından görülür. 4 ek çıkarım maliyeti; kaynak uzun
   * kenarı `TILE_MIN_LONG_SIDE` altındaysa kazanç olmadığı için atlanır.
   * Varsayılan KAPALI: video/gezinme yolları (kare başına çıkarım) etkilenmesin.
   */
  tileDetay?: boolean;
  /**
   * Kılavuzlu süzgeçle derinlik kenarlarını fotoğrafın luminance kenarlarına
   * oturtma oranı (0 = kapalı, 1 = tam). Varsayılan 0 (kapalı).
   */
  kenarHizalama?: number;
  /**
   * 'letterbox' (default): keep the aspect ratio, pad to a square. The model
   * never sees a squeezed image — vertical portraits keep their face geometry.
   * 'distort': old behavior, plain resize to the square.
   */
  aspect?: 'distort' | 'letterbox';
  /**
   * Trim the darkest/brightest `percentile`% of values before min-max
   * normalization. One blown-out pixel no longer crushes the whole range.
   * 0 disables the trim.
   */
  percentile?: number;
  /**
   * RGB-directed detail strength (λ). The depth model smooths facial detail
   * (eye sockets, nose, lip lines); the source image's luminance high
   * frequency brings it back: D_final = D + λ · HighFreq · Mask_fg, where
   * HighFreq = Luminance − Blur(Luminance) and Mask_fg = smoothstep(0.15, 0.8, D).
   * 0 disables. Default 0.25 — yüz bölgesindeki detayların z baskınlığı
   * düşük α kavisinde korunur.
   */
  detailStrength?: number;
  /**
   * Ön plan ROI derinlik genişletmesi: model yüzü %2-3'lük dar bir aralığa
   * sıkıştırır (burun ↔ göz çukuru mikro farkları kaybolur). Maskelenmiş ön
   * planın derinliği fotoğrafta en fazla 1.3 kat doğrusal genişletilir;
   * en yakın uzuvlar yüzdelik kırpmasıyla düzleştirilmez.
   * Maske ile yumuşak harmanlanır (maske dışına bulaşmaz). false = kapalı.
   * Varsayılan açık.
   */
  foregroundStretch?: boolean;
  /**
   * Sobel mikro kabartma (β): yüz bölgesindeki luminance gradyanlarına göre
   * keskin mikro rölyef enjekte edilir: Z_disp = β · √(Gx² + Gy²) · Mask_fg.
   * 0 = kapalı. Varsayılan 0.02.
   */
  sobelRelief?: number;
  /**
   * Dikey dilimlenme yumuşatması: model derinliği sert bant adımları içerir
   * (yandan bakınca plaka katmanlaşması). Küçük menzilli bilateral bu mikro
   * sıçramaları yayar; |ΔD| ≫ σ_r olan gerçek kenarlar korunur. false =
   * kapalı. Varsayılan açık.
   */
  depthSmoothing?: boolean;
  /**
   * GÜN E (bulgu 1) — RMBG ÖZNE MASKESİ (segmentation.ts çıktısı, 0..1).
   *
   * Verilirse stretch / sobel / eğim sınırlayıcı aşamaları depth-TÜREVLİ sahte
   * ön plan maskesi (`smoothstep(0.15, 0.8, D)`) yerine BUNU kullanır. Sebep
   * (ölçüldü, 2026-08-14): yüz yakın planında iki maske örtüşür, ama gövde /
   * ayna selfie karesinde YAKIN ZEMİN de yüksek D taşıdığı için sahte maskeye
   * giriyor — `applyForegroundStretch`'in min/max taraması zeminin aralığını
   * kapsıyor ve özne SIKIŞIK kalıyor (stretch fiilen etkisiz: özne derinlik
   * aralığı 0.116 → 0.117). Gerçek maskeyle aynı sahnede 0.116 → 0.850 (×7.26).
   *
   * Maske depth çıktısıyla aynı görsel alanı kapsar (her ikisi de letterbox
   * karesinin İÇ kırpımı) ama çözünürlüğü farklıdır (1024 vs 518) — burada
   * depth boyutuna yeniden örneklenir.
   *
   * VERİLMEZSE davranış AYNEN eskisi gibidir (depth-türevli maske + maskesiz
   * eğim sınırlayıcı): kamera/video yolu ve mevcut testler etkilenmez.
   */
  subjectMask?: { data: Float32Array; width: number; height: number;
    /** The model's own answer before the dilation, same size: puts blurred contour pixels on one side. */
    confidence?: Float32Array };
};

let estimator: Awaited<ReturnType<typeof pipeline<'depth-estimation'>>> | null = null;
/** Modelin GERÇEKTEN yüklendiği cihaz (ölçüm/teşhis için okunur). */
export let depthDevice: 'wasm' | 'webgpu' | 'sidecar' | null = null;
/** Tarayıcı V2 kabuğunun kurulduğu cihaz; `depthDevice` her çıkarımda buna ya da 'sidecar'a ayarlanır. */
let tarayiciCihazi: 'wasm' | 'webgpu' | null = null;
const sidecarEstimators = new WeakSet<object>();
const photoDisparityShifts = new WeakMap<object, number>();
/**
 * Yerel yardımcıda (sidecar/server.py) DA3Mono-Large. V2'nin kendi işlemcisi
 * kullanılır (aynı ImageNet normalizasyonu; fotoğraf yolu zaten 518² letterbox),
 * yanıt [1,2,H,W] derinlik+gökyüzü → istemcide V2 sözleşmesine (disparite) çevrilir.
 * Yardımcı hata verirse ya da çıktı makul değilse AYNI girdi tarayıcı V2'sine gider.
 */
const sidecarKurucular = new Map<number, () => Promise<Awaited<ReturnType<typeof loadDepthModel>>>>();
/** Kayma (`da3ToDisparity` shiftK) başına ayrı, önbellekli kabuk. */
function loadSidecarEstimator(shiftK: number) {
  let kur = sidecarKurucular.get(shiftK);
  if (!kur) sidecarKurucular.set(shiftK, kur = onceRetry(() => sidecarKabugu(shiftK)));
  return kur();
}
const sidecarKabugu = async (shiftK: number) => {
  const tf = await loadTransformers();
  const processor = await tf.AutoImageProcessor.from_pretrained(MODEL);
  const loadFallback = onceRetry(async () => {
    const device = await webgpuKullanilabilir() ? 'webgpu' : 'wasm';
    const model = await loadDepthModel(device);
    return model.model;
  });
  const v2 = async (inputs: Record<string, unknown>) => {
    const model = await loadFallback();
    return (await gpuSirasinaGir(() => model(inputs)) as { predicted_depth: RawTensor }).predicted_depth;
  };
  const net = async (inputs: Record<string, unknown>) => {
    let yardimci = true;
    const raw = await localInference!.infer('da3', inputs.pixel_values as RawTensor, () => {
      yardimci = false;
      return v2(inputs);
    });
    if (!yardimci) {
      photoDisparityShifts.delete(estimator);
      return { predicted_depth: new tf.Tensor('float32', raw.data, raw.dims) };
    }
    const [, , h, w] = raw.dims;
    const depth = raw.data.subarray(0, h * w);
    const sky = raw.data.subarray(h * w);
    if (!da3Plausible(depth, sky)) {
      photoDisparityShifts.delete(estimator);
      console.warn('Yardımcı DA3 çıktısı makul değil; bu kare tarayıcı V2 ile.');
      const f = await v2(inputs);
      return { predicted_depth: new tf.Tensor('float32', f.data, f.dims) };
    }
    photoDisparityShifts.set(estimator, da3DisparityShift(depth, shiftK));
    return { predicted_depth: new tf.Tensor('float32', da3ToDisparity(depth, sky, shiftK), [1, h, w]) };
  };
  // Reuse the actual Transformers pipeline, including its output interpolation.
  // Only the raw model call changes; no second implementation of preprocessing.
  const estimator = new tf.DepthEstimationPipeline({
    task: 'depth-estimation', processor: processor as unknown as ConstructorParameters<typeof tf.DepthEstimationPipeline>[0]['processor'],
    model: net as unknown as ConstructorParameters<typeof tf.DepthEstimationPipeline>[0]['model'],
  });
  sidecarEstimators.add(estimator);
  return estimator;
};

let photoModelQueue: Promise<void> = Promise.resolve();
function runPhotoModel(model: Awaited<ReturnType<typeof loadDepthModel>>, input: RawImage, trace: PhotoMeasurement | null = null, stage = 'depth.main') {
  const run = async () => {
    // Estimator sınırı: işlemci/son işlem dahildir; model kurulumu ve kuyruk bekleme hariçtir.
    // Yardımcı geri düşüşünde iç yükleme/çıkarım span'leri kapsayıcıdır, süreler toplanmaz.
    const result = await (trace ? trace.measure(stage, () => model(input)) : model(input));
    return { ...result, photoShift: photoDisparityShifts.get(model) ?? 0,
      photoModel: photoDisparityShifts.has(model) ? 'da3-mono' as const : 'v2-small' as const };
  };
  if (!sidecarEstimators.has(model)) return gpuSirasinaGir(run);
  // Kaynak değişirken iki fotoğraf aynı kabuğu kullanabilir; kayma başka kareye ait olmasın.
  const result = photoModelQueue.then(run,run);
  photoModelQueue = result.then(()=>undefined,()=>undefined);
  return result;
}

/**
 * WebGPU var mı? Tarayıcı desteği + adaptör edinimi ayrı şeylerdir: `navigator.gpu`
 * tanımlı olduğu hâlde adaptör gelmeyebilir (sürücü/liste dışı GPU). İkisi de
 * kontrol edilir, aksi hâlde pipeline kurulumu geç ve gürültülü şekilde patlar.
 */
export async function webgpuKullanilabilir(): Promise<boolean> {
  if (typeof navigator === 'undefined') return false; // Node (verify suite)
  const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  if (!gpu) return false;
  try {
    return (await gpu.requestAdapter()) != null;
  } catch {
    return false;
  }
}

/**
 * Modeli yükler. VARSAYILAN CİHAZ ARTIK OTOMATİK (E5.2, 2026-08-16 —
 * ÖNCEKİ DAVRANIŞ DEĞİŞTİ: sabit 'wasm' idi).
 *
 * NEDEN: wasm yolu `numThreads = 1` ile koşuyor (COOP/COEP başlığı
 * istemeyelim diye, satır 67). Fotoğraf yolunda tek kare için kabul
 * edilebilirdi; E5.1'de video yolu keyframe BAŞINA bir çıkarım yapmaya
 * başlayınca maliyet çarpıldı. Gerçek ölçüm (2026-08-16, 8 keyframe,
 * 384×288 girdi): tüm boru hattı 108.262 ms — kare başına ~13.5 sn, ve
 * bunun neredeyse tamamı çıkarım.
 *
 * Cihaz açıkça verilmezse WebGPU denenir, yoksa wasm'a düşülür. `device`
 * parametresi KORUNDU: çağıran zorlayabilir (ölçüm/karşılaştırma için).
 */
/**
 * Tek pipeline edinimi — MODÜL seviyesinde memoize edilir.
 *
 * DÜZELTME: `onceRetry(...)` eskiden `loadDepthModel`in İÇİNDE çağrılıyordu,
 * yani her çağrı kendi cache'ini kuruyordu — memoization hiç işlemiyordu.
 * `if (estimator)` kapısı ilk await'ten ÖNCE geçildiği için eşzamanlı iki
 * çağrı iki `pipeline()` edinimi yarıştırıyordu (docstring'in tam olarak
 * engellediğini iddia ettiği durum: webgpu cihaz kilidi çift edinilir).
 * Sarmalayıcı artık bir kez kurulur: eşzamanlı çağrılar birleşir, red
 * durumunda cache düşer (yeniden denenebilir), başarıda kalıcıdır.
 *
 * `device` İLK çağrıda bağlanır (ölçüm scriptleri açıkça verir); sonraki
 * çağrılar zaten hazır estimator'ı alır — eski davranışla aynı.
 */
let yukleEstimator: (() => Promise<NonNullable<typeof estimator>>) | null = null;

export async function loadDepthModel(device?: 'wasm' | 'webgpu') {
  if (estimator) return estimator;
  const kur = async (d: 'wasm' | 'webgpu') => {
    const tf = await loadTransformers();
    /**
     * `progress_callback` DENENDİ VE KALDIRILDI — indirmeyi İKİYE KATLIYOR.
     *
     * Ölçüldü (2026-10-23, boş önbellek, aynı fotoğraf, aynı makine):
     *   geri çağrı YOK → model_fp16.onnx 1 kez indi,  47,34 MB
     *   geri çağrı VAR → aynı dosya 2 kez, 17 ms arayla, 94,68 MB
     *
     * transformers.js geri çağrı verildiğinde dosyayı ikinci kez çekiyor.
     * Bir ilerleme çubuğu, gösterdiği indirmeyi iki katına çıkarıyorsa
     * kazanç negatiftir — ziyaretçi daha iyi bilgilendirilmiş olarak daha
     * uzun bekler.
     *
     * İlerleme BÜYÜK dosyada zaten var: nesne ayırma modeli (84 MB, fotoğraf
     * yolundaki yükün %64'ü) `ilerlemeliGetir` ile elle akıtılıyor ve çift
     * indirme yapmıyor (segmentation.ts). Derinlik sessiz iner; onun da
     * yüzdesi istenirse yol, transformers.js'in geri çağrısına güvenmek
     * değil, aynı elle akıtma desenidir.
     */
    const olustur = () => tf.pipeline('depth-estimation', MODEL, {
      device: d,
      dtype: d === 'webgpu' ? 'fp16' : 'q8',
    });
    return d === 'webgpu' ? gpuSirasinaGir(olustur) : olustur();
  };

  yukleEstimator ??= onceRetry(async () => {
    // env yapılandırması `kur` içinde, pipeline çağrısından ÖNCE uygulanır.
    const secilen = device ?? ((await webgpuKullanilabilir()) ? 'webgpu' : 'wasm');
    // Adaptör gelse bile pipeline kurulumu patlayabilir (fp16 desteği, sürücü).
    // O durumda wasm'a düşülür — aksi hâlde her deneme aynı webgpu yolunu
    // tekrarlar ve derinlik hiç çalışmaz.
    if (secilen === 'wasm') {
      const f = await kur('wasm');
      depthDevice = tarayiciCihazi = 'wasm';
      return f;
    }
    try {
      const w = await kur('webgpu');
      depthDevice = tarayiciCihazi = 'webgpu';
      return w;
    } catch {
      const f = await kur('wasm');
      depthDevice = tarayiciCihazi = 'wasm';
      return f;
    }
  });

  estimator = await yukleEstimator();
  return estimator;
}

type Da3Model = (input: RawImage) => Promise<{ predicted_depth: { data: Float32Array; dims: number[] }; disparityShift: number }>;
let da3Yukle: (() => Promise<Da3Model | null>) | null = null;

/**
 * DA3Mono-Large oturumu (onnxruntime-web, WebGPU → wasm). Kaynak URL'i
 * `VITE_DA3_MONO_URL` (…/da3mono_large.onnx; ağırlıklar aynı klasörde
 * `<ad>.onnx.data`). Tanımsızsa ya da kurulum patlarsa null → çağıran V2'ye düşer.
 * Çıktı V2 sözleşmesine çevrilir (yakın = büyük disparite, [1,H,W]); bozuk
 * çıktıda V2 çalıştırılır, yani bu yol sonucu kötüleştiremez.
 */
async function loadDa3Model(): Promise<Awaited<ReturnType<typeof loadDepthModel>> | null> {
  const url = (import.meta as { env?: { VITE_DA3_MONO_URL?: string } }).env?.VITE_DA3_MONO_URL;
  if (!url) return null;
  da3Yukle ??= onceRetry(async () => {
    try {
      await loadTransformers(); // ORT env (wasmPaths, tek iş parçacığı) burada kurulur
      const ort = await import('onnxruntime-web/webgpu');
      const dataName = url.split('/').pop()! + '.data';
      const gpuVar = await webgpuKullanilabilir();
      const session = await gpuSirasinaGir(() =>
        ort.InferenceSession.create(url, {
          executionProviders: gpuVar ? ['webgpu', 'wasm'] : ['wasm'],
          externalData: [{ path: dataName, data: url + '.data' }],
        }),
      );
      const run: Da3Model = async (input) => {
        const { width: W, height: H, channels } = input;
        const ext = new Float32Array(16);
        [0, 5, 10, 15].forEach((i) => (ext[i] = 1));
        const k = Float32Array.from([W, 0, W / 2, 0, W, H / 2, 0, 0, 1]);
        const o = await session.run({
          image: new ort.Tensor('float32', da3Preprocess(input.data, W, H, channels), [1, 1, 3, H, W]),
          extrinsics_in: new ort.Tensor('float32', ext, [1, 1, 4, 4]),
          intrinsics_in: new ort.Tensor('float32', k, [1, 1, 3, 3]),
        });
        const depth = o.depth.data as Float32Array;
        const sky = o.sky.data as Float32Array;
        if (!da3Plausible(depth, sky)) throw new Error('DA3 çıktısı makul değil');
        return { predicted_depth: { data: da3ToDisparity(depth, sky, SHIFT_K), dims: [1, H, W] }, disparityShift: da3DisparityShift(depth) };
      };
      return run;
    } catch (err) {
      console.warn('DA3 yüklenemedi; V2-small kullanılacak.', err);
      return null;
    }
  });
  const da3 = await da3Yukle();
  if (!da3) return null;
  // Çıkarım hatası/bozuk çıktı: aynı girdiyle V2.
  const v2 = await loadDepthModel();
  const guvenli = (async (input: RawImage) => {
    try {
      const result = await da3(input);
      photoDisparityShifts.set(guvenli, result.disparityShift);
      return result;
    } catch (err) {
      photoDisparityShifts.delete(guvenli);
      console.warn('DA3 çıkarımı başarısız; V2-small ile devam.', err);
      return v2(input);
    }
  }) as unknown as Awaited<ReturnType<typeof loadDepthModel>>;
  return guvenli;
}

/**
 * Runs depth estimation and normalizes to the contract in ARCHITECTURE.md:
 * 0 = far, 1 = near, top-left origin. The shader layer never renormalizes.
 */
export async function estimateDepth(
  source: HTMLCanvasElement | HTMLImageElement,
  opts: DepthEstimateOptions = {},
): Promise<DepthResult> {
  const trace = currentPhotoMeasurement();
  if (opts.model === 'moge-2') {
    try {
      const [{ inferMoge }, { mogePhotoResult }] = await Promise.all([
        import('./engine/vision/mogeDepth.ts'), import('./engine/vision/mogePhoto.ts'),
      ]);
      const lb = letterboxCanvas(source, MODEL_INPUT_SIZE);
      const rgba = lb.canvas.getContext('2d', { willReadFrequently: true })!
        .getImageData(0, 0, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE).data;
      const n = MODEL_INPUT_SIZE*MODEL_INPUT_SIZE, rgb = new Float32Array(3*n);
      for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) rgb[c*n+i] = rgba[4*i+c]/255;
      const raw = await inferMoge({ data: rgb, dims: [1,3,MODEL_INPUT_SIZE,MODEL_INPUT_SIZE] });
      if (raw) {
        const result = mogePhotoResult(raw, lb);
        result.sourceModel = 'moge-2';
        if (opts.photoCamera && result.metricGeometry) result.metricGeometry.captureCamera = true;
        depthDevice = raw.backend;
        return result;
      }
    } catch (error) {
      console.warn('MoGe-2 geometry unavailable; existing photo depth fallback.', error);
    }
    return estimateDepth(source, { ...opts, model: 'da3-mono' });
  }
  // DA3 önceliği: yerel yardımcı (GPU, 1,3 GB tarayıcıya inmez) → tarayıcı DA3
  // (VITE_DA3_MONO_URL) → V2-small. Diğer çağıranlar (video, gezinme) V2'de kalır.
  let model: Awaited<ReturnType<typeof loadDepthModel>> | null = null;
  if (opts.model === 'da3-mono') {
    if (await localInferenceAvailable()) {
      // Yardımcı kabuğu kurulamazsa (işlemci yüklenemedi vb.) tarayıcıya düş.
      model = await loadSidecarEstimator(opts.da3Kayma ?? SHIFT_K).catch((err) => {
        console.warn('Yardımcı derinlik kurulamadı; tarayıcı.', err);
        return null;
      });
    } else {
      model = await loadDa3Model();
    }
  }
  const yardimciMi = model !== null && sidecarEstimators.has(model);
  model ??= await loadDepthModel();
  depthDevice = yardimciMi ? 'sidecar' : tarayiciCihazi;
  const { RawImage: RawImageCtor } = await loadTransformers();
  const useLetterbox = (opts.aspect ?? 'letterbox') === 'letterbox';
  const detailStrength = opts.detailStrength ?? DETAIL_STRENGTH_DEFAULT;
  const stretchEnabled = opts.foregroundStretch ?? FOREGROUND_STRETCH_DEFAULT;
  const sobelRelief = opts.sobelRelief ?? SOBEL_RELIEF_DEFAULT;
  const smoothingEnabled = opts.depthSmoothing ?? DEPTH_SMOOTHING_DEFAULT;

  let input: RawImage;
  let rect: { x: number; y: number; w: number; h: number } | null = null;
  let lumCanvas: HTMLCanvasElement | null = null;
  if (useLetterbox) {
    const lb = letterboxCanvas(source, MODEL_INPUT_SIZE);
    input = await RawImageCtor.fromCanvas(lb.canvas);
    rect = lb;
    lumCanvas = lb.canvas;
  } else {
    const src = toCanvas(source);
    input = await RawImageCtor.fromCanvas(src);
    lumCanvas = scaleCanvasTo(src, MODEL_INPUT_SIZE);
  }

  // GPU sırası: canlı derinlik döngüsü koşarken fotoğraf yüklenirse iki
  // WebGPU oturumu çakışır (bkz. gpuSirasinaGir).
  const { predicted_depth, photoShift, photoModel } = await runPhotoModel(model, input, trace);
  if (yardimciMi && photoModel === 'v2-small') depthDevice = tarayiciCihazi;

  const [height, width] = predicted_depth.dims.slice(-2) as [number, number];
  let data = predicted_depth.data as Float32Array;
  let outWidth = width;
  let outHeight = height;
  // Luminance, modelin gördüğü aynı kare uzayında hesaplanır — detay
  // haritası depth ile birebir hizalı olsun diye (letterbox: kare canvas).
  let lum: Float32Array | null = null;
  // Luminance has three independent consumers; gating it on detail alone silently
  // switched edge alignment and Sobel relief off whenever detail was disabled.
  if (detailStrength > 0 || sobelRelief > 0 || (opts.kenarHizalama ?? 0) > 0) lum = luminanceOf(lumCanvas!);
  if (rect) {
    // The pipeline interpolates the output back to the input (square) size;
    // crop the letterbox frame so padded areas never enter the depth map.
    data = cropDepth(data, width, rect);
    if (lum) lum = cropDepth(lum, width, rect);
    outWidth = rect.w;
    outHeight = rect.h;
  }
  if (opts.ham) return { data, width: outWidth, height: outHeight, sourceModel: photoModel };

  if (opts.onPreview) {
    await opts.onPreview({ data: normalizeDepth(data, opts.percentile ?? 1),
      width: outWidth, height: outHeight, sourceModel: photoModel });
  }
  // DAViD maske baytları önizlemede başlar: maske/ayrıntı GPU işleriyle örtüşür (audit 13; ölçüm docs/benchmarks/david-prefetch.md).
  // VARSAYIM: prepareSubjectMask varsa özne maskesinin GELECEĞİ kabul edilir; reddedilirse baytlar boşa iner.
  const davidPrefetch: DavidMaskPrefetchLease = {};
  void davidMaskesiniOnceIndir(opts.insanMaskesi, opts.prepareSubjectMask ? true : !!opts.subjectMask, davidPrefetch);
  try {
  const subjectMask = opts.prepareSubjectMask ? await opts.prepareSubjectMask() : opts.subjectMask;

  // GÜN E (bulgu 1): özne maskesi verildiyse depth uzayına örnekle. Boyutlar
  // zaten eşitse kopya çıkarılmaz (gereksiz tahsis yok).
  let subject = subjectMask
    ? subjectMask.width === outWidth && subjectMask.height === outHeight
      ? subjectMask.data
      : resampleBilinear(
          subjectMask.data,
          subjectMask.width,
          subjectMask.height,
          outWidth,
          outHeight,
        )
    : null;

  const photoDisparity = opts.photoCamera ? Float32Array.from(data) : null;
  // Only the photo path hands over a subject; the keyframes of a video scene keep the trimmed range.
  const normalized = normalizeDepth(data, opts.percentile ?? 1, !!(opts.prepareSubjectMask || opts.subjectMask));
  if (opts.tileDetay && rect) {
    // Parça aşaması isteğe bağlı bir iyileştirme: hata (GPU belleği, kayıp cihaz,
    // canvas) tüm fotoğrafı düşürmesin; parçasız global derinlik zaten geçerli.
    const yedek = Float32Array.from(normalized);
    try {
      await mergeTiledDetail(normalized, outWidth, outHeight, source, model, RawImageCtor, trace);
    } catch (err) {
      normalized.set(yedek);
      console.warn('Parça detay aşaması atlandı.', err);
    }
  }
  // İsteğe bağlı delik doldurma; açıksa düzeltilmiş maske çağırana da döner (motor
  // siluet için AYNI maskeyi kullanmalı). Kapalıyken subjectMask dönmez → eski yol birebir.
  let delikTani: DelikOlcum[] | undefined;
  let doldurulmusMaske: Float32Array | undefined;
  if (subject && opts.delikDoldur === true) {
    const r = delikleriDoldur(subject, normalized, outWidth, outHeight);
    subject = doldurulmusMaske = r.mask;
    delikTani = r.delikler;
  }
  // GÜN E (bulgu 11) — ÖZNE KIRPMA ÇIKARIMI + FREKANS BİRLEŞTİRME.
  if (subject) {
    // Optional like the tiles above: without it the whole-picture depth is already valid.
    const before = Float32Array.from(normalized);
    try {
      await mergeSubjectDetail(normalized, subject, outWidth, outHeight, source, model, RawImageCtor, trace);
    } catch (err) {
      normalized.set(before);
      console.warn('Özne detay aşaması atlandı.', err);
    }
  }
  if (smoothingEnabled) {
    smoothDepthSteps(normalized, outWidth, outHeight);
  }
  if ((opts.kenarHizalama ?? 0) > 0 && lum) {
    normalized.set(kenarHizala(normalized, lum, outWidth, outHeight, opts.kenarHizalama));
  }
  if (detailStrength > 0 && lum) {
    applyDetail(normalized, lum, outWidth, outHeight, detailStrength);
  }
  // Yüz detay aşamaları ön plan maskesiyle çalışır. GÜN E (bulgu 1): RMBG özne
  // maskesi varsa OTORİTE ODUR; yoksa eski depth-türevli maskeye düşülür
  // (smoothstep(0.15, 0.8, D)) — kamera/video yolu ve maskesiz çağrılar aynen.
  // A real subject mask gets its soft interior filled (fillSoftMaskInterior):
  // the blend weight must be silhouette confidence, not a per-pixel imprint.
  const maskFg =
    stretchEnabled || sobelRelief > 0
      ? (subject
          ? fillSoftMaskInterior(subject, outWidth, outHeight)
          : foregroundMask(normalized, outWidth, outHeight))
      : null;
  const germeOncesi = stretchEnabled ? Float32Array.from(normalized) : null;
  if (stretchEnabled) {
    // Fotoğrafın yakın kuyruğu doğrusal kalır; canlı yol eski eğriyi kullanır.
    applyForegroundStretch(normalized, maskFg!, outWidth, outHeight, STRETCH_TRIM_PCT, undefined, subject !== null, PHOTO_STRETCH_MAX_GAIN);
  }
  if (sobelRelief > 0 && lum) {
    applySobelRelief(normalized, lum, maskFg!, outWidth, outHeight, sobelRelief);
  }
  // EĞİM SINIRLAYICI (en son): detay/stretch/sobel aşamalarının tamamı
  // bittikten SONRA uygulanır — bu aşamalar da yerel sıçrama ekleyebiliyor
  // (sobel mikro rölyefi tek piksellik sırt bırakır), önce çalıştırılsaydı
  // sınırlama kendi üstüne yazılırdı.
  //
  // GÜN E (bulgu 1): özne maskesi varsa sınırlama İKİ AYRI BÖLGEDE koşar —
  // önce maske içi (yalnızca maske içi komşularla), sonra maske dışı (yalnızca
  // dış komşularla). 0.5 eşiği iki bölgeyi tam bölüştürür: hiçbir piksel iki
  // kez sınırlanmaz, hiçbiri atlanmaz. Sebep (ölçüldü): tek maskesiz geçişte
  // özne↔arka plan sıçraması "aşırı eğim" sayılıyor ve öznenin 4 piksellik dış
  // halkası arka plan seviyesine çekiliyordu (ortalama 0.750 derinlik kaybı,
  // maks 0.780) — siluet kenarı 3B'de arkaya çöküyordu. Bölgeli koşuda kayıp 0,
  // arka plan sıçramaları ise sınırlanmaya DEVAM eder (koruma kaybolmaz).
  // Maske yoksa eski tek geçişli maskesiz davranış aynen korunur.
  let limited: Float32Array;
  if (subject) {
    // Karşıt-çift kuralı: maske kenarındaki arka plan derinlikli pikseller yüz/çene
    // kenarını aşındırıyordu (AESPA-KARINA-5, uzak yanak). Video yolu çoğunlukta kalır.
    const inside = limitDepthSlope(normalized, outWidth, outHeight, subject, MAX_SLOPE_PER_PX, 4, true);
    const outside = new Float32Array(subject.length);
    for (let i = 0; i < subject.length; i++) outside[i] = subject[i] >= 0.5 ? 0 : 1;
    limited = limitDepthSlope(inside, outWidth, outHeight, outside);
  } else {
    limited = limitDepthSlope(normalized, outWidth, outHeight, null);
  }
  // Ayırma kapalı çizim için germesiz kopya: aynı iki bölgeli eğim sınırlaması.
  let sahneDerinligi: Float32Array | undefined;
  if (germeOncesi && subject) {
    const ic = limitDepthSlope(germeOncesi, outWidth, outHeight, subject, MAX_SLOPE_PER_PX, 4, true);
    const dis = new Float32Array(subject.length);
    for (let i = 0; i < subject.length; i++) dis[i] = subject[i] >= 0.5 ? 0 : 1;
    sahneDerinligi = limitDepthSlope(ic, outWidth, outHeight, dis);
    if (subjectMask?.confidence) {
      sahneDerinligi = settleContour(sahneDerinligi, resampleBilinear(subjectMask.confidence, subjectMask.width,
        subjectMask.height, outWidth, outHeight), outWidth, outHeight);
    }
  } else if (germeOncesi) {
    sahneDerinligi = limitDepthSlope(germeOncesi, outWidth, outHeight, null);
  }
  let cikti = limited, david: DepthResult['david'];
  if (opts.insanDerinligi === 'david') {
    const f = await davidUygula(limited, outWidth, outHeight, source, subject, trace);
    if (f) ({ data: cikti, tani: david } = f);
  }
  // subject, delikDoldur'da zaten deliği kapatılmış maske (doldurulmusMaske).
  const atla = opts.insanMaskesi && subject && opts.insanMaskesiniAtla
    ? await opts.insanMaskesiniAtla().catch(() => false) : false;
  const dm = atla ? null : await applyDavidMask(opts.insanMaskesi, source, subject, outWidth, outHeight, trace);
  return {
    data: cikti, width: outWidth, height: outHeight, sourceModel: photoModel, subjectMask: dm?.maske ?? doldurulmusMaske, delikTani,
    ...(photoDisparity ? { metricGeometry: relativePhotoGeometry(photoDisparity, outWidth, outHeight, opts.photoCamera!, { shift: photoShift, mask: subject ?? undefined }) } : {}),
    ...(david ? { david } : {}), ...(dm ? { davidMaske: dm.tani } : {}),
    ...(sahneDerinligi && !david ? { sahneDerinligi } : {}),
  };
  } finally {
    davidPrefetch.released = true;
    davidPrefetch.release?.();
  }
}

/** DAViD ön plan maskesi (davidPlani izin verdiyse) → depth ızgarasında DAViD ∩ özne. Hata → null. */
export async function applyDavidMask(
  secim: DepthEstimateOptions['insanMaskesi'], source: HTMLCanvasElement | HTMLImageElement,
  ozne: Float32Array | null, w: number, h: number,
  trace: PhotoMeasurement | null = currentPhotoMeasurement(),
) {
  const plan = davidPlani(secim, ozne !== null, secim === 'otomatik' && ozne !== null && await localModelAvailable('david-mask'));
  if (!plan || !ozne) return null;
  try {
    const { inferDavidMaske, DAVID_BOYUT } = await import('./engine/vision/davidDepth.ts');
    const lb = letterboxCanvas(source, DAVID_BOYUT);
    const rgba = lb.canvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, DAVID_BOYUT, DAVID_BOYUT).data;
    const ham = await inferDavidMaske(rgba, { gpuSirasinaGir, onceRetry, webgpuKullanilabilir }, plan, trace);
    if (!ham) return null;
    // Kesişim doğrulanır: boş/yıkıcı sonuç kabul edilmiş özneyi silemez (ui/maskeKarari.ts).
    const { maske, sebep } = davidKesisiminiDogrula(ozne, davidMaskeKesisimi(ozne, davidCiktisiniCoz(ham.maske, ham.boyut, lb, w, h)), w, h);
    if (sebep) console.warn(sebep);
    return { maske, tani: { arkaUc: ham.arkaUc, sureMs: ham.sureMs, ...(sebep ? { reddedildi: sebep } : {}) } };
  } catch (err) {
    console.warn('DAViD maskesi atlandı; eski özne maskesi kullanılıyor.', err);
    return null;
  }
}

/** applyDavidMask'in planı tarayıcı indirmesi gerektirecekse yalnız baytları getirir (önizleme noktası). Asla fırlatmaz. */
export async function davidMaskesiniOnceIndir(secim: DepthEstimateOptions['insanMaskesi'], ozneBekleniyor: boolean, lease?: DavidMaskPrefetchLease): Promise<void> {
  try {
    const plan = davidPlani(secim, ozneBekleniyor, secim === 'otomatik' && ozneBekleniyor && await localModelAvailable('david-mask'));
    if (!plan) return;
    const { preloadDavidMaskBytes } = await import('./engine/vision/davidDepth.ts');
    await preloadDavidMaskBytes(plan, { webgpuKullanilabilir }, lease);
  } catch { /* son yol indirmeyi kendisi dener ya da eski maskeye düşer */ }
}

/**
 * DAViD füzyonu (yalnız `insanDerinligi: 'david'`): kaynak 512² letterbox → DAViD derinlik +
 * yumuşak maske (∩ özne maskesi) → depth ızgarasına kırp/örnekle → davidFuzyon. Her hata null döner (uyarıyla).
 */
async function davidUygula(
  sahne: Float32Array, w: number, h: number, source: HTMLCanvasElement | HTMLImageElement, ozne: Float32Array | null,
  trace: PhotoMeasurement | null,
) {
  try {
    const { inferDavid, DAVID_BOYUT } = await import('./engine/vision/davidDepth.ts');
    const lb = letterboxCanvas(source, DAVID_BOYUT);
    const rgba = lb.canvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, DAVID_BOYUT, DAVID_BOYUT).data;
    const ham = await inferDavid(rgba, { gpuSirasinaGir, onceRetry, webgpuKullanilabilir }, trace);
    if (!ham) return null;
    const derinlik = davidCiktisiniCoz(ham.derinlik, ham.boyut, lb, w, h);
    const maske = davidCiktisiniCoz(ham.maske, ham.boyut, lb, w, h);
    // Uygulamanın özne maskesi (BiRefNet/IS-Net) varsa kesişim: DAViD maskesi gerçek fotoğrafta
    // sandalye/duvar desenini de içine alabildi (ölçüldü, d93ef… karesi: çekirdek %83).
    if (ozne) for (let i = 0; i < maske.length; i++) maske[i] = Math.min(maske[i], ozne[i]);
    const r = davidFuzyon(sahne, derinlik, maske, w, h);
    if (!r) {
      console.warn('DAViD füzyonu reddedildi (kişi yok / ters kutup / geçersiz çıktı); sahne derinliği kullanılıyor.');
      return null;
    }
    return { data: r.data, tani: {
      olcek: r.olcek, kayma: r.kayma, korelasyon: r.korelasyon, cekirdekOrani: r.cekirdekOrani,
      yuklemeMs: ham.sureMs.yukleme, cikarimMs: ham.sureMs.cikarim,
    } };
  } catch (err) {
    console.warn('DAViD füzyonu atlandı; sahne derinliği kullanılıyor.', err);
    return null;
  }
}

/**
 * 2×2 parça çıkarımı: her parça kaynaktan kırpılıp 518²'ye letterbox edilir,
 * çıktı depth ızgarasındaki dikdörtgene örneklenir; birleştirme saf modülde.
 * Başarısız parça sessizce atlanır (global derinlik zaten geçerli).
 */
async function mergeTiledDetail(
  depth: Float32Array,
  w: number,
  h: number,
  source: HTMLCanvasElement | HTMLImageElement,
  model: Awaited<ReturnType<typeof loadDepthModel>>,
  RawImageCtor: typeof RawImage,
  trace: PhotoMeasurement | null = null,
): Promise<void> {
  const src = toCanvas(source);
  if (Math.max(src.width, src.height) < TILE_MIN_LONG_SIDE) return;
  const sx = src.width / w;
  const sy = src.height / h;
  const results: TileResult[] = [];
  for (const rect of tileGrid(w, h, 2, 2)) {
    const cx = Math.round(rect.x * sx);
    const cy = Math.round(rect.y * sy);
    const cw = Math.min(src.width - cx, Math.max(1, Math.round(rect.w * sx)));
    const ch = Math.min(src.height - cy, Math.max(1, Math.round(rect.h * sy)));
    const cut = document.createElement('canvas');
    cut.width = cw;
    cut.height = ch;
    cut.getContext('2d', { willReadFrequently: true })!.drawImage(src, cx, cy, cw, ch, 0, 0, cw, ch);
    const lb = letterboxCanvas(cut, MODEL_INPUT_SIZE);
    const out = await runPhotoModel(model, await RawImageCtor.fromCanvas(lb.canvas), trace, 'depth.tile');
    const sq = (out.predicted_depth.dims.slice(-1) as [number])[0];
    const tile = normalizeDepth(cropDepth2(out.predicted_depth.data as Float32Array, sq, lb), 1);
    results.push({ rect, depth: resampleBilinear(tile, lb.w, lb.h, rect.w, rect.h) });
  }
  mergeTileDetail(depth, w, h, results);
}

/** Kırpma çıkarımının atlandığı eşik: özne bbox'ı karenin bu kadarını zaten
 *  kaplıyorsa kırpmak modele yeni çözünürlük vermez (ölçüm: Karina ×1.00). */
const CROP_SKIP_AREA = 0.75;
/** Kırpma ile globalin hizalandığı aralık: özne piksellerinin iki uçtan bu yüzdesi ölçeği belirlemez. */
const CROP_ALIGN_TRIM_PCT = 2;

/**
 * GÜN E (bulgu 11) — ÖZNE KIRPMA ÇIKARIMI + FREKANS BİRLEŞTİRME.
 *
 * Sorun: model tüm kareyi 518²'ye sıkıştırıp görür. Özne karenin küçük bir
 * parçasıysa (özüm.jpg: %28) gövde modele ~200 px genişlikte gider ve modelin
 * gövdenin KENDİ yüzey rölyefini çözecek çözünürlüğü olmaz — sahne sıralaması
 * doğru, yüzey düz çıkar. zSpan'i büyütmek bunu düzeltmez (düz levhayı kalın
 * düz levha yapar); eksik olan bilgi geri kazanılmalıdır.
 *
 * Ölçüm (2026-08-14, maske içi p25-p75): tam kare → özne kırpması
 *   özüm.jpg     0.120 → 0.259  (×2.17)
 *   ayna selfie  0.177 → 0.192  (×1.09 — maske kapıyı içerdiği için bbox
 *                                 zaten tüm kare, kırpacak yer yok)
 *   KARINA       0.291 → 0.291  (×1.00 — özne kareyi zaten dolduruyor)
 *
 * ANATOMİ NEDEN BOZULMAZ — İŞ BÖLÜMÜ:
 *   ŞEKİL  ← kırpma çıkarımı (modelin yakından gördüğü yüzey yapısı)
 *   GENLİK ← anatomik yol: `applyForegroundStretch` + sampler `zSpan`
 * Kırpma çıktısı yalnızca DOĞRUSAL olarak (min/max eşleme) global'in maske içi
 * bandına oturtulur; şekli birebir korur, toplam kalınlığa karar VERMEZ.
 * Toplam kalınlık eskisi gibi siluet genişliğinden türer → anatomi sabit.
 *
 * En küçük kareler hizalaması (`a·c + b`) BİLEREK KULLANILMADI: kırpmayı düz
 * global derinliğe uydurduğu için zengin rölyefi geri küçültüyordu — ölçümde
 * kazanç ×1.00'e düşüyordu, yani düzeltme kendi kendini siliyordu. Tek
 * görüntüden rölyefin GENLİĞİ zaten bilinemez; bilinebilen ŞEKİLDİR.
 *
 * Literatür: bu, tek-görüntü derinlikte "çok çözünürlüklü birleştirme"nin
 * (Boosting Monocular Depth Estimation, CVPR 2021) sadeleştirilmiş hâlidir —
 * düşük çözünürlük global tutarlılık, yüksek çözünürlük detay verir.
 * ÜRETİCİ MODEL YOK: aynı derinlik modeli ikinci kez, daha yakından çağrılır.
 */
async function mergeSubjectDetail(
  depth: Float32Array,
  mask: Float32Array,
  w: number,
  h: number,
  source: HTMLCanvasElement | HTMLImageElement,
  model: Awaited<ReturnType<typeof loadDepthModel>>,
  RawImageCtor: typeof RawImage,
  trace: PhotoMeasurement | null = null,
): Promise<void> {
  // 1. Özne bbox'ı (depth uzayında) + küçük pay.
  let x0 = w;
  let x1 = -1;
  let y0 = h;
  let y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x] < 0.5) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < x0 || y1 < y0) return; // maske boş
  const pad = 8;
  x0 = Math.max(0, x0 - pad);
  y0 = Math.max(0, y0 - pad);
  x1 = Math.min(w - 1, x1 + pad);
  y1 = Math.min(h - 1, y1 + pad);
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  if ((bw * bh) / (w * h) >= CROP_SKIP_AREA) return; // kırpmanın kazancı yok

  // 2. Kaynak görüntüde karşılık gelen dikdörtgeni kırp. Depth haritası
  //    letterbox'ın İÇ kırpımıdır → kaynakla aynı en-boy, saf ölçek farkı.
  const src = toCanvas(source);
  const sx = src.width / w;
  const sy = src.height / h;
  const cx = Math.max(0, Math.round(x0 * sx));
  const cy = Math.max(0, Math.round(y0 * sy));
  const cw = Math.min(src.width - cx, Math.max(1, Math.round(bw * sx)));
  const ch = Math.min(src.height - cy, Math.max(1, Math.round(bh * sy)));
  const cut = document.createElement('canvas');
  cut.width = cw;
  cut.height = ch;
  cut.getContext('2d', { willReadFrequently: true })!.drawImage(src, cx, cy, cw, ch, 0, 0, cw, ch);

  // 3. Aynı letterbox yolundan ikinci çıkarım.
  const lb = letterboxCanvas(cut, MODEL_INPUT_SIZE);
  const kirpimGirdisi = await RawImageCtor.fromCanvas(lb.canvas);
  const out = await runPhotoModel(model, kirpimGirdisi, trace, 'depth.subject');
  // Model kare çıktı verir (kenar = cw2); yükseklik bilgisi kullanılmaz.
  const cw2 = (out.predicted_depth.dims.slice(-1) as [number])[0];
  const cropped = normalizeDepth(
    cropDepth2(out.predicted_depth.data as Float32Array, cw2, lb),
    1, true,
  );
  // 4. Kırpma çıktısını bbox ızgarasına ölçekle.
  const c = resampleBilinear(cropped, lb.w, lb.h, bw, bh);

  // 5. BANT HİZASI (doğrusal eşleme, şekli korur). Ölçek iki uçtan kesilmiş aralıktan gelir:
  // ham min/max'ta maske kenarına sızan tek arka plan pikseli bütün öznenin ölçeğini kaydırıyordu.
  // Kesilen uçlar kendi paylarına sıkışır; sıra bozulmaz, özne içi global bandın dışına çıkmaz.
  //
  // En küçük kareler hizalaması BİLEREK KULLANILMADI: `a·c + b`'yi düz global
  // derinliğe uydurmak, kırpmanın zengin rölyefini geri KÜÇÜLTÜR — ölçümde
  // kazanç ×1.00'e düşüyordu (yani düzeltme kendi kendini siliyordu).
  // Tek görüntüden rölyefin GENLİĞİ zaten bilinemez; bilinebilen ŞEKİLDİR.
  // Bu yüzden iş bölümü:
  //   ŞEKİL   ← kırpma çıkarımı (modelin yakından gördüğü yüzey yapısı)
  //   GENLİK  ← anatomik yol: applyForegroundStretch + sampler zSpan
  // Burada yalnızca kırpma çıktısı global'in maske içi bandına DOĞRUSAL
  // oturtulur; stretch sonradan bandı zaten yeniden dağıtır.
  const cIn = new Float32Array(bw * bh);
  const gIn = new Float32Array(bw * bh);
  let n = 0;
  for (let j = 0; j < bh; j++) {
    for (let i = 0; i < bw; i++) {
      const gi = (y0 + j) * w + (x0 + i);
      if (mask[gi] < 0.5) continue;
      cIn[n] = c[j * bw + i];
      gIn[n++] = depth[gi];
    }
  }
  if (n < 32) return;
  const cAll = trimmedRange(cIn.subarray(0, n), 0);
  const gAll = trimmedRange(gIn.subarray(0, n), 0);
  const cBand = trimmedRange(cIn.subarray(0, n), CROP_ALIGN_TRIM_PCT);
  const gBand = trimmedRange(gIn.subarray(0, n), CROP_ALIGN_TRIM_PCT);
  if (!(cBand.hi - cBand.lo > 1e-4) || !(gBand.hi - gBand.lo > 1e-4)) return;
  const scale = (gBand.hi - gBand.lo) / (cBand.hi - cBand.lo);
  const nearScale = cAll.hi > cBand.hi ? Math.min(scale, (gAll.hi - gBand.hi) / (cAll.hi - cBand.hi)) : scale;
  const farScale = cAll.lo < cBand.lo ? Math.min(scale, (gBand.lo - gAll.lo) / (cBand.lo - cAll.lo)) : scale;

  // 6. Maske içinde kırpma şeklini yaz (maske ile yumuşak harman).
  for (let j = 0; j < bh; j++) {
    for (let i = 0; i < bw; i++) {
      const gi = (y0 + j) * w + (x0 + i);
      const m = Math.min(1, Math.max(0, mask[gi]));
      if (m <= 0.001) continue;
      const cv = c[j * bw + i];
      const v = cv > cBand.hi ? gBand.hi + (cv - cBand.hi) * nearScale
        : cv < cBand.lo ? gBand.lo - (cBand.lo - cv) * farScale
          : gBand.lo + (cv - cBand.lo) * scale;
      depth[gi] = Math.min(1, Math.max(0, depth[gi] + (v - depth[gi]) * m));
    }
  }
}

/** Letterbox karesinden iç dikdörtgeni kopyalar (cropDepth ile aynı iş, ayrı
 *  ad — cropDepth üstteki akışta kullanılıyor, imza karışmasın). */
function cropDepth2(
  data: Float32Array,
  square: number,
  rect: { x: number; y: number; w: number; h: number },
): Float32Array {
  const out = new Float32Array(rect.w * rect.h);
  for (let j = 0; j < rect.h; j++) {
    const s = (j + rect.y) * square + rect.x;
    out.set(data.subarray(s, s + rect.w), j * rect.w);
  }
  return out;
}

function toCanvas(source: HTMLCanvasElement | HTMLImageElement): HTMLCanvasElement {
  if (source instanceof HTMLCanvasElement) return source;
  const canvas = document.createElement('canvas');
  canvas.width = source.naturalWidth;
  canvas.height = source.naturalHeight;
  canvas.getContext('2d', { willReadFrequently: true })!.drawImage(source, 0, 0);
  return canvas;
}

/**
 * Draws the source onto a `size`x`size` canvas, aspect preserved and centered.
 * Padding uses the image's average color (from a 16x16 thumbnail) instead of
 * black: the model treats uniform fills as "unknown area", so we want it to be
 * as close to the photo's own tone as possible. The padded frame is cropped
 * away after inference, so it never reaches the depth map.
 */
function letterboxCanvas(
  source: HTMLCanvasElement | HTMLImageElement,
  size: number,
): { canvas: HTMLCanvasElement; x: number; y: number; w: number; h: number } {
  const src = toCanvas(source);
  const scale = Math.min(size / src.width, size / src.height);
  const w = Math.max(1, Math.round(src.width * scale));
  const h = Math.max(1, Math.round(src.height * scale));
  const x = Math.floor((size - w) / 2);
  const y = Math.floor((size - h) / 2);

  const thumb = document.createElement('canvas');
  thumb.width = 16;
  thumb.height = 16;
  const tctx = thumb.getContext('2d', { willReadFrequently: true })!;
  tctx.drawImage(src, 0, 0, 16, 16);
  const tdata = tctx.getImageData(0, 0, 16, 16).data;
  let r = 0;
  let g = 0;
  let b = 0;
  for (let i = 0; i < tdata.length; i += 4) {
    r += tdata[i];
    g += tdata[i + 1];
    b += tdata[i + 2];
  }
  const n = tdata.length / 4;

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = `rgb(${Math.round(r / n)},${Math.round(g / n)},${Math.round(b / n)})`;
  ctx.fillRect(0, 0, size, size);
  drawReduced(ctx, src, src.width, src.height, w, h, x, y);
  return { canvas, x, y, w, h };
}

/** Copies the letterbox frame out of the square output. Rows stay top-first. */
function cropDepth(
  data: Float32Array,
  square: number,
  rect: { x: number; y: number; w: number; h: number },
): Float32Array {
  const out = new Float32Array(rect.w * rect.h);
  for (let j = 0; j < rect.h; j++) {
    const rowStart = (j + rect.y) * square + rect.x;
    out.set(data.subarray(rowStart, rowStart + rect.w), j * rect.w);
  }
  return out;
}

/**
 * Min-max normalization with an optional percentile trim (histogram based,
 * no sort). Depth models emit a few outlier logits (usually far-field noise);
 * without trimming they compress the whole 0..1 range and flatten foreground
 * detail.
 */
/**
 * Yüzdelik kırpmalı min/max SINIRLARI (256 kovalı histogram, sıralama yok).
 *
 * `normalizeDepth`ten AYRI durur çünkü canlı video yolu sınırların KENDİSİNE
 * ihtiyaç duyar: uçları kareler arasında EMA ile taşıyıp öyle eşlemek istiyor.
 * Önce normalize edip sonra EMA uygulamak İŞE YARAMAZ — normalize edilmiş her
 * kare zaten 0..1'dir, EMA sabit uçları görür ve hiçbir şey yapmaz (bu hata
 * bir kez yapıldı ve `verify-live-depth [15]` ile yakalandı).
 */
export function trimmedRange(data: Float32Array, pct: number): { lo: number; hi: number } {
  let mn = Infinity;
  let mx = -Infinity;
  for (const v of data) {
    if (v < mn) mn = v;
    if (v > mx) mx = v;
  }
  const span = mx - mn || 1;
  let lo = mn;
  let hi = mx;
  if (pct > 0) {
    const bins = new Float64Array(256);
    for (const v of data) {
      const b = Math.min(255, Math.max(0, Math.floor(((v - mn) / span) * 256)));
      bins[b]++;
    }
    const limit = (data.length * pct) / 100;
    let acc = 0;
    for (let i = 0; i < 256 && acc < limit; i++) {
      acc += bins[i];
      lo = mn + (i / 256) * span;
    }
    acc = 0;
    for (let i = 255; i >= 0 && acc < limit; i--) {
      acc += bins[i];
      hi = mn + ((i + 1) / 256) * span;
    }
  }
  return { lo, hi };
}

/**
 * `foldNear` (photos): the nearest part of a still, a hand or a knee, is a surface, and clipping made it a flat
 * plate. It is folded into the last tenth instead. The scale stays the trimmed one: a few pixels that the model
 * puts far too near would otherwise flatten everything else (DA3: half the depth of a portrait).
 */
export function normalizeDepth(data: Float32Array, pct: number, foldNear = false): Float32Array {
  const { lo, hi } = trimmedRange(data, pct);
  const s = hi - lo || 1;
  const out = new Float32Array(data.length);
  for (let i = 0; i < data.length; i++) {
    const v = (data[i] - lo) / s;
    out[i] = foldNear && v > 0.5 ? photoStretchKnee(v) : Math.min(1, Math.max(0, v));
  }
  return out;
}

// ---------------------------------------------------------------------------
// RGB-directed depth detailing. The depth model smooths facial detail; the
// source image's luminance high frequency brings it back, masked to the
// foreground only so the background keeps its flat structure.
// ---------------------------------------------------------------------------

export const DETAIL_STRENGTH_DEFAULT = 0.25;
const DETAIL_BLUR_RADIUS = 3;
// Düşük eşik: gölgeli/koyu yüz bölgeleri (göz çukuru, çene altı, siyah saç)
// da detay/stretch/sobel maskesine girer — yüzey deliği üretmezler.
const DETAIL_MASK_NEAR = 0.15;
const DETAIL_MASK_FAR = 0.8;

/** Grayscale luminance of a canvas: Y = 0.299R + 0.587G + 0.114B (0..1). */
function luminanceOf(canvas: HTMLCanvasElement): Float32Array {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const out = new Float32Array(canvas.width * canvas.height);
  for (let i = 0; i < px.length; i += 4) {
    out[i / 4] = (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) / 255;
  }
  return out;
}

/** Distort path: scale the source to the model's square so the luminance
 *  space matches the depth output pixel-for-pixel. */
function scaleCanvasTo(source: HTMLCanvasElement, size: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  drawReduced(canvas.getContext('2d', { willReadFrequently: true })!, source, source.width, source.height, size, size);
  return canvas;
}

/**
 * D_final = D + λ · (Y − Blur(Y)) · Mask_fg. Applied in-place on the
 * normalized depth; output stays in 0..1 (contract).
 */
export function applyDetail(
  depth: Float32Array,
  lum: Float32Array,
  w: number,
  h: number,
  lambda: number,
) {
  const blur = boxBlur(lum, w, h, DETAIL_BLUR_RADIUS);
  for (let i = 0; i < depth.length; i++) {
    const highFreq = lum[i] - blur[i];
    const mask = smoothstep(DETAIL_MASK_NEAR, DETAIL_MASK_FAR, depth[i]);
    depth[i] = Math.min(1, Math.max(0, depth[i] + lambda * highFreq * mask));
  }
}

/** Separable box blur (x pass then y pass); keeps the kernel small. */
function boxBlur(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const k = radius * 2 + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let dx = -radius; dx <= radius; dx++) {
        s += src[row + Math.min(w - 1, Math.max(0, x + dx))];
      }
      tmp[row + x] = s / k;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        s += tmp[Math.min(h - 1, Math.max(0, y + dy)) * w + x];
      }
      out[y * w + x] = s / k;
    }
  }
  return out;
}

/** GLSL-style smoothstep: 0 below e0, 1 above e1, smooth Hermite between. */
function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

// ---------------------------------------------------------------------------
// Yüz detay aşamaları (ROI stretch + Sobel mikro kabartma). Depth Anything
// ön planı dar bir aralığa sıkıştırır; bu iki aşama yüz bölgesindeki mikro
// derinlik farklarını görünür yapar. Sıra: normalize → detay (λ) → stretch
// → sobel → eğim sınırlayıcı; böylece Sobel rölyefi stretch'in yeniden
// dağıtımından etkilenmez, sınırlayıcı da hepsinin sonucunu görür.
// ---------------------------------------------------------------------------

const FOREGROUND_STRETCH_DEFAULT = true;
/**
 * Fotoğraf germesinin kazanç tavanı (doğrusal, raf yok). Kazanç öznenin İÇİNDEN (maske ≥ 0,5)
 * ölçülür; 2026-11-17 öncesi yumuşak kenarı da sayan aralık kazancı ~1'e düşürüyor, gövde
 * yandan levha kalıyordu (ölçüm: CHANGELOG 2026-11-17). 3: ayna selfie gövde kalınlık/genişlik
 * 0,21 → 0,49; portreler zaten doygun, ~değişmez.
 */
const PHOTO_STRETCH_MAX_GAIN = 3;
/** Kazanç aralığı yalnız bu maske değerinin üstündeki (öznenin içi) piksellerden ölçülür. */
const PHOTO_STRETCH_CORE_MASK = 0.5;
/** Kazanç aralığı için öznenin içinde iki uçtan kesilen pay. */
const PHOTO_STRETCH_TRIM = 0.02;
/** Yumuşak dirsek genişliği: [0,1] sınırına bu kadar yaklaşan değerler sıkıştırılmaya başlar. */
const PHOTO_STRETCH_KNEE = 0.1;

/** [0,1] dışına taşan doğrusal değeri sınır içine sıralı ve sürekli türevle katlar (sert kırpma rafı yok). */
function photoStretchKnee(y: number): number {
  const k = PHOTO_STRETCH_KNEE;
  if (y > 1 - k) return 1 - k + k * (1 - Math.exp(-(y - (1 - k)) / k));
  if (y < k) return k - k * (1 - Math.exp(-(k - y) / k));
  return y;
}
export const SOBEL_RELIEF_DEFAULT = 0.02;
/** Stretch hedef aralığı: tam [0,1]'e açmak arka planla çakışırdı. */
const STRETCH_LO = 0.1;
const STRETCH_HI = 0.95;
/**
 * Kırpılmış kuyrukların yumuşak sıkıştırma genişliği (`t` uzayında).
 * Büyük değer kuyruğu daha uzun tutar; çıktı yine kesin olarak 0..1'de kalır.
 */
const STRETCH_TAIL_KNEE = 0.5;
/** Yumuşatma eşiği: ön plan maskesi bu değerin ALTINDAYSa stretch kapsamı dışı. */
const STRETCH_MASK_LO = 0.1;
/**
 * GÜN E (bulgu 8) — stretch aralık taramasında histogram kırpma yüzdesi (her
 * iki uçtan). Ölçümle seçildi; gerekçe ve tarama tablosu
 * `applyForegroundStretch` docstring'inde. `normalizeDepth` sahne geneli için
 * %1 kullanır — maske içi kuyruk (sızan duvar + uç uzuvlar) çok daha ağır
 * olduğundan burada daha geniş kırpma gerekir.
 */
const STRETCH_TRIM_PCT = 10;

/**
 * Near-tail skew clamp for the photo-path stretch range.
 *
 * Why: Depth Anything outputs relative disparity, which grows steeply as
 * something approaches the lens. When a limb reaching toward the camera covers
 * more than STRETCH_TRIM_PCT of the subject mask, the trimmed upper bound (p90)
 * lands inside that limb and the face/torso keep only ~3% of the 0..1 range —
 * they read flat in 3D. Measured on real photos (skin-relief investigation,
 * 2026-09-25), skew = (p90 − p50) / (p50 − p10) of the stretch input:
 *
 *   positives (limb toward camera)    4cb24ad8… 7.36 · 66fe3981… 3.38 (fp16 3.08)
 *   negatives (known-good corpus)     özüm 1.43 · karina 0.87 · mirror 0.81
 *                                     bust 0.62 · d93ef671… 0.70
 *
 * A single subject gives a roughly symmetric spread (≤ 1.43 observed); a
 * separate near lobe gives a long near tail. When skew exceeds this value the
 * upper bound is capped at p50 + NEAR_TAIL_MAX_SKEW·(p50 − p10), i.e. the skew
 * itself is clamped. Clamping (instead of switching to a fixed tighter bound)
 * keeps the mapping continuous across the threshold: a photo just above it
 * changes only slightly. The limb stays in front, but its own shape is
 * compressed into the soft upper tail of `foregroundStretchTarget` — an
 * accepted product trade-off (face/body relief matters more for a portrait).
 */
export const NEAR_TAIL_MAX_SKEW = 2;

/**
 * Yüzdelik bandın içini aynen doğrusal bırakır. Dışarıdaki değerleri ise
 * STRETCH_LO→0 ve STRETCH_HI→1 boşluklarına üstel olarak sıkıştırır; böylece
 * aykırı pikseller sıralarını korur ama ortak bir düzleme kelepçelenmez.
 */
function foregroundStretchTarget(t: number): number {
  if (t < 0) return STRETCH_LO * Math.exp(t / STRETCH_TAIL_KNEE);
  if (t > 1) {
    return STRETCH_HI +
      (1 - STRETCH_HI) * (1 - Math.exp(-(t - 1) / STRETCH_TAIL_KNEE));
  }
  return STRETCH_LO + (STRETCH_HI - STRETCH_LO) * t;
}

const DEPTH_SMOOTHING_DEFAULT = true;
const SMOOTH_SIGMA_S = 1.2;
const SMOOTH_SIGMA_R = 0.02;

/**
 * Dikey dilimlenme yumuşatması (hafif bilateral, ayrılabilir: yatay + dikey
 * geçiş). Uzamsal çekirdek Gauss; derinlik farkı ağırlığı da Gauss —
 * |ΔD| ≫ σ_r olan gerçek kenarlar (yüz/beden sınırı) korunurken modelin
 * bant içi sert adımları yayılır. Küçük kernel + küçük σ_r: Sobel mikro
 * kabartmanın yüksek frekanslı yüz detayları ezilmez. In-place, 0..1
 * sözleşmesinde kalır.
 */
export function smoothDepthSteps(depth: Float32Array, w: number, h: number) {
  // Taps -1, 0, +1 (radius 1). The range weight of a neighbour pair is
  // symmetric ((a-b)^2 === (b-a)^2 exactly), so each pair's exp is computed ONCE
  // and shared by both pixels; the centre tap is exp(-0) = 1 and a clamped edge
  // tap reads the centre itself (weight g). Every sum keeps the old order
  // (-1, 0, +1) and arithmetic: bit-identical (verify-depth-cycle-parity), ~1/3
  // of the exp calls. Runs on every live video frame.
  const gl = Math.exp(-(-1 * -1) / (2 * SMOOTH_SIGMA_S * SMOOTH_SIGMA_S));
  const g0 = Math.exp(-(0 * 0) / (2 * SMOOTH_SIGMA_S * SMOOTH_SIGMA_S));
  const gr = Math.exp(-(1 * 1) / (2 * SMOOTH_SIGMA_S * SMOOTH_SIGMA_S));
  const rw0 = g0 * Math.exp(-0);
  const k = 2 * SMOOTH_SIGMA_R * SMOOTH_SIGMA_R;
  const tmp = new Float32Array(depth.length);
  // yatay geçiş → tmp (kenarlar kelepçeli)
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let eLeft = 1; // exp term of the (x-1, x) pair; exp(-0) at the clamped edge
    for (let x = 0; x < w; x++) {
      const c = depth[row + x];
      const vl = x > 0 ? depth[row + x - 1] : c;
      const vr = x < w - 1 ? depth[row + x + 1] : c;
      const eRight = x < w - 1 ? Math.exp(-((vr - c) * (vr - c)) / k) : 1;
      const rwl = gl * eLeft;
      const rwr = gr * eRight;
      let s = 0;
      let ws = 0;
      s += vl * rwl; ws += rwl;
      s += c * rw0; ws += rw0;
      s += vr * rwr; ws += rwr;
      tmp[row + x] = ws > 0 ? s / ws : c;
      eLeft = eRight;
    }
  }
  // dikey geçiş → depth (kenarlar kelepçeli), satır satır: eUp/eDown hold the
  // exp terms of the (y-1, y) and (y, y+1) pairs for the whole row.
  let eUp = new Float64Array(w).fill(1);
  let eDown = new Float64Array(w);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    const up = y > 0 ? row - w : row;
    const down = y < h - 1 ? row + w : row;
    for (let x = 0; x < w; x++) {
      const c = tmp[row + x];
      const vd = tmp[down + x];
      eDown[x] = y < h - 1 ? Math.exp(-((vd - c) * (vd - c)) / k) : 1;
    }
    for (let x = 0; x < w; x++) {
      const c = tmp[row + x];
      const vu = tmp[up + x];
      const vd = tmp[down + x];
      const rwu = gl * eUp[x];
      const rwd = gr * eDown[x];
      let s = 0;
      let ws = 0;
      s += vu * rwu; ws += rwu;
      s += c * rw0; ws += rw0;
      s += vd * rwd; ws += rwd;
      depth[row + x] = ws > 0 ? s / ws : c;
    }
    const swap = eUp;
    eUp = eDown;
    eDown = swap;
  }
}

// ---------------------------------------------------------------------------

/** Ön plan maskesi: w_fg = smoothstep(0.15, 0.8, D) — detay maskesiyle aynı. */
export function foregroundMask(depth: Float32Array, w: number, h: number): Float32Array {
  const out = new Float32Array(depth.length);
  for (let i = 0; i < depth.length; i++) {
    out[i] = smoothstep(DETAIL_MASK_NEAR, DETAIL_MASK_FAR, depth[i]);
  }
  return out;
}

/** Distance (px) a mask pixel must keep from every sub-0.5 pixel to count as
 *  true interior, and the blur radius that eases the filled region in. */
const SOFT_INTERIOR_RADIUS = 6;
const SOFT_INTERIOR_BLUR = 3;

/**
 * Blend weight for the stretch/sobel stages from a real subject mask:
 * `max(m, blur(interior))`, where interior = every pixel within
 * SOFT_INTERIOR_RADIUS (square window, off-image counts as outside) is >= 0.5.
 *
 * Why: `applyForegroundStretch` blends `depth + (stretched - depth) * m`. The
 * soft ramp is meant for the silhouette edge, but segmentation can also be
 * unsure INSIDE the subject. Measured on d93ef671…jpg (wet, glossy skin, rolled
 * head): IS-Net gave the bare face 0.51-0.65 while the hair/hood frame was
 * ~1.0. The face centre got ~55% of a ~+0.4 lift and the frame 100%, so the
 * mask's dip was stamped onto depth as a ~0.15 bowl, larger than the model's
 * own face relief (IQR 0.031). The inner face flipped from convex (+9.2e-3) to
 * concave (-9.1e-3) exactly at the stretch; every other stage kept the sign.
 *
 * Only the interior is filled. Pixels < 0.5 are never raised (the blur of the
 * interior cannot reach them: interior sits >= RADIUS px from any of them and
 * RADIUS > BLUR), so the silhouette set, the limiter's >= 0.5 regions and the
 * stretch range scan (mask >= STRETCH_MASK_LO) are unchanged. That also keeps
 * the near-tail skew gate's decision identical. A confident mask (~1 inside,
 * narrow feather) comes back unchanged.
 *
 * A full horizontal run followed by a full vertical run proves the whole
 * square is inside. Both counters advance in row order, without a transpose.
 */
export function fillSoftMaskInterior(mask: Float32Array, w: number, h: number): Float32Array {
  const r = SOFT_INTERIOR_RADIUS, side = 2 * r + 1;
  if (w < side || h < side) return mask.slice();
  const columns = new Uint32Array(w);
  const interior = new Uint8Array(mask.length);
  for (let y = 0; y < h; y++) {
    let run = 0;
    for (let x = 0; x < w; x++) {
      run = mask[y*w+x] >= 0.5 ? run + 1 : 0;
      columns[x] = run >= side ? columns[x] + 1 : 0;
      if (columns[x] >= side) interior[(y-r)*w+x-r] = 1;
    }
  }

  // Erosion leaves a zero border wider than the blur. Sliding sums therefore
  // need no edge replication. Keep the original float32 rounding between axes.
  const b = SOFT_INTERIOR_BLUR, k = 2*b + 1;
  const rows = new Float32Array(mask.length);
  const out = mask.slice();
  for (let y = r; y < h-r; y++) {
    let sum = 0;
    for (let i = y*w; i < (y+1)*w; i++) {
      sum += interior[i];
      if (i >= y*w+k) sum -= interior[i-k];
      if (sum) rows[i-b] = sum/k;
    }
  }
  const sums = new Float64Array(w);
  for (let y = r; y < h-r+k-1; y++) {
    for (let x = r-b; x < w-r+b; x++) {
      const i = y*w+x;
      sums[x] += rows[i];
      if (y >= k) sums[x] -= rows[i-k*w];
      const j = i-b*w;
      out[j] = Math.max(mask[j], sums[x]/k);
    }
  }
  return out;
}

/**
 * Ön plan derinliğini [STRETCH_LO, STRETCH_HI]'e yeniden dağıtır. Tarama
 * yalnızca M ≥ 0.10 maskesi içinde yapılır; maskeli bölge tek ton ise
 * dokunulmaz. Maske ile yumuşak harman: maske = 1 tam genişletilir, maske = 0
 * hiç dokunulmaz — sınırda bıçak kesimi oluşmaz.
 *
 * GÜN E (bulgu 8) — ARALIK HAM MIN/MAX DEĞİL, YÜZDELİK KIRPMALIDIR.
 *
 * Ham min/max, maskenin UÇLARINA kilitlenir: RMBG maskesine sızan arka plan
 * yapısı (duvar paneli, kapı kasası, zemin) ve öznenin tek tük en yakın/en
 * uzak pikselleri aralığı ele geçirir. Sonuç: özne kütlesi bir bantta
 * SIKIŞIK kalır ve 3B'de ince levha gibi görünür (kullanıcı: "hiç derinlik
 * yok"). Ölçüm (gerçek fotoğraflar, 2026-08-14):
 *
 *   özüm.jpg → maske tek bileşen (%99.5, yani duvar kirlenmesi YOK) ama
 *              öznenin p25-p75'i yalnızca 0.135 iken min-max 0.844. Ham
 *              min/max ile stretch kazancı ≈ ×1.0 — ETKİSİZ.
 *   karina   → p25-p75 0.372 (özne kadrajı doldurduğu için dağılım geniş)
 *              → eski yolda da çalışıyordu; sorun bu yüzden yalnızca
 *              gövde/ayna karelerinde görünüyordu.
 *
 * ÖLÇÜM UYARISI (bu hata bir kez yapıldı): etkiyi "toplam z aralığı" ile
 * ölçmek YANILTIR — o değer min/max'a bağlı olduğu için her koşulda doygun
 * görünür. Doğru metrik öznenin KÜTLE yayılımıdır (z p10-p90). Kırpma
 * taraması (nokta bulutu z p10-p90):
 *
 *   pct:        0      5      10     20
 *   özüm      0.357  0.549  0.686  0.725
 *   karina    0.824  0.995  1.164  1.222
 *
 * `STRETCH_TRIM_PCT` = 10 ölçülen dizinin dizindeki dirsektir: özüm +%92,
 * karina +%41. `normalizeDepth` aynı tekniği (256 kovalı histogram, sıralama
 * yok) sahne geneli için %1 ile kullanır; maske içi kuyruk çok daha ağır
 * olduğu için burada daha geniş kırpma gerekir.
 *
 * Kırpma dışında kalan pikseller sert düzleme kelepçelenmez: alt kuyruk 0'a,
 * üst kuyruk 1'e yumuşak ve tekdüze yaklaşır. Böylece parlak/metalik bölgelerin
 * göreli sırası korunur, düz derinlik platosu oluşmaz ve 0..1 sözleşmesi
 * değişmez. `pct` = 0 ham min/max davranışına döner (kaçış kapısı, testler
 * kullanır).
 */
/**
 * Stretch aralığının KARELER ARASI taşıma katsayısı.
 *
 * SÜPÜRÜLDÜ (2026-08-30, `verify-stretch-zamansal` senaryosu: öznenin %20'si
 * tek karede öne geliyor, kıpırdamayan referans pikselin kayması ölçülüyor).
 * Taşımasız kayma 0.2937:
 *
 *   α      tek-kare kayma   sönüm    30 kare sonra kalan hata
 *   0.15   0.1002           2.93×    0.0009
 *   0.12   0.0839           3.50×    0.0025
 *   0.10   0.0722           4.07×    0.0049
 *   0.08   0.0597           4.92×    0.0095   ← seçilen
 *   0.06   0.0463           6.34×    0.0187
 *   0.05   0.0393           7.48×    0.0266
 *   0.04   0.0320           9.18×    0.0384
 *
 * TAKAS: küçük α sıçramayı daha çok söndürür ama KALICI değişimi daha yavaş
 * izler. Seçim kuralı — kalıcı değişimin 30 kare sonraki kalan hatası 0..1
 * aralığının %1'ini AŞMASIN (canlı yol 3.5–9 Hz, yani 30 kare ≈ 3–9 sn;
 * bunun üstünde gecikme gözle "geriden geliyor" olarak okunur). Bu koşulu
 * sağlayan en güçlü sönüm α = 0.08.
 *
 * `liveDepth.ts` · `LIVE_RANGE_ALPHA` = 0.15 ile BİLEREK farklıdır: o GLOBAL
 * uçları taşıyor ve orada sıçrama kaynağı sahnenin tamamı; burada sıçramayı
 * öznenin kendi içindeki tek bir uzuv üretiyor ve etkisi tüm özneye
 * yayıldığı için daha sıkı sönüm gerekiyor.
 */
export const STRETCH_RANGE_ALPHA = 0.08;

/** `applyForegroundStretch`'in kareler arası taşıdığı ön plan uçları. */
export interface StretchAraligi {
  lo: number | null;
  hi: number | null;
  /** Taşıma katsayısı — verilmezse `STRETCH_RANGE_ALPHA`. */
  alpha?: number;
}

/** Temiz stretch aralığı durumu — kaynak değişiminde yenisi kurulur. */
export function yeniStretchAraligi(alpha?: number): StretchAraligi {
  return { lo: null, hi: null, alpha };
}

/**
 * ── ZAMANSAL KARARLILIK (2026-08-30, ÖNCEKİ DAVRANIŞ DEĞİŞTİ) ──────────────
 *
 * `lo`/`hi` ESKİDEN her çağrıda yalnız o karenin maskeli piksellerinden
 * hesaplanıyordu. Canlı yolda bu, "bulut nefes alıyor" kusurunun ikinci ve
 * BAĞIMSIZ kaynağıydı: öznenin kendi min/max'ı değiştiği anda (el öne gelir,
 * kafa döner, maske birkaç piksel kayar) TÜM öznenin z eşlemesi yeniden
 * ölçekleniyordu. `kararliNormalize` global uçları EMA ile taşıyor ve
 * `zamansalYumusat` alanı yumuşatıyor, ama stretch İKİSİNDEN DE SONRA
 * çalıştığı için temporal filtre onu sönümleyemiyordu.
 *
 * `durum` verilirse uçlar `STRETCH_RANGE_ALPHA` ile taşınır. `photoMaxGain`
 * verilmezse eski eğri korunur. Fotoğraf tek karede sınırlı, doğrusal kazanç
 * kullanır; canlı yolun kareler arası taşıması değişmez.
 */
export function applyForegroundStretch(
  depth: Float32Array,
  mask: Float32Array,
  w: number,
  h: number,
  pct = STRETCH_TRIM_PCT,
  durum?: StretchAraligi,
  /** Photo path only: clamp a near-limb tail (see NEAR_TAIL_MAX_SKEW). Off by
   *  default so the live path (range carried across frames) is untouched. */
  nearTailClamp = false,
  /** Yalnız fotoğraf: tüm özne aralığına doğrusal, sınırlı kazanç. */
  photoMaxGain?: number,
) {
  let mn = Infinity;
  let mx = -Infinity;
  let count = 0;
  for (let i = 0; i < depth.length; i++) {
    if (mask[i] >= STRETCH_MASK_LO) {
      if (depth[i] < mn) mn = depth[i];
      if (depth[i] > mx) mx = depth[i];
      count++;
    }
  }
  if (count === 0) return;
  const rawSpan = mx - mn;
  if (photoMaxGain !== undefined) {
    // Aralık öznenin içinden (maske ≥ 0,5) ve uçlardan %2 kesilerek: yumuşak kenar ve uç pikseller
    // (maskeye sızmış arka plan, öne uzanan el) aralığı şişirip kazancı ~1'e düşürüyordu.
    // Kesilen uçlar kırpılmaz: aşağıdaki yumuşak dirsek onları sıralı biçimde sıkıştırır (raf yok).
    const ic: number[] = [];
    for (let i = 0; i < depth.length; i++) if (mask[i] >= PHOTO_STRETCH_CORE_MASK) ic.push(depth[i]);
    let cmn = mn, cmx = mx;
    if (ic.length) {
      ic.sort((x, y) => x - y);
      cmn = ic[Math.floor(PHOTO_STRETCH_TRIM * (ic.length - 1))];
      cmx = ic[Math.ceil((1 - PHOTO_STRETCH_TRIM) * (ic.length - 1))];
    }
    const span = cmx - cmn;
    if (!(span > 1e-4)) return;
    const gain = Math.min(Math.max(1, photoMaxGain), 1 / span);
    const halfSpan = span * gain / 2;
    const midpoint = (cmn + cmx) / 2;
    const center = Math.max(halfSpan, Math.min(1 - halfSpan, midpoint));
    for (let i = 0; i < depth.length; i++) {
      const m = mask[i];
      if (m <= 0.001) continue;
      const target = photoStretchKnee(center + (depth[i] - midpoint) * gain);
      depth[i] += (target - depth[i]) * m;
    }
    return;
  }
  let lo = mn;
  let hi = mx;
  if (pct > 0 && rawSpan > 1e-4) {
    const bins = new Float64Array(256);
    for (let i = 0; i < depth.length; i++) {
      if (mask[i] < STRETCH_MASK_LO) continue;
      bins[Math.min(255, Math.max(0, Math.floor(((depth[i] - mn) / rawSpan) * 256)))]++;
    }
    const limit = (count * pct) / 100;
    let acc = 0;
    for (let i = 0; i < 256 && acc < limit; i++) {
      acc += bins[i];
      lo = mn + (i / 256) * rawSpan;
    }
    acc = 0;
    for (let i = 255; i >= 0 && acc < limit; i--) {
      acc += bins[i];
      hi = mn + ((i + 1) / 256) * rawSpan;
    }
    if (nearTailClamp) {
      // Median from the same histogram (bin centre), then clamp the skew.
      let mid = lo;
      acc = 0;
      for (let i = 0; i < 256; i++) {
        acc += bins[i];
        if (acc >= count / 2) {
          mid = mn + ((i + 0.5) / 256) * rawSpan;
          break;
        }
      }
      const far = mid - lo;
      if (far > 0 && hi - mid > NEAR_TAIL_MAX_SKEW * far) hi = mid + NEAR_TAIL_MAX_SKEW * far;
    }
  }
  // Kareler arası taşıma: bu karenin uçları HEDEFTİR, uygulanan uçlar EMA ile
  // ona yaklaşır. İlk karede taşıma yoktur (miras yok) — `verify-stretch-zamansal [5]`.
  if (durum) {
    const a = durum.alpha ?? STRETCH_RANGE_ALPHA;
    durum.lo = durum.lo === null ? lo : durum.lo + a * (lo - durum.lo);
    durum.hi = durum.hi === null ? hi : durum.hi + a * (hi - durum.hi);
    lo = durum.lo;
    hi = durum.hi;
  }
  const span = hi - lo;
  if (!(span > 1e-4)) return; // ön plan tek ton → genişletilecek bir şey yok
  for (let i = 0; i < depth.length; i++) {
    const m = mask[i];
    if (m > 0.001) {
      const t = (depth[i] - lo) / span;
      const stretched = foregroundStretchTarget(t);
      depth[i] = depth[i] + (stretched - depth[i]) * m;
    }
  }
}

// ---------------------------------------------------------------------------
// TEK YÖNLÜ EĞİM SINIRLAYICI (fotoğraf yolu, en son aşama).
//
// Model, saç/kafa üstünde komşusundan KOPUK yüksek değerler üretebiliyor
// (Depth Anything ince yapıda tek piksellik sıçrama bırakır); o kütle 3B'de
// dışarı fırlıyor. Çözüm klasik: komşularını maxStep'ten fazla aşan piksel
// geri çekilir. TEK YÖNLÜDÜR — çukur ÖNE çekilmez, yalnızca tepe düşürülür;
// çift yönlü olsaydı gerçek çukurları (göz, çene altı) doldurup yüzü
// düzleştirirdi.
// ---------------------------------------------------------------------------

/** Piksel başına izin verilen maksimum derinlik artışı (0..1 depth birimi). */
export const MAX_SLOPE_PER_PX = 0.02;
/** 5×5 dış halkasındaki 8 yön: 3×3 aykırı tepeyi geniş yüzeyden ayırır. */
const SLOPE_NEIGHBOR_RADIUS = 2;
const OPPOSITE_DIRS = [[1, 0], [0, 1], [1, 1], [1, -1]] as const;

/**
 * Bir piksel ancak iki piksel uzaktaki geçerli 8 yön örneğinin YARIDAN
 * FAZLASINI `maxStep`ten çok aşıyorsa yalıtık tepe sayılır. Tavan, bu düşük
 * komşuların en düşüğünden türetilir ve `passes` kez tekrarlanır (her geçiş
 * bir öncekinin ÇIKTISINDAN okur: geniş bir sıçrama kütlesi katman katman
 * küçülür).
 *
 * Çoğunluk koşulu gerçek iç oklüzyon sınırını ayırt eder: saç→yüz veya
 * kol→gövde basamağının yüksek tarafında düşük komşular yalnızca sınırın tek
 * tarafındadır ve çoğunluk oluşturmaz. Eski `min(4-komşu)` kuralı tek düşük
 * komşuyu yeterli sayıp bu sınırı her geçişte bir piksel içeri aşındırıyordu.
 *
 * `mask` verilirse sınırlama YALNIZCA mask ≥ 0.5 piksellerinde uygulanır ve
 * yalnızca maske İÇİNDEKİ komşular hesaba katılır: siluet sınırındaki GERÇEK
 * sıçrama (özne ↔ arka plan) korunur, aksi halde limitleyici öznenin dış
 * konturunu geçiş başına 1 piksel içeri doğru aşındırırdı.
 *
 * Girdiyi değiştirmez; yeni Float32Array döner (0..1 sözleşmesi korunur —
 * min() yalnızca aşağı çeker, alt sınır komşunun kendi değeridir).
 *
 * `oppositePairs` (yalnız fotoğrafın maske içi geçişi): çoğunluk yerine KARŞIT ÇİFT
 * kuralı — piksel, 4 karşıt komşu çiftinin (yatay, dikey, iki çapraz) çoğunluğunda
 * İKİ taraftan da alçaksa tepedir; önce 2 px, sonra 1 px aralıkla bakılır. Yarıçap 2'deki
 * 8 örnekte dışbükey bir plato köşesi ile 3×3 tepe kümesinin köşesi aynı görünür; çoğunluk
 * kuralı ikisini de kırpar. Maskenin yumuşak saçağı arka plan derinliği taşıdığında bu,
 * uzak yanak/çene kenarını geçiş başına içeri yiyordu (AESPA-KARINA-5: sağ baş bölgesinde
 * 0.2'den fazla düşen 474 piksel; scripts/verify-photo-depth-edges.mjs). Tek tepe,
 * küme ve 1 px sırt yine kırpılır. Video yolu varsayılan (çoğunluk) kuralda kalır.
 */
export function limitDepthSlope(
  depth: Float32Array,
  width: number,
  height: number,
  mask: Float32Array | null,
  maxStep = MAX_SLOPE_PER_PX,
  passes = 4,
  oppositePairs = false,
): Float32Array {
  if (!oppositePairs) return limitDepthSlopeMajority(depth, width, height, mask, maxStep, passes);
  let src = depth.slice();
  let dst = new Float32Array(depth.length);
  const R = SLOPE_NEIGHBOR_RADIUS;
  for (let p = 0; p < passes; p++) {
    dst.set(src);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        if (mask && mask[i] < 0.5) continue;
        const current = src[i];
        // Önce 2 px (geniş tepe), sonra 1 px (bir önceki geçişin kırptığı kümenin köşeleri).
        for (const r of [R, 1]) {
          let pairs = 0, lowPairs = 0, lowest = Infinity;
          for (const [dx, dy] of OPPOSITE_DIRS) {
            const ax = x + dx * r, ay = y + dy * r, bx = x - dx * r, by = y - dy * r;
            if (ax < 0 || ax >= width || ay < 0 || ay >= height || bx < 0 || bx >= width || by < 0 || by >= height) continue;
            const a = ay * width + ax, b = by * width + bx;
            if (mask && (mask[a] < 0.5 || mask[b] < 0.5)) continue;
            pairs++;
            if (current > src[a] + maxStep && current > src[b] + maxStep) {
              lowPairs++;
              // Cap only as far back as BOTH sides support. One background
              // sample leaking through the feather must not carve a facial pit.
              lowest = Math.min(lowest, mask ? Math.max(src[a], src[b]) : Math.min(src[a], src[b]));
            }
          }
          if (lowPairs > pairs / 2) {
            dst[i] = lowest + maxStep;
            break;
          }
        }
      }
    }
    const swap = src;
    src = dst;
    dst = swap;
  }
  return src;
}

/**
 * Majority rule of `limitDepthSlope`. A pass can only change a pixel whose own value or one of
 * its 8 neighbours changed in the pass before, so passes 2..n visit just those: same reads, same
 * order-free count/min, bit-identical output (verify-depth-cycle-parity). Runs on every live frame.
 */
function limitDepthSlopeMajority(
  depth: Float32Array, width: number, height: number, mask: Float32Array | null, maxStep: number, passes: number,
): Float32Array {
  const out = depth.slice();
  if (passes < 1) return out;
  const R = SLOPE_NEIGHBOR_RADIUS;
  const off = [-R * width - R, -R * width, -R * width + R, -R, R, R * width - R, R * width, R * width + R];
  /** Cap for pixel i, or NaN when it keeps its value. */
  const capOf = (i: number): number => {
    if (mask && mask[i] < 0.5) return NaN;
    const current = out[i];
    const x = i % width, y = (i - x) / width;
    const inner = y >= R && y < height - R && x >= R && x < width - R;
    let lower = 0, other = 0, lowest = Infinity;
    for (let k = 0; k < 8; k++) {
      if (!inner) {
        const nx = x + (k === 0 || k === 3 || k === 5 ? -R : k === 1 || k === 6 ? 0 : R);
        const ny = y + (k < 3 ? -R : k < 5 ? 0 : R);
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      }
      const ni = i + off[k];
      if (mask && mask[ni] < 0.5) continue;
      const v = out[ni];
      if (current > v + maxStep) { lower++; if (v < lowest) lowest = v; }
      // At most 8 neighbours: four that are not lower rule out a strict majority.
      else if (++other === 4) return NaN;
    }
    if (lower <= other) return NaN;
    const cap = lowest + maxStep;
    return current > cap ? cap : NaN;
  };
  // Changes are collected first and written after the scan: every pass reads the previous one.
  let changed: number[] = [], caps: number[] = [];
  for (let y = 0; y < height; y++) {
    const inner = y >= R && y < height - R;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (inner && x >= R && x < width - R) {
        // Most pixels lie on a smooth surface: four neighbours that are not lower end the test.
        if (mask) { if (mask[i] < 0.5) continue; }
        else {
          const c = out[i];
          if (!(c > out[i + off[0]] + maxStep) && !(c > out[i + off[2]] + maxStep)
            && !(c > out[i + off[5]] + maxStep) && !(c > out[i + off[7]] + maxStep)) continue;
        }
      }
      const cap = capOf(i);
      if (cap === cap) { changed.push(i); caps.push(cap); }
    }
  }
  const seen = new Uint8Array(out.length);
  for (let p = 1; ; p++) {
    for (let k = 0; k < changed.length; k++) out[changed[k]] = caps[k];
    if (p >= passes || !changed.length) return out;
    const next: number[] = [];
    for (const i of changed) {
      const x = i % width, y = (i - x) / width;
      for (let dy = -R; dy <= R; dy += R) {
        if (y + dy < 0 || y + dy >= height) continue;
        for (let dx = -R; dx <= R; dx += R) {
          if (x + dx < 0 || x + dx >= width) continue;
          const j = i + dy * width + dx;
          if (!seen[j]) { seen[j] = 1; next.push(j); }
        }
      }
    }
    changed = []; caps = [];
    for (const j of next) {
      seen[j] = 0;
      const cap = capOf(j);
      if (cap === cap) { changed.push(j); caps.push(cap); }
    }
  }
}

/**
 * Z_disp = β · (lum − Blur(lum)) · Mask_fg. İŞARETLİ yüksek frekans: parlak
 * detay (ağız içi, kaş) +z'ye, koyu detay (göz çukuru, saç gölgesi) −z'ye.
 *
 * GÜN C (bu dosyanın video yolu, depth.ts:1100-1104) ve GÜN D (bu fonksiyon):
 * |Sobel| büyüklüğü her kenarda POZİTİF olduğu için her kenarı z'de sırt
 * (ridge) yapıyordu — saç çizgisi, kaş, burun gölgesi, çene hepsi öne
 * fırlıyor, yüz tel kafes gibi çıkıyordu. İşaretli form hem video yolunda
 * hem burada aynı ilkeyi kullanır.
 *
 * 0..1 sözleşmesi BURADA korunur (ekleme sonrası kırpma — bu aşama zincirin
 * son ekleyen aşamasıdır; sonraki kademe yalnızca aşağı çeker).
 */
export function applySobelRelief(
  depth: Float32Array,
  lum: Float32Array,
  mask: Float32Array,
  w: number,
  h: number,
  beta: number,
) {
  const low = boxBlur(lum, w, h, DETAIL_BLUR_RADIUS);
  for (let i = 0; i < depth.length; i++) {
    depth[i] = Math.min(1, Math.max(0, depth[i] + beta * (lum[i] - low[i]) * mask[i]));
  }
}

/** Sobel büyüklüğü |G| = √(Gx² + Gy²); clamp-to-edge sınır işlemi.
 *  `outPool` verilirse (video yolu) yazılacak buffer odur — alloc yok.
 *  Gün C: havuzlu/havuzsuz iki KOPYA gövde tek gövdeye indirildi. */
function sobelMagnitude(
  lum: Float32Array,
  w: number,
  h: number,
  outPool?: Float32Array | null,
): Float32Array {
  const out =
    outPool && outPool.length === lum.length ? outPool : new Float32Array(lum.length);
  for (let y = 0; y < h; y++) {
    const ym = Math.max(0, y - 1);
    const yp = Math.min(h - 1, y + 1);
    for (let x = 0; x < w; x++) {
      const xm = Math.max(0, x - 1);
      const xp = Math.min(w - 1, x + 1);
      const tl = lum[ym * w + xm];
      const t = lum[ym * w + x];
      const tr = lum[ym * w + xp];
      const l = lum[y * w + xm];
      const r = lum[y * w + xp];
      const bl = lum[yp * w + xm];
      const b = lum[yp * w + x];
      const br = lum[yp * w + xp];
      const gx = tr + 2 * r + br - (tl + 2 * l + bl);
      const gy = bl + 2 * b + br - (tl + 2 * t + tr);
      out[y * w + x] = Math.sqrt(gx * gx + gy * gy);
    }
  }
  return out;
}

/**
 * Kamera/video yolu (Gün 1 kararı): depth modeli YOK — parlaklık = yükseklik.
 * Aynı DepthResult sözleşmesi: 0..1, 0 = uzak (karanlık), 1 = yakın (parlak),
 * satır 0 = üst. Görsel modelden geçmediği için çıkarım süresi yok.
 *
 * GÜN 6 — Video 3D geliştirmesi (1 + 2):
 * - Yerel kontrast + ön plan vurgusu: luminance yalnızca global parlaklık
 *   yerine, merkezdeki özneyi yükseltir (yüz/nesne arka plandan ayrılır).
 * - Kenar kabartma (Sobel): yüz hatları 3D'de belirginleşir (fotoğraf
 *   yolundaki applySobelRelief ile aynı ilke, luminance üzerinde CPU).
 */
// Canlı kamerada saniyede ~10 kez çağrılır: her karede yeni canvas + yeni 2D
// context açmak yerine tek bir çizim yüzeyi yeniden kullanılır.
let scratchCanvas: HTMLCanvasElement | null = null;
let scratchCtx: CanvasRenderingContext2D | null = null;
// Luminance buffer'ı da aynı nedenle yeniden kullanılır: video yolunda her
// frame'de yeni Float32Array ayırmak çöp biriktirir, scratch değişmez.
let scratchData: Float32Array | null = null;
// GÜN 6 (opt): geçici işlem buffer'ları — her karede boxBlur/Sobel için yeni
// Float32Array ayırmak GC baskısı yaratır. Boyut değişince yeniden boyutlandırılır.
let scratchBlur: Float32Array | null = null;
let scratchMag: Float32Array | null = null;
/** Gün C: yumuşatılmış taban (low-pass) — işaretli detay bundan türetilir. */
let scratchLow: Float32Array | null = null;
/** Gün C: zamansal kararlı normalizasyonun EMA uçları (null = ilk kare). */
let lumLo: number | null = null;
let lumHi: number | null = null;

/** Havuz getir/boyutlandır — video yolunda kare başına alloc olmasın. */
function pool(buf: Float32Array | null, n: number): Float32Array {
  return buf && buf.length === n ? buf : new Float32Array(n);
}

/**
 * Luminance yolunun kare-arası durumunu sıfırlar (kaynak değişiminde çağrılır:
 * yeni video/kamera eski karenin EMA aralığını miras almasın).
 */
export function resetLuminanceState() {
  lumLo = null;
  lumHi = null;
}

/**
 * Görsel işleme oluşumunu yapılandıran seçenekler. Varsayılanlar flu haline
 * göre ayarlanır: video oynatıcı modu iyi görünmelidir, gerçek zamanlıdır.
 */
export interface LuminanceOptions {
  /**
   * Mikro rölyef gücü (β_video). GÜN C: artık |Sobel| DEĞİL, İŞARETLİ yüksek
   * frekans (raw − low-pass) ile çarpılır — fotoğraf yolundaki applyDetail ile
   * aynı ilke. |Sobel| her kenarda POZİTİF olduğu için her kenarı z'de sırt
   * (ridge) yapıyordu: yüz hatları kabartma değil tel kafes gibi çıkıyordu ve
   * arka plan detayı da öne fırlıyordu. Varsayılan 0.35.
   */
  edgeStrength?: number;
  /** Merkez/ön plan vurgusu (α_video): yüz bölgesini z'de yükseltir. Varsayılan 0.3. */
  centerBoost?: number;
  /** Ön plan vurgusunun uzamsal yarıçapı (0..1, normalize). Varsayılan 0.35. */
  centerRadius?: number;
  /** Yumuşatma yarıçapı (piksel) — yüksek frekanslı codec gürültüsünü bastırır. Varsayılan 1. */
  smoothingRadius?: number;
  /**
   * GÜN C — NETLİK (defocus) ipucu ağırlığı, 0..1. Parlaklık kötü bir derinlik
   * vekilidir (beyaz duvar öne fırlar, siyah saç dibe çöker). Videoda ise
   * neredeyse her zaman geçerli bir ipucu vardır: ÖZNE NET, arka plan flu.
   * Yerel gradyan enerjisi geniş yarıçapla yumuşatılıp ortalamasına
   * normalleştirilir (net bölge → 1, flu bölge → 0) ve z tabanı bununla
   * harmanlanır. 0 = kapalı (eski saf parlaklık davranışı). Varsayılan 0.55.
   */
  focusStrength?: number;
  /**
   * GÜN C — zamansal kararlı normalizasyon. Kare başına min/max ile
   * normalleştirmek, tek bir parlama/gölge sahnenin TAMAMININ z eşlemesini
   * kaydırdığı için bulutu nefes aldırıyordu (titreme kaynağı temporal lerp'in
   * arkasında kalıyordu). Uçlar EMA ile taşınır. Varsayılan açık.
   */
  stableRange?: boolean;
}

export function luminanceHeightMap(
  source: HTMLCanvasElement | HTMLVideoElement | HTMLImageElement,
  size = 256,
  opts: LuminanceOptions = {},
): DepthResult {
  let srcW: number;
  let srcH: number;
  if (source instanceof HTMLVideoElement) {
    srcW = source.videoWidth;
    srcH = source.videoHeight;
  } else if (source instanceof HTMLImageElement) {
    srcW = source.naturalWidth;
    srcH = source.naturalHeight;
  } else {
    srcW = source.width;
    srcH = source.height;
  }
  const height = Math.max(1, Math.round(size * (srcH / Math.max(1, srcW))));

  if (!scratchCanvas) {
    scratchCanvas = document.createElement('canvas');
    scratchCtx = scratchCanvas.getContext('2d', { willReadFrequently: true });
  }
  const canvas = scratchCanvas;
  const ctx = scratchCtx!;
  if (canvas.width !== size || canvas.height !== height) {
    canvas.width = size;
    canvas.height = height;
  }
  ctx.drawImage(source, 0, 0, size, height);

  const px = ctx.getImageData(0, 0, size, height).data;
  const n = size * height;
  // Çözünürlük değiştiyse EMA aralığı başka bir kareye aittir — sıfırla.
  if (scratchData && scratchData.length !== n) resetLuminanceState();
  scratchData = pool(scratchData, n);
  const data = scratchData;
  for (let i = 0; i < px.length; i += 4) {
    data[i / 4] = (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) / 255;
  }
  return heightMapFromLuminance(data, size, height, opts);
}

/** GÜN D/1 — video depth boru hattının canvas'sız çekirdeği. `lum` in-place
 *  işlenir (0..1 luminance, satır 0 = üst). `luminanceHeightMap` tarayıcıda
 *  piksel çıkarıp buraya çağırır; Node (eval harness, verify-eval) doğrudan
 *  çağırır — iki yol aynı hesabı kullanır, drift yok. */
export function heightMapFromLuminance(
  lum: Float32Array,
  size: number,
  height: number,
  opts: LuminanceOptions = {},
): DepthResult {
  const data = lum;
  const n = size * height;

  // GÜN 6/C — video 3D iyileştirmeleri (CPU'da, gerçek zamanlı):
  const edgeStrength = opts.edgeStrength ?? 0.35;
  const centerBoost = opts.centerBoost ?? 0.3;
  const centerRadius = opts.centerRadius ?? 0.35;
  const smoothingRadius = opts.smoothingRadius ?? 1;
  const focusStrength = opts.focusStrength ?? 0.55;
  const stableRange = opts.stableRange !== false;

  // NETLİK İPUCU (Gün C): HAM luminance'ın gradyan enerjisi → geniş yarıçaplı
  // yumuşatma → ortalamaya göre normalizasyon. Net (ön plan) bölge 1'e, flu
  // arka plan 0'a gider. Kare içi ortalamayla ölçeklendiği için parlaklık
  // değişimlerine karşı zamansal olarak kararlıdır.
  let focus: Float32Array | null = null;
  if (focusStrength > 0) {
    scratchMag = pool(scratchMag, n);
    focus = sobelMagnitude(data, size, height, scratchMag);
    boxBlurInPlace(focus, size, height, Math.max(2, Math.round(size / 24)));
    let sum = 0;
    for (let i = 0; i < n; i++) sum += focus[i];
    const scale = 1 / Math.max(1e-6, (2 * sum) / n);
    for (let i = 0; i < n; i++) focus[i] = Math.min(1, focus[i] * scale);
  }

  // Taban (low-pass) + İŞARETLİ detay: gürültü ölür, rölyef kalır.
  const low = (scratchLow = pool(scratchLow, n));
  low.set(data);
  if (smoothingRadius > 0) boxBlurInPlace(low, size, height, smoothingRadius);
  for (let i = 0; i < n; i++) {
    const base = focus ? low[i] * (1 - focusStrength) + focus[i] * focusStrength : low[i];
    data[i] = base + edgeStrength * (data[i] - low[i]);
  }

  if (centerBoost > 0) {
    // Merkeze radyal vurgu: yüz/gövde arka plandan ayrılsın. Ekranda merkeze
    // yakın piksel daha "yakın" (z yükselir); arka plan ayırt edici özelliği
    // görüntünün dışa dönük kenarlarında kalır.
    const cx = (size - 1) / 2;
    const cy = (height - 1) / 2;
    const rMax = Math.max(1, Math.min(cx, cy));
    const rad = Math.max(0.01, centerRadius);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < size; x++) {
        const dx = (x - cx) / rMax;
        const dy = (y - cy) / rMax;
        const d2 = dx * dx + dy * dy;
        const g = Math.exp(-(d2 / (2 * rad * rad)));
        data[y * size + x] += centerBoost * g;
      }
    }
  }
  // 0..1 sözleşmesi (normalize et — global boost/edge sonrası en/çok kayabilir).
  return {
    data: normalizeInPlace(data, stableRange),
    width: size,
    height,
  };
}

/**
 * In-place min-max normalize (0..1 sözleşmesi). `stable` iken uçlar kareler
 * arasında EMA ile taşınır: tek karelik parlama tüm sahnenin z eşlemesini
 * kaydırmaz (video titreme kaynağı). Boyut değişiminde/kaynak değişiminde
 * resetLuminanceState() ile sıfırlanır.
 */
const LUM_RANGE_ALPHA = 0.15;

function normalizeInPlace(data: Float32Array, stable: boolean): Float32Array {
  let mn = Infinity;
  let mx = -Infinity;
  for (const v of data) {
    if (v < mn) mn = v;
    if (v > mx) mx = v;
  }
  let lo = mn;
  let hi = mx;
  if (stable) {
    lumLo = lumLo === null ? mn : lumLo + LUM_RANGE_ALPHA * (mn - lumLo);
    lumHi = lumHi === null ? mx : lumHi + LUM_RANGE_ALPHA * (mx - lumHi);
    lo = lumLo;
    hi = lumHi;
  }
  const span = hi - lo || 1;
  for (let i = 0; i < data.length; i++) data[i] = Math.min(1, Math.max(0, (data[i] - lo) / span));
  return data;
}

/** In-place separable box blur (video yolunda temporal smoothing ile birlikte).
 *  GÜN C: takas buffer'ı modül havuzundan (scratchBlur) gelir — kare başına
 *  alloc yok. Eski parametreli hâli havuzu ASLA doldurmuyordu (yalnızca
 *  tmpPool !== tmp iken yazıyordu, tmpPool ilk çağrıda null'dı) — yani her
 *  karede yeni Float32Array ayrılıyordu. */
function boxBlurInPlace(
  src: Float32Array,
  w: number,
  h: number,
  radius: number,
): Float32Array {
  // tmp her iki geçişte de TAMAMEN yazılır — temizlemeye gerek yok.
  scratchBlur = pool(scratchBlur, src.length);
  const tmp = scratchBlur;
  const k = radius * 2 + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let dx = -radius; dx <= radius; dx++) {
        s += src[row + Math.min(w - 1, Math.max(0, x + dx))];
      }
      tmp[row + x] = s / k;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        s += tmp[Math.min(h - 1, Math.max(0, y + dy)) * w + x];
      }
      src[y * w + x] = s / k;
    }
  }
  return src;
}
