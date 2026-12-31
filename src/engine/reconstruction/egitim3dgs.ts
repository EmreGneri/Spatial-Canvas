// GERÇEK 3DGS EĞİTİMİ — splat.js (MIT, src/vendor/splat.js) sarmalayıcısı.
//
// Videodan: keskin kare seç → SfM (kamera pozları) → Gaussian tohumla →
// WebGPU'da eğit. Sonuç splat.js'in KENDİ rasterizer'ıyla çizilir: bizim
// surfel renderer'ı (normal + tek ölçek) eğitilen anizotropik Gaussian'ı
// (3 ölçek + dönme + SH) kayıpsız taşıyamaz, çeviri sahneyi bulanıklaştırırdı.
//
// KORUMALAR (ölçüldü, bkz. src/vendor/splat.js/VENDORED.md):
// - Katman GPU'ya göre: `standard` + 40 kare Intel iGPU'yu çökertti
//   (DXGI_ERROR_DEVICE_HUNG); RTX'te geçti ve +3.6 dB verdi.
// - SfM GPU eşleştiricisi oturum cihazını kullanır. Sürücü sıfırlanmasında
//   GPU sözü yine asılı kalabilir; ilerleme bekçisi bunu kullanıcıya bildirir.

import { segmentForeground } from './segmentation.ts';
import { prepareSubjectFrames } from './subjectTrainingMasks.ts';
import { netlikKutusuIncelemesi, yenilikIncelemesi } from './kareSecimi.ts';
import { gozlemleriTopla, kazancUygula, pozlamaKazanclari } from './pozlamaDengeleme.ts';
import { siraliCiftler } from './ciftGrafigi.ts';
import { gezinmeDerinligiHazirla, type GezinmeDerinlikKaynagi, type GezinmeGuveni } from './gezinmeDerinligi.ts';
import { durum, type BosAlan } from './bosAlan.ts';
import { yuzenBolgesi, yuzenleriBul, type YuzenSonucu } from './yuzenTemizleme.ts';
import { bulutKur, GORUNUM_BOYU, GORUNUM_SAYISI, noktaCizici, type BulutGorunumu } from './noktaBulutu.ts';
import { resampleBilinear } from './silhouette.ts';
import { cekimiEkle, sahneOku, sahneOlcusu, tahminiYol, YUKARI_EKSENLERI } from './sahneDosyasi.ts';
import {
  bendFrame, deformGaussianBuffer, deformPoints, diskGaussians, fadeGaussianOpacity, isIdentityDeform, noiseAmplitudeLimit,
  type BendDirection, type DeformSpec, type Mat3,
} from './gaussianDeform.ts';

export type { BendDirection } from './gaussianDeform.ts';

export interface EgitimAyari {
  tier: 'quick' | 'standard';
  maxFrames: number;
  maxIters: number;
  /** `vendor / architecture` — kullanıcıya hangi GPU'da koştuğu söylenir. */
  gpu: string;
  /** Conservative quick preset for all adapters without an RTX measurement. */
  zayifGpu: boolean;
  /** Intel vendor was positively identified; unknown adapters must not trigger an iGPU warning. */
  entegreGpu: boolean;
}

export interface EgitimMetrik {
  iter: number;
  splats: number;
  itersPerSec: number;
  psnrTrain?: number;
  psnrHold?: number;
}

/** splat.js kamerası: R satır sıralı dünya→kamera (COLMAP: y aşağı, z ileri),
 *  içsel parametreler çizim kanvası çözünürlüğünde. */
export interface GsKamera {
  R: number[];
  t: number[];
  f: number;
  fy?: number;
  cx: number;
  cy: number;
  w: number;
  h: number;
}

type Vec3 = [number, number, number];

/** Optional measurement hook: fixed held-out frames (by video timestamp),
 * appended to the extracted set. SfM solves their poses (`evalFrames`) but
 * training excludes them; `Egitim.degerlendir()` scores them afterwards. */
export interface OlcumKancasi {
  /** Frames appended to the extracted set; their names become the session's
   *  `evalFrames` (poses solved, excluded from the loss, scored). Names must
   *  be unique and must not collide with extracted `frame_#####.jpg`. */
  ayrilanKareler?: { source: Blob; name: string; t: number }[];
  /** Explicit training settings used only by the browser benchmark. */
  egitim?: EgitimOlcumAyari;
  /** Includes no-op refinements; `finalN` lets the benchmark recover each count. */
  refineMarks?: (marks: { kind: 'refine'; iter: number; moved: number; grown: number; ms: number }[], finalN: number, cap: number) => void;
}

export interface EgitimOlcumAyari {
  refineEvery?: number;
  capMult?: number;
  maxSplats?: number;
  seed?: number;
  /** gsplat `opacity_reg` karşılığı: σ(o) L1 (eğiticinin varsayılanı 0,01). */
  opacityReg?: number;
  /** gsplat `scale_reg` karşılığı: exp(s) L1 (varsayılan 0). */
  scaleReg?: number;
  /** AbsGS büyüme ölçütü: medyan |grad| katı (açık değilse yok). */
  absGrad?: number;
}

const CIKARILAN_KARE_ADI = /^frame_\d+\.jpg$/;

/** Pure merge for the measurement hook: extracted frames first, held-out
 * frames appended. Empty/undefined `ayrilan` returns `cikan` itself (same
 * reference) so the default path is bit-for-bit untouched. Throws on a
 * duplicate name within `ayrilan`, a collision with an extracted name, or a
 * held-out name that looks like an extracted `frame_#####.jpg` name. */
export function olcumKareleriniBirlestir<T extends { name: string }>(
  cikan: T[], ayrilan?: T[],
): T[] {
  if (!ayrilan || ayrilan.length === 0) return cikan;
  const cikanAdlari = new Set(cikan.map((f) => f.name));
  const gorulen = new Set<string>();
  for (const f of ayrilan) {
    if (CIKARILAN_KARE_ADI.test(f.name)) {
      throw new Error(`Held-out frame name looks like an extracted frame: ${f.name}`);
    }
    if (gorulen.has(f.name)) throw new Error(`Duplicate held-out frame name: ${f.name}`);
    if (cikanAdlari.has(f.name)) throw new Error(`Held-out frame name collides with an extracted frame: ${f.name}`);
    gorulen.add(f.name);
  }
  return [...cikan, ...ayrilan];
}

interface GpuAdapterLike { info?: { vendor?: string; architecture?: string; device?: string; description?: string } }
type GpuLike = { requestAdapter(o?: object): Promise<GpuAdapterLike | null> };

export async function ayarSec(): Promise<EgitimAyari> {
  const gpu = (navigator as unknown as { gpu?: GpuLike }).gpu;
  const a = await gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!a) throw new Error('WebGPU yok — 3D eğitim bu tarayıcıda çalışmaz (Chrome/Edge gerekir)');
  const vendor = a.info?.vendor ?? '?';
  const arch = a.info?.architecture ?? '?';
  // ponytail: yalnız iki GPU ölçüldü (Intel iGPU, RTX 5070). NVIDIA dışı her
  // şey temkinli katmana düşer; AMD/Apple ölçülünce buraya eklenir.
  const guclu = vendor.toLowerCase() === 'nvidia';
  const intelIdentity = `${arch} ${a.info?.device ?? ''} ${a.info?.description ?? ''}`;
  // Intel also sells discrete Arc GPUs; vendor alone cannot identify an iGPU.
  const entegreGpu = vendor.toLowerCase().includes('intel')
    && /gen-12lp|iris|uhd graphics|hd graphics/i.test(intelIdentity)
    && !/arc/i.test(intelIdentity);
  return guclu
    ? { tier: 'standard', maxFrames: 40, maxIters: 10000, gpu: `${vendor} / ${arch}`, zayifGpu: false, entegreGpu }
    : { tier: 'quick', maxFrames: 24, maxIters: 3000, gpu: `${vendor} / ${arch}`, zayifGpu: true, entegreGpu };
}

/** SfM çökmesinde söz hiç dönmez: `sonHareket` `ms`'den uzun sessiz kalırsa
 *  dürüst hata. İlerleme olayı gelen her iş için geçerli. */
export function bekcili<T>(
  p: Promise<T>, sonHareket: () => number, ms: number, asama: string, signal?: AbortSignal,
): Promise<T> {
  return new Promise((res, rej) => {
    let settled = false;
    const finish = (settle: () => void) => {
      if (settled) return;
      settled = true;
      clearInterval(id);
      signal?.removeEventListener('abort', onAbort);
      settle();
    };
    const onAbort = () => finish(() => rej(new DOMException('3D training cancelled', 'AbortError')));
    const id = setInterval(() => {
      if (performance.now() - sonHareket() > ms) {
        finish(() => rej(new Error(
          `${asama}: ${Math.round(ms / 1000)} sn ilerleme yok — işlem durmuş olabilir. ` +
          'Eğitimi yeniden başlat; tekrarlarsa sayfayı yenile.',
        )));
      }
    }, 1000);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
    p.then((v) => finish(() => res(v)), (e) => finish(() => rej(e)));
  });
}

/** Kare seçiminde tespit edilen kesim (shot) bilgisinden kullanıcıya
 * gösterilecek kısa notu üretir. `selectFrames` (splat.js) varsayılan
 * olarak yalnız en uzun çekimi tutar (`shots: 'longest'`) ve diğerlerini
 * sessizce atar — video odalar arası kesimle kurgulanmışsa bütün bir oda
 * kaybolabilir. Tek çekim varsa ya da hiçbir şey atılmadıysa (`shot: null`,
 * `shots: 'all'` stratejisi) sessiz kal: gürültü ekleme. */
export function cekimOzeti(sel: {
  shots?: { start: number; end: number }[];
  shot?: { start: number; end: number } | null;
  analysis?: { t: number }[];
  frames?: { t: number }[];
}): string {
  const shots = sel.shots ?? [];
  if (shots.length <= 1 || !sel.shot || !sel.analysis) return '';
  const sure = sel.analysis[sel.shot.end].t - sel.analysis[sel.shot.start].t;
  const kare = sel.frames?.length ?? 0;
  return `video ${shots.length} ayrı çekimden oluşuyor, yalnız en uzunu ` +
    `(${sure.toFixed(1)} sn / ${kare} kare) kullanıldı, diğer ${shots.length - 1} çekim atlandı`;
}

export interface EgitimOlaylari {
  ayar?(ayar: EgitimAyari): void;
  asama(metin: string): void;
  metrik(m: EgitimMetrik): void;
  bitti(m: EgitimMetrik | null): void;
  hata(e: Error): void;
}

export interface KameraCozSecenekleri {
  /** 'yenilik': optik akış paralaksı; 'netlik': zaman kutusu başına en net kare. */
  secim?: 'yenilik' | 'netlik';
  eslestirme?: 'sirali';
  odakAlt?: number;
}

export interface DerinlikKisitiSecenekleri {
  agirlik: number;
  kaynak: GezinmeDerinlikKaynagi;
  bolgesel?: boolean;
}

export function kameraCozAyarlari(kamera?: KameraCozSecenekleri) {
  const inceleme = kamera?.secim === 'yenilik' ? yenilikIncelemesi() : null;
  return {
    kare: inceleme ? { review: inceleme.review, thumbs: inceleme.thumbs }
      : kamera?.secim === 'netlik' ? { review: netlikKutusuIncelemesi().review } : {},
    sfm: {
      ...(kamera?.eslestirme === 'sirali' ? { pairs: siraliCiftler } : {}),
      ...(kamera?.odakAlt != null ? { searchSubsetAbove: kamera.odakAlt } : {}),
    },
  };
}

export interface KameraCozSonucu {
  secilen: number;
  kayitli: { ad: string; t: number; kamera: GsKamera }[];
  ciftSayisi: number;
  medErr: number;
  rmsBA: number | null;
  cizelge: { ms: number; asama: string }[];
}

/** Camera-only benchmark path. It uses the exact extractor, frame decoder and
 *  SfM options of egitimBaslat, but never allocates a Gaussian trainer. */
export async function kameraCoz(
  video: File, ayar: EgitimAyari, kamera?: KameraCozSecenekleri,
  signal?: AbortSignal, progress?: (stage: string) => void,
): Promise<KameraCozSonucu> {
  // @ts-expect-error vendored JS has no declaration file
  const sj = await import('../../vendor/splat.js/index.js');
  const settings = kameraCozAyarlari(kamera);
  const t0 = performance.now();
  const cizelge: KameraCozSonucu['cizelge'] = [];
  const mark = (asama: string) => {
    cizelge.push({ ms: Math.round(performance.now() - t0), asama });
    progress?.(asama);
  };
  mark('kareler seçiliyor');
  const extracted = await sj.extractSharpFrames(video, {
    maxFrames: ayar.maxFrames, backgroundSafe: true, signal, ...settings.kare,
    onProgress: (p: { stage: string; done: number; total: number }) => mark(`${p.stage} ${p.done}/${p.total}`),
  });
  const times = new Map<string, number>(extracted.frames.map((f: { name: string; t: number }) => [f.name, f.t]));
  const session = sj.createSession({ ...egitimOturumAyari(ayar), sfm: { ...sj.solveTierOpts(ayar.tier), ...settings.sfm } });
  let ciftSayisi = 0;
  session.on('stage', (e: { stage: string; done?: number; total?: number }) =>
    mark(`${e.stage} ${e.done ?? ''}/${e.total ?? ''}`));
  session.on('log', (line: string) => {
    const match = /matching (\d+) image pairs/.exec(line);
    if (match) ciftSayisi += Number(match[1]);
  });
  try {
    await session.load(extracted.frames, { signal });
    await session.solve({ signal });
    mark('solved');
    const r = session.recon;
    return {
      secilen: extracted.frames.length,
      kayitli: r.cams.map((c: GsKamera & { imgIdx: number }) => {
        const frame = session.frames[c.imgIdx];
        return { ad: frame.name, t: times.get(frame.name) ?? NaN,
          kamera: { R: c.R, t: c.t, f: c.f, fy: c.fy,
            cx: c.cx ?? frame.fw / 2, cy: c.cy ?? frame.fh / 2, w: frame.fw, h: frame.fh } };
      }).sort((a: { t: number }, b: { t: number }) => a.t - b.t),
      ciftSayisi, medErr: r.medErr, rmsBA: r.rmsBA, cizelge,
    };
  } finally {
    session.dispose();
  }
}

/** splat.js yoğunlaştırması (refine = ölü splat taşıma + büyüme) yalnız
 * `iter > 1500` ve son refine'dan `refineEvery` (varsayılan 2500) sonra
 * tetiklenir; varsayılan eğitici `iter < 0.75 × maxIters` iken büyür. 60k
 * ufka göre seçilmiş 2500 aralığı kısa bütçelerde pencereyi kaçırıyordu:
 * quick (3k) ilk refine'ı ~2518'de, pencere 2250'de kapanmış — hiç büyüme,
 * hiç taşıma yok; standard (10k) yalnız 2 büyüme. Aralık bütçeyle ölçeklenir
 * (quick 375, standard 1250); ölçüm: src/vendor/splat.js/VENDORED.md.
 *
 * Ölçek L1 (`scaleReg`, gsplat `scale_reg` karşılığı) varsayılan açık: sabit
 * tohum/kare bütçesinde 4 eşleşmiş koşuda ayrılan PSNR +0,02…+0,44 dB (ort.
 * +0,19), eğitim ~%15–20 kısa; ölçüm docs/benchmarks/gezinme-entegrasyon.md. */
export const VARSAYILAN_SCALE_REG = 0.1;

export function egitimOturumAyari(ayar: EgitimAyari, olcum?: EgitimOlcumAyari) {
  const trainer = {
    scaleReg: olcum?.scaleReg ?? VARSAYILAN_SCALE_REG,
    ...(olcum?.capMult !== undefined ? { capMult: olcum.capMult } : {}),
    ...(olcum?.maxSplats !== undefined ? { maxSplats: olcum.maxSplats } : {}),
    ...(olcum?.seed !== undefined ? { seed: olcum.seed } : {}),
    ...(olcum?.opacityReg !== undefined ? { opacityReg: olcum.opacityReg } : {}),
    ...(olcum?.absGrad !== undefined ? { absGrad: olcum.absGrad } : {}),
  };
  return {
    maxIters: ayar.maxIters,
    holdout: 'auto' as const,
    refineEvery: olcum?.refineEvery ?? Math.max(300, Math.round(ayar.maxIters / 8)),
    trainer,
  };
}

/** Continuation of a finished quick run: the extended horizon reopens the
 * growth window (0.75 x new maxIters), so refinements every `refineEvery`
 * grow the model again. Measured on RTX, one clip: 3k -> 7k took 78k -> 180k
 * splats and held-out 28.1 -> 29.3 dB; iGPU time cost not yet measured. */
export const IGPU_CONTINUE_ITERS = 4000;

/** Everything `egitimDevamEt` can reject, with no side effects, so callers can
 * validate BEFORE touching GPU state they would otherwise have to roll back. */
export function egitimDevamEtKontrol(
  session: { training: boolean },
  moreIters = IGPU_CONTINUE_ITERS,
): void {
  if (!Number.isSafeInteger(moreIters) || moreIters <= 0) {
    throw new RangeError('Additional iterations must be a positive integer');
  }
  if (session.training) throw new Error('Training is already running');
}

export function egitimDevamEt(
  session: { training: boolean; continueFor(moreIters: number): number },
  ayar: EgitimAyari,
  moreIters = IGPU_CONTINUE_ITERS,
): number {
  egitimDevamEtKontrol(session, moreIters);
  const target = session.continueFor(moreIters);
  ayar.maxIters = target;
  return target;
}

interface BendSession {
  trainer: { device: { queue: { writeBuffer(buffer: unknown, offset: number, data: Float32Array): void } }; bufParams: unknown } | null;
  exportRawState(): Promise<{ data: Float32Array; n: number }>;
}

/** Bend region from the subject the cameras frame, not from the splat cloud:
 * trained scenes carry floaters tens of units out while the cameras orbit
 * ~1 unit from the pivot. Half-length = median camera distance to the pivot;
 * strength 1 is a 90 degree total bend across [-halfLength, halfLength]. */
export function bendRegion(cameras: readonly Vec3[], pivot: Vec3, strength: number) {
  const distances = cameras.map((c) => Math.hypot(c[0] - pivot[0], c[1] - pivot[1], c[2] - pivot[2]))
    .sort((a, b) => a - b);
  const median = distances[distances.length >> 1];
  const halfLength = median > 0 ? median : 1;
  return { halfLength, curvature: strength * (Math.PI / 4) / halfLength };
}

/** Scene-level wrapper around `bendFrame` (gaussianDeform.ts): the view hint
 * is the direction from the first training camera to the pivot, so free axis
 * selection needs no camera rotation, only data `Egitim` already exposes
 * (`yukari`, `pivot`, `kameralar`). Reused by later deform types (fade,
 * dome, noise) that need the same scene-relative frame. */
export function bendSceneFrame(direction: BendDirection, yukari: Vec3, pivot: Vec3, ilkKamera: Vec3): Mat3 {
  const forward: Vec3 = [pivot[0] - ilkKamera[0], pivot[1] - ilkKamera[1], pivot[2] - ilkKamera[2]];
  return bendFrame(direction, yukari, forward);
}

/** Scene-level deform choice; `strength` in [-1, 1], 0 = exact trained state.
 * bend: ±90° total across the region. dome: ±90° rim angle (tiny planet /
 * bowl) with the ground plane through the pivot, normal `yukari`. noise:
 * ±1 = the largest amplitude that keeps det J > 0 (`noiseAmplitudeLimit`),
 * NOISE_REGION_CYCLES base waves per region half-length; integer `seed`
 * (default 0), `time` loops with period 1 (default 0). */
export type DeformSettings =
  | { kind: 'bend'; strength: number; direction?: BendDirection }
  | { kind: 'dome'; strength: number }
  | { kind: 'noise'; strength: number; seed?: number; time?: number };

/** Base noise cycles per camera-region half-length. Calibration knob: the
 * det bound fixes amplitude·frequency, so fewer cycles = larger, slower waves.
 * 0.7 measured on St George (1 = moderate, 0.5 = statue visibly displaced). */
const NOISE_REGION_CYCLES = 0.7;

/** Settings -> `DeformSpec`; the region always comes from cameras + pivot. */
export function deformSpec(settings: DeformSettings, cameras: readonly Vec3[], pivot: Vec3, yukari: Vec3): DeformSpec {
  if (!Number.isFinite(settings.strength) || Math.abs(settings.strength) > 1) {
    throw new RangeError('Deform strength must be between -1 and 1');
  }
  const region = bendRegion(cameras, pivot, settings.strength);
  const ilkKamera = cameras[0] ?? pivot;
  if (settings.kind === 'noise') {
    const frequency = NOISE_REGION_CYCLES / region.halfLength;
    const seed = settings.seed ?? 0;
    return {
      kind: 'noise', frequency, amplitude: settings.strength * noiseAmplitudeLimit(frequency, seed),
      seed, time: settings.time ?? 0,
    };
  }
  if (settings.kind === 'dome') {
    return {
      kind: 'dome', halfLength: region.halfLength, frame: bendSceneFrame('yana', yukari, pivot, ilkKamera),
      curvature: settings.strength * (Math.PI / 2) / region.halfLength,
    };
  }
  return {
    kind: 'bend', curvature: region.curvature, halfLength: region.halfLength,
    frame: bendSceneFrame(settings.direction ?? 'yana', yukari, pivot, ilkKamera),
  };
}

/** A finished run is captured once. Every slider move starts from that same
 * trained state, so returning to zero is exact and never compounds bends. */
export function createGaussianBendController(
  session: BendSession, canEdit: () => boolean, redraw: () => void,
  center: readonly number[] | (() => readonly number[]) = [0, 0, 0],
) {
  let snapshot: { data: Float32Array; n: number } | null = null;
  let active = false;
  let pending = false;
  const write = (data: Float32Array) => {
    if (!session.trainer) throw new Error('Training session is closed');
    session.trainer.device.queue.writeBuffer(session.trainer.bufParams, 0, data);
    redraw();
  };
  let current: { spec: DeformSpec; fadeHalfLength: number; disk: number } = {
    spec: { kind: 'bend', curvature: 0 }, fadeHalfLength: Infinity, disk: 0,
  };
  let revision = 0;
  const checkReady = () => {
    if (!canEdit()) throw new Error('Gaussian editing is available after training has finished');
    if (pending) throw new Error('A bend update is already in progress');
  };
  const capture = async () => {
    if (!snapshot) {
      const raw = await session.exportRawState();
      if (!canEdit()) throw new Error('Training session is no longer ready for bending');
      snapshot = { data: raw.data.slice(0, raw.n * 16), n: raw.n };
    }
    return snapshot;
  };
  const render = (base: { data: Float32Array; n: number }, spec: DeformSpec, fadeHalfLength: number, disk: number) => {
    const identity = isIdentityDeform(spec);
    const fadeActive = Number.isFinite(fadeHalfLength);
    const finish = (data: Float32Array) => write(disk > 0 ? diskGaussians(data, base.n, disk) : data);
    if (identity && !fadeActive) {
      finish(base.data);
    } else {
      const sceneCenter = typeof center === 'function' ? center() : center;
      const local = base.data.slice();
      for (let index = 0; index < base.n; index++) {
        const offset = index * 16;
        for (let axis = 0; axis < 3; axis++) local[offset + axis] -= sceneCenter[axis];
      }
      const deformed = identity ? local.slice() : deformGaussianBuffer(local, base.n, spec);
      if (fadeActive) {
        // Fade reads position/opacity from the PRE-bend `local` snapshot: the
        // camera-framed region is a scene-relative fact, not something the
        // bend itself should be able to move splats in or out of.
        const faded = fadeGaussianOpacity(local, base.n, fadeHalfLength);
        for (let index = 0; index < base.n; index++) deformed[index * 16 + 13] = faded[index * 16 + 13];
      }
      for (let index = 0; index < base.n; index++) {
        const offset = index * 16;
        for (let axis = 0; axis < 3; axis++) deformed[offset + axis] += sceneCenter[axis];
      }
      finish(deformed);
    }
  };
  return {
    /** A detached BASE copy; mutations of this copy never affect the session. */
    async gaussianlar(): Promise<GaussianState> {
      checkReady();
      pending = true;
      try {
        const base = await capture();
        return { data: base.data.slice(), n: base.n, stride: 16 };
      } finally { pending = false; }
    },
    async temizle(indices: readonly number[]): Promise<GaussianUndo> {
      // Copy before readback so callers cannot change the pending selection.
      const selected = [...new Set(indices)];
      checkReady();
      pending = true;
      try {
        const base = await capture();
        for (const index of selected) {
          if (!Number.isSafeInteger(index) || index < 0 || index >= base.n) {
            throw new RangeError('Gaussian index must be an integer within the BASE state');
          }
        }
        const previous = selected.map((index) => base.data[index * 16 + 13]);
        const previousRevision = revision;
        // logit -20 is well below exportPlyBlob's log(1/254) dead-alpha cut.
        for (const index of selected) base.data[index * 16 + 13] = -20;
        try { render(base, current.spec, current.fadeHalfLength, current.disk); }
        catch (error) {
          selected.forEach((index, i) => { base.data[index * 16 + 13] = previous[i]; });
          throw error;
        }
        const tokenRevision = ++revision;
        let undone = false;
        return { geriAl: async () => {
          if (undone) return;
          if (snapshot !== base) throw new Error('Gaussian undo token expired after training or disposal');
          checkReady();
          if (revision !== tokenRevision) throw new Error('Undo Gaussian edits in reverse order');
          const deleted = selected.map((index) => base.data[index * 16 + 13]);
          selected.forEach((index, i) => { base.data[index * 16 + 13] = previous[i]; });
          try { render(base, current.spec, current.fadeHalfLength, current.disk); }
          catch (error) {
            selected.forEach((index, i) => { base.data[index * 16 + 13] = deleted[i]; });
            throw error;
          }
          revision = previousRevision;
          undone = true;
        } };
      } finally { pending = false; }
    },
    /** Infinity disables fade, `disk` 0 the discs; the effects compose in one GPU write. */
    async apply(deform: number | DeformSpec, halfLength = Infinity, frame?: Mat3, fadeHalfLength = Infinity, disk = 0): Promise<void> {
      const spec: DeformSpec = typeof deform === 'number' ? { kind: 'bend', curvature: deform, halfLength, frame } : deform;
      const identity = isIdentityDeform(spec);
      const fadeActive = Number.isFinite(fadeHalfLength);
      if (fadeActive && !(fadeHalfLength > 0)) throw new RangeError('Fade half-length must be positive');
      if (identity && !fadeActive && !(disk > 0) && !active) return;
      checkReady();
      pending = true;
      try {
        render(await capture(), spec, fadeHalfLength, disk);
        current = { spec, fadeHalfLength, disk };
        active = !identity || fadeActive || disk > 0;
      } finally { pending = false; }
    },
    /** Runs `fn` (e.g. a .ply export) against the trained BASE state, then puts
     * the active deform/fade back. Deletions from `temizle` stay: they live in the base. */
    async withBase<T>(fn: () => Promise<T>): Promise<T> {
      if (!active || !snapshot) return fn();
      checkReady();
      pending = true;
      const base = snapshot;
      try {
        write(base.data);
        return await fn();
      } finally {
        try { render(base, current.spec, current.fadeHalfLength, current.disk); }
        finally { pending = false; }
      }
    },
    restoreForTraining(): void {
      if (pending) throw new Error('Wait for the bend update before resuming training');
      if (active && snapshot) write(snapshot.data);
      active = false;
      snapshot = null;
      current = { spec: { kind: 'bend', curvature: 0 }, fadeHalfLength: Infinity, disk: 0 };
    },
    dispose(): void { snapshot = null; active = false; },
  };
}

/** Detached raw BASE parameters. Each Gaussian occupies 16 floats:
 * 0..2 world position, 3..5 log scales (exp for world scales),
 * 6..9 quaternion wxyz, 10..12 DC color, 13 opacity logit (sigmoid for alpha),
 * 14..15 padding. Indices remain stable until devamEt; no SH data is exposed.
 * Treat as read-only selection input; writes only change this copy. */
export interface GaussianState {
  readonly data: Float32Array;
  readonly n: number;
  readonly stride: 16;
}

/** Undo in reverse edit order; repeated undo is harmless. Tokens expire on
 * devamEt/kapat because the trainer can relocate dead splats during refinement. */
export interface GaussianUndo { geriAl(): Promise<void> }

export interface Egitim {
  ayar: EgitimAyari;
  /** Eğitimi durdurur ve GPU kaynaklarını bırakır. */
  kapat(): void;
  /** Resume the same Gaussian trainer after its first completed budget. */
  devamEt(moreIters?: number): number;
  /** Strength in [-1, 1] = ±90° total bend across the camera-framed subject
   * (`bendRegion`); zero restores the exact trained state. `direction`
   * picks the free bend axis (`bendSceneFrame`), default 'yana'. */
  bend(strength: number, direction?: BendDirection): Promise<void>;
  /** Any deform (`DeformSettings`: bend, dome, noise); replaces the previous one,
   * composes with `fade`, zero strength restores the exact trained state.
   * `bend(s, d)` is `deform({ kind: 'bend', strength: s, direction: d })`. */
  deform(settings: DeformSettings): Promise<void>;
  /** Far-background opacity fade, off by default: beyond the same
   * camera-framed region as `bend` (`bendRegion`), opacity fades out
   * smoothly with distance from the pivot. Composes with whatever bend is
   * active (one write, never compounding); an offline clip renderer can
   * call this directly to default it on without touching UI state. */
  fade(enabled: boolean): Promise<void>;
  /** Draw the scene as opaque discs of this relative size; 0 = soft Gaussians. With a known capture path they are a
   * dense point cloud (`noktaBulutu.ts`), built on the first call while `ilerleme` reports 0..1; a foreign file has one
   * disc per Gaussian (`diskGaussians`). Composes with deform and fade; the exported .ply is never affected. */
  disk(size: number, ilerleme?: (oran: number) => void): Promise<void>;
  /** Read trained BASE parameters independently of active deform/fade. */
  gaussianlar(): Promise<GaussianState>;
  /** Kill BASE splats and reapply effects in one GPU write, after training.
   * Invalid indices reject the entire selection. devamEt preserves edits
   * initially but may relocate dead splats: fetch fresh indices afterwards. */
  temizle(indices: readonly number[]): Promise<GaussianUndo>;
  /** Automatic floater removal (`yuzenTemizleme.ts`, PlayCanvas filterFloaters
   * logic) over the BASE state, applied through `temizle` (one undo token;
   * `geri` is null when nothing was pruned). `oran`: voxel edge as a fraction
   * of the median camera-to-SfM-point distance D (scene is not metric); only
   * splats centred within the camera AABB ± D are judged (`yuzenBolgesi`). */
  yuzenleriTemizle(oran?: number): Promise<{ sonuc: YuzenSonucu; geri: GaussianUndo | null }>;
  plyBlob(): Promise<Blob>;
  /** Serbest kamera; `ciz` kanvası bu kamerayla çizer. */
  kamera: GsKamera;
  /** Yörünge merkezi: kameraların baktığı ortak nokta (bkz. `bakisMerkezi`). */
  pivot: Vec3;
  /** Training camera centres in capture order; free-fly stays near their volume. */
  kameralar: Vec3[];
  /** Multi-view verified free space, when optional geometry preparation succeeds. */
  bosAlan?: BosAlan;
  derinlikOzeti?: { hizaliKare: number; gecerliPiksel: number };
  gezinmeGuveni?: GezinmeGuveni;
  gezinmeHazirlikHatasi?: string;
  /** SfM sonrası çekim ölçüleri (`cekimKaliteNotlari` girdisi) ve, açıksa,
   *  pozlama dengeleme özeti. */
  cekimKalitesi: CekimKalitesiOlcusu;
  /** Training camera poses in capture order, at canvas scale (`kamera`'s). */
  pozlar: GsKamera[];
  /** Kameraların baskın yukarı ekseni (dünya). */
  yukari: Vec3;
  /** Only the pose of `k` is used; lens and size follow the current drawing size. */
  kameraAyarla(k: GsKamera): void;
  /** Drawing size of the interactive canvas in pixels (at most 2560×1440, either way up).
   * The lens is always derived from the first camera (`kadrajaSigdir`), so changing size never drifts. */
  boyutla(w: number, h: number): void;
  /** Draws the current view once and returns how many ms the GPU took. */
  cizimSuresi(): Promise<number>;
  /** Radius around `pivot` in which walking is allowed when the real capture path is unknown. */
  serbestAlan?: number;
  /** Set when the scene came from a file (`sahneAc`) instead of a training run. */
  acilan?: AcilanSahne;
  /** Render an arbitrary camera into CPU-readable RGBA, independent of the
   * interactive canvas. The caller awaits GPU readback before inspecting it. */
  kareCiz(k: GsKamera, hedef: CanvasRenderingContext2D): Promise<void>;
  /** Ölçüm kancasıyla ayrılan (held-out) karelerin pozu + PSNR'ı, kanvas
   *  ölçeğinde (`pozlar`'ın ölçeği). Kanca yoksa boş dizi. */
  degerlendir(): Promise<{ ad: string; kamera: GsKamera; psnr: number }[]>;
  /** Every registered camera (training and held-out) with its frame name,
   *  video timestamp and canvas-scale pose, sorted by `t` — lets a measurement
   *  align the reconstruction to a ground-truth path by timestamp. */
  kayitliKameralar(): { ad: string; t: number; ayrilan: boolean; kamera: GsKamera }[];
}

export interface AcilanSahne {
  n: number;
  /** Visible splats in the file; more than `n` when the faintest were left out. */
  toplam: number;
  /** View-dependent colour was reduced to fit the adapter. */
  renkAzaldi: boolean;
  /** Null when the file carried its own capture; otherwise turns the guessed up axis to the next one. */
  yukariDegistir: (() => void) | null;
}

/**
 * Bir izleme bayrağını (`currentDeform`, `fadeOn`) `next`e set edip `apply`i
 * çalıştırır; `apply` reddederse bayrağı `previous`e geri alır ve hatayı
 * yeniden fırlatır. `Egitim.deform` ve `Egitim.fade` bu deseni paylaşır —
 * bayrak asla başarısız bir yazımdan sonra hayali bir durumda kalmaz.
 */
export async function applyWithFlagRollback<T>(
  setFlag: (value: T) => void, previous: T, next: T, apply: () => Promise<void>,
): Promise<void> {
  setFlag(next);
  try {
    await apply();
  } catch (error) {
    setFlag(previous);
    throw error;
  }
}

/** Yüzen temizleme vokseli = bu oran × kameradan SfM noktalarına medyan
 *  uzaklık D. PlayCanvas'ın 5 cm'i birkaç metrelik çekim mesafesinde ≈ %1–2;
 *  0.015 iki ölçüm sahnesinde 8M voksel tavanına takılmayan en ince değer
 *  (0.01 tavana takılıp 0.02'ye kabalaşıyordu). */
export const YUZEN_VOKSEL_ORANI = 0.015;
/** Otomatik yüzen temizleme eğitim bitince çalışsın mı. KAPALI: sentetik ve
 *  gerçek orman klibinde canlı splat'ların ≤ %0,2'sini siliyor, ayrılan kare
 *  PSNR'ı ±0,006 dB (gürültü), GT sonda PSNR'ı −0,01 dB; fayda ölçülmedi
 *  (docs/benchmarks/gezinme-entegrasyon.md, 2026-10-23). */
export const YUZEN_TEMIZLEME_VARSAYILAN = false;
/** Pozlama/beyaz dengesi ön geçişi (`pozlamaDengeleme.ts`) varsayılan mı.
 *  Ölçüm: docs/benchmarks/gezinme-entegrasyon.md (2026-10-24). */
export const POZLAMA_DENGELEME_VARSAYILAN = false;

export interface CekimKalitesiOlcusu {
  bulanikOran: number;
  tabanOrani: number;
  donmeDerece: number;
  /** Taranan / bulanık işaretli kare sayısı (kullanılan çekim içinde). */
  taranan: number;
  bulanik: number;
  /** Pozlama dengeleme uygulandıysa kare başına kazanç (eğitim kareleri). */
  pozlama?: { kare: number; olculen: number; enBuyukSapma: number; kazanclar: number[][] };
}

/** Kullanılan çekim (vendor en uzun kesintisiz çekimi tutar) içinde
 *  `markOutliers`'ın bulanık işaretlediği kare oranı. */
export function bulanikOrani(ex: { analysis?: { blur?: boolean }[]; shot?: { start: number; end: number } | null }):
  { taranan: number; bulanik: number; oran: number } {
  const a = ex.analysis ?? [];
  const dilim = ex.shot ? a.slice(ex.shot.start, ex.shot.end + 1) : a;
  const bulanik = dilim.filter((f) => f.blur === true).length;
  return { taranan: dilim.length, bulanik, oran: dilim.length ? bulanik / dilim.length : NaN };
}

/** Disc radius of the point cloud at size 1, in widths of the pixel a point came from: neighbours overlap, few gaps. */
const NOKTA_BOYU = 1.8;

interface SahneKameralari {
  /** First view; its lens is the one every drawing size is derived from. */
  kamera: GsKamera;
  pivot: Vec3;
  kameralar: Vec3[];
  pozlar: GsKamera[];
  yukari: Vec3;
}

/**
 * What a finished training run and an opened scene file share: effects, clean-up, export, camera and drawing size.
 * `s` is the splat.js session with a trainer, `noktalar` scene points for the automatic clean-up.
 */
function sahneGorunumu(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  s: any, canvas: HTMLCanvasElement, bend: ReturnType<typeof createGaussianBendController>,
  kapali: () => boolean, kameralar: SahneKameralari, noktalar: Vec3[], cekimYaz: boolean,
) {
  // Last-applied settings: every effect re-issues the combined controller
  // call, since they share one snapshot and one write.
  const noDeform: DeformSettings = { kind: 'bend', strength: 0, direction: 'yana' };
  let currentDeform: DeformSettings = noDeform;
  let fadeOn = false;
  let diskSize = 0;
  const mercek = kameralar.kamera;
  let olcu = { w: mercek.w, h: mercek.h };
  /** The scene as a point cloud, once built; it goes stale when Gaussians are deleted or training continues. */
  let bulut: { xyzr: Float32Array; cizici: ReturnType<typeof noktaCizici>; sekil: string } | null = null;
  let klipYuzeyi: { tuval: OffscreenCanvas; ctx: GPUCanvasContext } | null = null;
  const yenile = () => { if (s.view.camera) s.view.setCamera(s.view.camera); };
  const uygula = async () => {
    const spec = deformSpec(currentDeform, g.kameralar, g.pivot, g.yukari);
    const solma = fadeOn ? bendRegion(g.kameralar, g.pivot, 0).halfLength : Infinity;
    if (!(bulut && diskSize > 0)) {
      await bend.apply(spec, Infinity, undefined, solma, diskSize);
      yenile(); // leaving the cloud for the untouched scene writes nothing, but the picture is another one
      return;
    }
    if (kapali()) throw new Error('Training session is closed');
    const sekil = JSON.stringify(spec);
    if (sekil !== bulut.sekil) { bulut.cizici.tasi(deformPoints(bulut.xyzr, g.pivot, spec)); bulut.sekil = sekil; }
    Object.assign(bulut.cizici.ayar, { boy: NOKTA_BOYU * diskSize, merkez: g.pivot, solma });
    yenile();
  };
  const diskYaz = (size: number) => {
    diskSize = size;
    if (!s.trainer) return;
    s.trainer.setDiscView(size > 0 && !bulut);
    // The cloud takes the place of the splat picture on the same canvas; without the override the trainer draws again.
    const cizici = size > 0 ? bulut?.cizici : undefined;
    if (cizici) s.trainer.renderView = (k: GsKamera, ctx: GPUCanvasContext) => cizici.ciz(k, ctx.getCurrentTexture().createView());
    else delete s.trainer.renderView;
  };
  const bulutuBirak = () => {
    if (!bulut) return;
    if (diskSize > 0) diskYaz(0);
    bulut.cizici.kapat();
    bulut = null;
  };
  /** Photographs the trained scene along its capture path, reads the depth of every picture and makes the points. */
  const bulutHazirla = async (ilerleme?: (oran: number) => void) => {
    const taban = await bend.gaussianlar();
    const { estimateDepth } = await import('../../depth.ts');
    const sayi = Math.min(GORUNUM_SAYISI, g.pozlar.length), adim = 4 * sayi;
    const tuval = document.createElement('canvas'), ctx = tuval.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('2D canvas unavailable');
    const gorunumler: BulutGorunumu[] = [];
    await bend.withBase(async () => {
      for (let i = 0; i < sayi; i++) {
        if (kapali() || !s.trainer) throw new Error('Training session is closed');
        const p = g.pozlar[Math.round(i * (g.pozlar.length - 1) / Math.max(1, sayi - 1))];
        const kamera = kameraOlcekle(p, GORUNUM_BOYU / Math.max(p.w, p.h));
        const { data: rgba } = await s.trainer.renderViewPixels(kamera, 0, 0);
        tuval.width = kamera.w;
        tuval.height = kamera.h;
        ctx.putImageData(new ImageData(rgba, kamera.w, kamera.h), 0, 0);
        const d = await estimateDepth(tuval, { ham: true });
        gorunumler.push({ kamera, rgba, d: resampleBilinear(d.data, d.width, d.height, kamera.w, kamera.h) });
        ilerleme?.((i + 1) / adim);
      }
    });
    let bitenler = sayi;
    const nokta = await bulutKur(gorunumler, taban.data, taban.n, g.yukari, async () => {
      ilerleme?.(Math.min(1, ++bitenler / adim));
      await new Promise((coz) => setTimeout(coz));
    });
    if (kapali() || !s.trainer) throw new Error('Training session is closed');
    const cizici = noktaCizici(s.trainer.device, s.trainer.canvasFormat, nokta);
    // A point right in front of the lens would cover the picture.
    cizici.ayar.yakin = 0.01 * bendRegion(g.kameralar, g.pivot, 0).halfLength;
    bulut = { xyzr: nokta.xyzr, cizici, sekil: JSON.stringify(deformSpec(noDeform, g.kameralar, g.pivot, g.yukari)) };
  };
  const g = {
    ...kameralar,
    bend: (strength: number, direction: BendDirection = 'yana') => g.deform({ kind: 'bend', strength, direction }),
    deform: (settings: DeformSettings) => applyWithFlagRollback(
      (v) => { currentDeform = v; }, currentDeform, settings, uygula,
    ),
    fade: (enabled: boolean) => applyWithFlagRollback((v) => { fadeOn = v; }, fadeOn, enabled, uygula),
    disk: async (size: number, ilerleme?: (oran: number) => void) => {
      if (size > 0 && cekimYaz && !bulut) await bulutHazirla(ilerleme);
      await applyWithFlagRollback(diskYaz, diskSize, size, uygula);
    },
    gaussianlar: () => bend.gaussianlar(),
    temizle: async (indices: readonly number[]) => {
      const geri = await bend.temizle(indices);
      bulutuBirak();
      return { geriAl: async () => { await geri.geriAl(); bulutuBirak(); } };
    },
    yuzenleriTemizle: async (oran = YUZEN_VOKSEL_ORANI) => {
      const state = await bend.gaussianlar();
      const sonuc = yuzenleriBul(state.data, state.n, yuzenBolgesi(g.kameralar, noktalar, oran));
      return { sonuc, geri: sonuc.indeksler.length ? await g.temizle(sonuc.indeksler) : null };
    },
    // The file is the scene itself, never the slider's bent/faded/disc preview.
    plyBlob: async () => {
      const ply: Blob = await bend.withBase(() => s.exportPlyBlob());
      return cekimYaz ? cekimiEkle(ply, {
        kamera: mercek, yukari: g.yukari, pivot: g.pivot,
        yol: g.pozlar.map((p) => [...kameraMerkezi(p), p.R[6], p.R[7], p.R[8]]),
      }) : ply;
    },
    kameraAyarla: (k: GsKamera) => {
      g.kamera = { ...k, ...kadrajaSigdir(mercek, olcu.w, olcu.h) };
      s.view.setCamera(g.kamera);
    },
    boyutla: (w: number, h: number) => {
      if (kapali() || (canvas.width === w && canvas.height === h)) return;
      canvas.width = w;
      canvas.height = h;
      olcu = { w, h };
      g.kameraAyarla(g.kamera);
      // Resizing clears the canvas: draw now, or one black frame would show.
      s.view.renderNow();
    },
    cizimSuresi: async () => {
      if (kapali()) return 0;
      const t0 = performance.now();
      s.view.renderNow();
      await s.trainer.device.queue.onSubmittedWorkDone();
      return performance.now() - t0;
    },
    kareCiz: async (k: GsKamera, hedef: CanvasRenderingContext2D) => {
      if (kapali() || !s.trainer) throw new Error('Training session is closed');
      if (bulut && diskSize > 0) {
        if (!klipYuzeyi) {
          const tuval = new OffscreenCanvas(k.w, k.h), ctx = tuval.getContext('webgpu') as GPUCanvasContext | null;
          if (!ctx) throw new Error('WebGPU canvas unavailable');
          ctx.configure({ device: s.trainer.device, format: s.trainer.canvasFormat, alphaMode: 'opaque' });
          klipYuzeyi = { tuval, ctx };
        }
        const { tuval, ctx } = klipYuzeyi;
        if (tuval.width !== k.w || tuval.height !== k.h) { tuval.width = k.w; tuval.height = k.h; }
        bulut.cizici.ciz(k, ctx.getCurrentTexture().createView());
        hedef.drawImage(tuval, 0, 0); // same task: the picture is gone afterwards
        return;
      }
      const pixels = await s.trainer.renderViewPixels(k, 0, 0);
      hedef.putImageData(new ImageData(pixels.data, pixels.width, pixels.height), 0, 0);
    },
  };
  return {
    g,
    /** Training is about to continue on the untouched scene. */
    efektleriSifirla() { currentDeform = noDeform; fadeOn = false; diskYaz(0); bulutuBirak(); },
  };
}

/** Opens a saved scene (`sahneDosyasi.ts`) for viewing: walking, effects, clean-up, clip and export work as after a
 *  training run; training cannot continue, the photographs are not in the file. */
export async function sahneAc(
  dosya: File, canvas: HTMLCanvasElement, olay: Pick<EgitimOlaylari, 'asama' | 'hata'>, signal?: AbortSignal,
): Promise<Egitim> {
  signal?.throwIfAborted();
  if (!(navigator as unknown as { gpu?: GpuLike }).gpu) {
    throw new Error('WebGPU yok — 3D sahne bu tarayıcıda açılamaz (Chrome/Edge gerekir)');
  }
  olay.asama('sahne okunuyor');
  // @ts-expect-error vendored JS, tip dosyası yok
  const sj = await import('../../vendor/splat.js/index.js');
  signal?.throwIfAborted();
  const s = sj.createSession({});
  let closed = false;
  const kapat = () => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener('abort', kapat);
    s.dispose();
  };
  signal?.addEventListener('abort', kapat, { once: true });
  s.on('event', (e: { kind: string }) => {
    if (closed || e.kind !== 'device-lost') return;
    olay.hata(new Error('GPU cihazı kayboldu — sahne kapandı. Sayfayı yenile.'));
    kapat();
  });
  try {
    const gpu = await s._ensureGpu();
    const d = await sahneOku(dosya, gpu.device.limits.maxStorageBufferBindingSize,
      (oran) => olay.asama(`sahne okunuyor %${Math.round(oran * 100)}`), signal);
    const { cekim } = d;
    const { pivot, uzaklik } = cekim ? { pivot: cekim.pivot, uzaklik: 0 } : sahneOlcusu(d.data, d.n);
    olay.asama('sahne ekran kartına yükleniyor');
    await s.seedFrom({ data: d.data, n: d.n, sh: d.sh, shK: d.shK, dc: 'sh' }, {
      viewOnly: true,
      // The file's opacities are final (no mip compensation), and each trainer drew with its own pixel floor.
      trainer: { viewOnly: true, capMult: 1, maxSplats: d.n, mipComp: false, dilate: cekim ? 0.1 : 0.3 },
    });
    signal?.throwIfAborted();

    // 50° high: wide enough to walk in, without stretched edges.
    const kayitli: GsKamera = cekim?.kamera
      ?? { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0], f: 579, cx: 480, cy: 270, w: 960, h: 540 };
    const ilk = kameraOlcekle(kayitli, canvas.width / kayitli.w);
    canvas.height = ilk.h;
    const yerlestir = (yukari: Vec3): SahneKameralari => {
      const pozlar = (cekim?.yol ?? tahminiYol(pivot, uzaklik, yukari))
        .map((p) => bakanKamera(ilk, [p[0], p[1], p[2]], [p[3], p[4], p[5]], yukari));
      return { pivot, yukari, pozlar, kameralar: pozlar.map(kameraMerkezi),
        kamera: cekim ? ilk : pozlar[pozlar.length >> 1] };
    };
    const bend = createGaussianBendController(s, () => !closed,
      () => { if (s.view.camera) s.view.setCamera(s.view.camera); }, () => pivot);
    const noktalar: Vec3[] = [];
    for (let i = 0; i < d.n; i += Math.max(1, Math.floor(d.n / 5000))) {
      noktalar.push([d.data[i * 16], d.data[i * 16 + 1], d.data[i * 16 + 2]]);
    }
    const { g } = sahneGorunumu(s, canvas, bend, () => closed, yerlestir(cekim?.yukari ?? YUKARI_EKSENLERI[0]),
      noktalar, cekim !== null);
    let eksen = 0;
    const e: Egitim = Object.assign(g, {
      ayar: { tier: 'quick' as const, maxFrames: 0, maxIters: 0, gpu: '', zayifGpu: false, entegreGpu: false },
      kapat: () => { bend.dispose(); kapat(); },
      devamEt: () => { throw new Error('Dosyadan açılan sahnede çekim kareleri yok; eğitim sürdürülemez.'); },
      cekimKalitesi: { bulanikOran: NaN, tabanOrani: NaN, donmeDerece: NaN, taranan: 0, bulanik: 0 },
      degerlendir: async () => [],
      kayitliKameralar: () => [],
      ...(cekim ? {} : { serbestAlan: 4 * uzaklik }),
      acilan: {
        n: d.n, toplam: d.toplam, renkAzaldi: d.shK < d.dosyaShK,
        yukariDegistir: cekim ? null : () => {
          eksen = (eksen + 1) % YUKARI_EKSENLERI.length;
          Object.assign(g, yerlestir(YUKARI_EKSENLERI[eksen]));
          g.kameraAyarla(g.kamera);
        },
      },
    });
    s.view.attach(canvas);
    s.view.setCamera(e.kamera);
    return e;
  } catch (error) {
    kapat();
    throw error;
  }
}

/**
 * Videodan eğitimi başlatır. `canvas` hazırlanınca canlı görüntü oraya
 * çizilir (eğitim sürerken sahne ekranda netleşir). Söz, eğitim BAŞLAYINCA
 * döner; bitiş `olay.bitti` ile gelir.
 */
export async function egitimBaslat(
  video: File,
  canvas: HTMLCanvasElement,
  olay: EgitimOlaylari,
  ayar?: EgitimAyari,
  signal?: AbortSignal,
  options?: {
    subjectOnly?: boolean;
    olcum?: OlcumKancasi;
    kamera?: KameraCozSecenekleri;
    geometri?: { kaynak: GezinmeDerinlikKaynagi };
    derinlikKisiti?: DerinlikKisitiSecenekleri;
    /** Run `yuzenleriTemizle` once training completes, before `olay.bitti`.
     *  Default `YUZEN_TEMIZLEME_VARSAYILAN`. */
    yuzenTemizle?: boolean;
    /** SfM sonrası, eğitimden önce kare başına pozlama/beyaz dengesi kazancı.
     *  Default `POZLAMA_DENGELEME_VARSAYILAN`. Ayrılan (ölçüm) karelerine
     *  UYGULANMAZ: hedefleri ham kalır. */
    pozlamaDengele?: boolean;
  },
): Promise<Egitim> {
  signal?.throwIfAborted();
  const secilen = ayar ?? await ayarSec();
  signal?.throwIfAborted();
  olay.ayar?.(secilen);
  // Dinamik: splat.js (+ mediabunny) yalnız eğitime basılınca iner.
  // @ts-expect-error vendored JS, tip dosyası yok
  const sj = await import('../../vendor/splat.js/index.js');
  signal?.throwIfAborted();
  const cozAyarlari = kameraCozAyarlari(options?.kamera);
  const kisit = options?.derinlikKisiti;
  if (kisit && (!(kisit.agirlik > 0) || !Number.isFinite(kisit.agirlik))) {
    throw new RangeError('Depth weight must be a positive finite number');
  }
  let bosAlan: BosAlan | undefined;
  let derinlikOzeti: Egitim['derinlikOzeti'];
  let gezinmeGuveni: GezinmeGuveni | undefined;
  let gezinmeHazirlikHatasi: string | undefined;
  let cekimKalitesi: CekimKalitesiOlcusu = { bulanikOran: NaN, tabanOrani: NaN, donmeDerece: NaN, taranan: 0, bulanik: 0 };
  const growRegion = kisit?.bolgesel
    ? (x: number, y: number, z: number) => bosAlan != null && durum(bosAlan, [x, y, z]) === 'dolu'
    : undefined;
  let son = performance.now();
  const hareket = () => { son = performance.now(); };

  olay.asama('kareler seçiliyor');
  const ex = await bekcili<{
    frames: { source: Blob; name: string; t: number }[];
    shots?: { start: number; end: number }[];
    shot?: { start: number; end: number } | null;
    analysis?: { t: number; blur?: boolean }[];
  }>(sj.extractSharpFrames(video, {
    maxFrames: secilen.maxFrames,
    ...cozAyarlari.kare,
    signal,
    backgroundSafe: true,
    onProgress: (p: { stage: string; done: number; total: number }) => {
      hareket();
      olay.asama(`kareler seçiliyor ${p.done}/${p.total}`);
    },
  }), () => son, 90_000, 'kareler seçiliyor', signal);
  signal?.throwIfAborted();
  // Video kesimle kurgulanmışsa (oda değişimi vb.) varsayılan seçici yalnız
  // en uzun çekimi tutar, gerisini sessizce atar — kullanıcı neden eksik
  // olduğunu bilemez. Tespit edildiyse bir kez bildir; tek çekimde sessiz kal.
  const cekimNot = cekimOzeti(ex);
  if (cekimNot) olay.asama(cekimNot);

  const ayrilanKareler = options?.olcum?.ayrilanKareler;
  const s = sj.createSession({
    ...egitimOturumAyari(secilen, options?.olcum?.egitim), sfm: { ...sj.solveTierOpts(secilen.tier), ...cozAyarlari.sfm },
    ...(kisit ? { depthWeight: kisit.agirlik } : {}),
    ...(growRegion ? { growRegion } : {}),
    // Explicit test set by frame name (session.js ~614-624): SfM still solves
    // their pose, training excludes them, `degerlendir()` scores them.
    ...(ayrilanKareler && ayrilanKareler.length ? { evalFrames: ayrilanKareler.map((k) => k.name) } : {}),
  });
  let closed = false;
  let complete = false;
  // Set once the cameras are solved; the bend is only reachable after training.
  let bendPivot: Vec3 = [0, 0, 0];
  const bend = createGaussianBendController(s, () => !closed && complete && !s.training,
    () => { if (s.view.camera) s.view.setCamera(s.view.camera); }, () => bendPivot);
  let trainWatch: ReturnType<typeof setInterval> | null = null;
  const clearWatch = () => {
    if (trainWatch !== null) clearInterval(trainWatch);
    trainWatch = null;
  };
  const close = () => {
    if (closed) return;
    closed = true;
    bend.dispose();
    clearWatch();
    signal?.removeEventListener('abort', close);
    s.pause();
    s.dispose();
  };
  signal?.addEventListener('abort', close, { once: true });
  if (signal?.aborted) {
    close();
    signal.throwIfAborted();
  }
  let sonMetrik: EgitimMetrik | null = null;
  let egitimNesnesi: Egitim | null = null;
  s.on('stage', (e: { stage: string; done?: number; total?: number }) => {
    if (closed) return;
    hareket();
    olay.asama(`${e.stage} ${e.done ?? ''}/${e.total ?? ''}`);
  });
  s.on('log', hareket);
  s.on('metrics', (m: EgitimMetrik) => {
    if (closed) return;
    hareket(); sonMetrik = m; olay.metrik(m);
  });
  s.on('event', (e: { kind: string }) => {
    if (closed) return;
    if (e.kind === 'train-complete') {
      complete = true;
      clearWatch();
      if (options?.olcum?.refineMarks) {
        const marks = (s.perf?.marks ?? []).filter((mark: { kind: string }) => mark.kind === 'refine')
          .map((mark: { iter: number; moved: number; grown: number; ms: number }) => ({ kind: 'refine' as const, ...mark }));
        options.olcum.refineMarks(marks, s.trainer.n, s.trainer.cap);
      }
      const bitir = () => { if (!closed) olay.bitti(sonMetrik); };
      if (!(options?.yuzenTemizle ?? YUZEN_TEMIZLEME_VARSAYILAN) || !egitimNesnesi) { bitir(); return; }
      // Optional cleanup must never cost the user a finished run.
      egitimNesnesi.yuzenleriTemizle().then(
        ({ sonuc }) => { if (!closed) olay.asama(`yüzen temizleme: ${sonuc.indeksler.length}/${sonuc.canli} Gaussian silindi`); },
        (error) => { if (!closed) olay.asama(`yüzen temizleme atlandı (${error instanceof Error ? error.message : String(error)})`); },
      ).finally(bitir);
      return;
    }
    if (e.kind === 'device-lost') {
      olay.hata(new Error('GPU cihazı kayboldu — eğitim durdu. Sayfayı yenile.'));
      close();
    }
    if (e.kind === 'train-error') {
      olay.hata((e as { error?: Error }).error ?? new Error('Eğitim döngüsü durdu'));
      close();
    }
  });

  const BEKCI_MS = 90_000;
  // Frame name -> video timestamp, for `kayitliKameralar()`.
  const kareZamani = new Map<string, number>();
  let releaseMasks: (() => void) | null = null;
  let maskAbort: AbortController | null = null;
  const armTrainWatch = () => {
    clearWatch();
    trainWatch = setInterval(() => {
      if (closed || !s.training) { clearWatch(); return; }
      if (performance.now() - son > BEKCI_MS) {
        olay.hata(new Error('Eğitim 90 sn ilerlemedi — GPU veya arka sekme zamanlayıcısı durmuş olabilir. Eğitimi yeniden başlat.'));
        close();
      }
    }, 1000);
  };
  try {
    // Held-out frames merge in BEFORE subjectOnly prep so they get the same
    // mask treatment as extracted frames when that path runs; with no held-out
    // frames `trainingFrames` is `ex.frames` itself (unchanged default path).
    let trainingFrames = olcumKareleriniBirlestir(ex.frames, ayrilanKareler);
    for (const f of trainingFrames) kareZamani.set(f.name, f.t);
    if (options?.subjectOnly) {
      // Masks run before SfM allocates its training GPU device. The IS-Net
      // inference uses the app's WebGPU queue; nesting it inside a GPU job
      // would deadlock because that queue is deliberately non-reentrant.
      maskAbort = new AbortController();
      const maskSignal = signal
        ? AbortSignal.any([signal, maskAbort.signal])
        : maskAbort.signal;
      const toplamKare = trainingFrames.length;
      const prepared = await bekcili(
        prepareSubjectFrames(trainingFrames, segmentForeground, maskSignal, (done, total, skipped) => {
          hareket();
          olay.asama(`nesne maskeleri ${done}/${total}${skipped ? ` · ${skipped} atlandı` : ''}`);
        }),
        () => son, BEKCI_MS, 'nesne maskeleri', maskSignal,
      );
      trainingFrames = prepared.frames;
      releaseMasks = prepared.release;
      olay.asama(`nesne maskeleri hazır · ${prepared.frames.length}/${toplamKare} kare · ` +
        `${prepared.skipped} atlandı`);
    }
    await bekcili(s.load(trainingFrames, { signal }), () => son, BEKCI_MS, 'kareler yükleniyor', signal);
    // decodeFrames has copied the matte into each Frame.alpha; releasing the
    // temporary canvases here keeps 24-40 high-resolution masks out of RAM.
    releaseMasks?.();
    releaseMasks = null;
    await bekcili(s.solve({ signal }), () => son, BEKCI_MS, 'kamera pozu (SfM)', signal);
    const ayrilanIdx = new Set<number>((s.frames as { name: string }[]).flatMap((f, i) =>
      ayrilanKareler?.some((k) => k.name === f.name) ? [i] : []));
    const egitimCamlari = (s.recon.cams as { imgIdx: number; R: number[]; t: number[] }[])
      .filter((c) => !ayrilanIdx.has(c.imgIdx));
    const sfmNoktalari: Vec3[] = s.recon.points.map((p: { X: Vec3 }) => p.X);
    const bul = bulanikOrani(ex);
    cekimKalitesi = { ...cekimGeometrisi(egitimCamlari, sfmNoktalari), bulanikOran: bul.oran, taranan: bul.taranan, bulanik: bul.bulanik };
    olay.asama(`çekim: ${bul.bulanik}/${bul.taranan} kare bulanık işaretli · taban/derinlik ${cekimKalitesi.tabanOrani.toFixed(3)} · dönme ${cekimKalitesi.donmeDerece.toFixed(0)}°`);
    if (options?.pozlamaDengele ?? POZLAMA_DENGELEME_VARSAYILAN) {
      // Hedef görüntüler (frame.rgb) seed() GPU'ya yüklemeden önce düzeltilir.
      const kareler = s.frames as { rgb: Float32Array | null; fw: number; fh: number; sampleColor(x: number, y: number): number[] }[];
      const d = pozlamaKazanclari(gozlemleriTopla(kareler, s.recon.cams, sfmNoktalari, ayrilanIdx), kareler.length);
      let olculen = 0, enBuyukSapma = 0;
      d.kazanc.forEach((g, i) => {
        if (!d.olculen[i] || ayrilanIdx.has(i) || !kareler[i].rgb) return;
        kazancUygula(kareler[i].rgb!, g);
        olculen++;
        for (const v of g) enBuyukSapma = Math.max(enBuyukSapma, Math.abs(Math.log(v)));
      });
      cekimKalitesi.pozlama = { kare: kareler.length - ayrilanIdx.size, olculen, enBuyukSapma: Math.expm1(enBuyukSapma), kazanclar: d.kazanc };
      olay.asama(`pozlama dengeleme: ${olculen} kare · en büyük düzeltme %${(Math.expm1(enBuyukSapma) * 100).toFixed(1)}`);
    }
    const kaynak = kisit?.kaynak ?? options?.geometri?.kaynak;
    if (kaynak) {
      olay.asama('derinlik ve boş alan hazırlanıyor');
      try {
        const result = await bekcili(gezinmeDerinligiHazirla(
          s.frames, s.recon.cams.filter((c: { imgIdx: number }) =>
            !ayrilanKareler?.some((f) => f.name === s.frames[c.imgIdx]?.name)),
          s.recon.points.map((p: { X: Vec3 }) => p.X),
          s._camerasUp(), kaynak, kareZamani,
          (done, total) => { hareket(); olay.asama(`derinlik ${done}/${total}`); }, signal,
        ), () => son, BEKCI_MS, 'derinlik ve boş alan', signal);
        bosAlan = result.alan;
        gezinmeGuveni = result.guven;
        derinlikOzeti = { hizaliKare: result.hizaliKare, gecerliPiksel: result.gecerliPiksel };
        olay.asama(`derinlik: ${result.hizaliKare} kare, ${result.gecerliPiksel} tutarlı piksel`);
      } catch (error) {
        // Geometry is an optional navigation aid. Do not discard a completed
        // 3DGS training run because depth alignment or its grid failed.
        if (signal?.aborted || kisit?.kaynak) throw error;
        gezinmeHazirlikHatasi = error instanceof Error ? error.message : String(error);
        olay.asama(`gezilebilir alan hazırlanamadı; yörünge modu kullanılacak (${gezinmeHazirlikHatasi})`);
      }
    }
    await bekcili(s.seed(), () => son, BEKCI_MS, 'Gaussian tohumlama', signal);
    signal?.throwIfAborted();
  } catch (e) {
    maskAbort?.abort();
    releaseMasks?.();
    try { close(); } catch { /* the GPU may already be gone */ }
    throw e;
  }

  try {
    // Başlangıç kamerası: ilk eğitim karesinin pozu, kanvas çözünürlüğüne ölçekli.
    const meta: GsKamera = s.trainer.camMeta[0];
    const olcek = canvas.width / meta.w;
    canvas.height = Math.round(meta.h * olcek);
    const kamera = kameraOlcekle(meta, olcek);
    s.view.attach(canvas);
    s.view.setCamera(kamera);
    const noktalar: Vec3[] = s.recon.points.map((p: { X: Vec3 }) => p.X);
    // Held-out cameras drive `degerlendir()` only; they must not skew the
    // pivot, the navigation bound or the capture-shape classifier (fed by
    // `pivot`, `pozlar` and `kameralar`). Identified by frame NAME (imgIdx -> s.frames[..].name),
    // since camMeta/recon.cams indices renumber once excluded cams exist.
    const ayrilanAdlari = new Set((ayrilanKareler ?? []).map((k) => k.name));
    const ayrilanMi = (imgIdx: number) => ayrilanAdlari.has(s.frames[imgIdx]?.name);
    const pivot = bakisMerkezi(s.recon.cams.filter((c: { imgIdx: number }) => !ayrilanMi(c.imgIdx)),
      medyanNokta(noktalar));
    bendPivot = pivot;
    const { g, efektleriSifirla } = sahneGorunumu(s, canvas, bend, () => closed, {
      kamera,
      pivot,
      kameralar: [...s.recon.cams].filter((c: { imgIdx: number }) => !ayrilanMi(c.imgIdx))
        .sort((a: { imgIdx: number }, b: { imgIdx: number }) => a.imgIdx - b.imgIdx).map(kameraMerkezi),
      pozlar: [...s.trainer.camMeta as (GsKamera & { imgIdx: number })[]].filter((m) => !ayrilanMi(m.imgIdx))
        .sort((a, b) => a.imgIdx - b.imgIdx)
        .map((m) => kameraOlcekle(m, olcek)),
      yukari: s._camerasUp(),
    }, noktalar, true);

    const e: Egitim = Object.assign(g, {
      ayar: secilen,
      kapat: close,
      devamEt: (moreIters?: number) => {
        if (closed) throw new Error('Training session is closed');
        if (!complete) throw new Error('Training has not finished yet');
        // Validate first: restoreForTraining rewrites the GPU buffer, and a
        // rejected resume would leave it reset while the UI still shows the deform.
        egitimDevamEtKontrol(s, moreIters);
        bend.restoreForTraining();
        efektleriSifirla();
        complete = false;
        try {
          const target = egitimDevamEt(s, secilen, moreIters);
          hareket();
          armTrainWatch();
          return target;
        } catch (error) {
          complete = true;
          throw error;
        }
      },
      ...(bosAlan ? { bosAlan } : {}),
      ...(derinlikOzeti ? { derinlikOzeti } : {}),
      ...(gezinmeGuveni ? { gezinmeGuveni } : {}),
      ...(gezinmeHazirlikHatasi ? { gezinmeHazirlikHatasi } : {}),
      cekimKalitesi,
      degerlendir: async () => {
        if (closed) throw new Error('Training session is closed');
        const sonuc: { ad: string; kamera: GsKamera; psnr: number }[] = [];
        for (const ci of s.testCams as number[]) {
          const meta = s.trainer.camMeta[ci] as GsKamera & { imgIdx: number };
          const ad: string | undefined = s.frames[meta.imgIdx]?.name;
          if (ad == null || !ayrilanAdlari.has(ad)) continue;
          sonuc.push({ ad, kamera: kameraOlcekle(meta, olcek), psnr: await s.trainer.evalCamPsnr(ci) });
        }
        return sonuc;
      },
      kayitliKameralar: () => {
        if (closed) throw new Error('Training session is closed');
        return (s.trainer.camMeta as (GsKamera & { imgIdx: number })[]).map((m) => {
          const ad: string = s.frames[m.imgIdx]?.name ?? '';
          return { ad, t: kareZamani.get(ad) ?? NaN, ayrilan: ayrilanMi(m.imgIdx), kamera: kameraOlcekle(m, olcek) };
        }).sort((a, b) => (Number.isNaN(a.t) ? Infinity : a.t) - (Number.isNaN(b.t) ? Infinity : b.t) || 0);
      },
    });
    signal?.throwIfAborted();
    egitimNesnesi = e;
    s.start();
    armTrainWatch();
    return e;
  } catch (error) {
    close();
    throw error;
  }
}

export function kameraOlcekle(m: GsKamera, k: number): GsKamera {
  return {
    R: [...m.R], t: [...m.t],
    f: m.f * k, ...(m.fy != null ? { fy: m.fy * k } : {}),
    cx: m.cx * k, cy: m.cy * k,
    w: Math.round(m.w * k), h: Math.round(m.h * k),
  };
}

/**
 * `k`'s lens for a picture of another size and shape. The whole original frame stays in view; a wider or taller shape
 * shows more around it, up to about 90° across, because edges stretch beyond that.
 */
export function kadrajaSigdir(k: GsKamera, w: number, h: number): Pick<GsKamera, 'f' | 'fy' | 'cx' | 'cy' | 'w' | 'h'> {
  const sigan = Math.min(w / k.w, h / k.h), dolan = Math.max(w / k.w, h / k.h);
  const o = Math.max(sigan, Math.min(dolan, Math.max(w, h) / (2 * k.f)));
  return {
    f: k.f * o, fy: (k.fy ?? k.f) * o,
    cx: w / 2 + (k.cx - k.w / 2) * o, cy: h / 2 + (k.cy - k.h / 2) * o, w, h,
  };
}

/** Level camera at `C` looking along `f` (horizon perpendicular to `yukari`),
 *  with `taban`'s intrinsics. */
export function bakanKamera(taban: GsKamera, C: Vec3, f: Vec3, yukari: Vec3): GsKamera {
  const birim = (v: Vec3): Vec3 => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
  const dis = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const z = birim(f);
  const x = birim(dis([-yukari[0], -yukari[1], -yukari[2]], z));
  const y = dis(z, x);
  const R = [...x, ...y, ...z];
  return { ...taban, R, t: [0, 1, 2].map((r) => -(R[r * 3] * C[0] + R[r * 3 + 1] * C[1] + R[r * 3 + 2] * C[2])) };
}

export function medyanNokta(pts: Vec3[]): Vec3 {
  if (pts.length === 0) return [0, 0, 0];
  const med = (i: 0 | 1 | 2) => {
    const v = pts.map((p) => p[i]).sort((a, b) => a - b);
    return v[v.length >> 1];
  };
  return [med(0), med(1), med(2)];
}

/**
 * Kamera bakış eksenlerine (en küçük kareler) en yakın nokta. Bir nesnenin
 * etrafında dönen çekimde bu nesnenin kendisidir — nokta medyanı ise çoğu
 * zaman uzak arka plana (tepe, gökyüzü sınırı) düşer ve yörünge sahneden
 * savrulur. Eksenler paralelse (ileri yürüyen video) sistem tekil olur:
 * `yedek` döner.
 */
export function bakisMerkezi(cams: { R: number[]; t: number[] }[], yedek: Vec3): Vec3 {
  // Σ (I − d dᵀ) P = Σ (I − d dᵀ) C
  const A = new Array(9).fill(0);
  const b = [0, 0, 0];
  for (const c of cams) {
    const d: Vec3 = [c.R[6], c.R[7], c.R[8]]; // R'nin 2. satırı = bakış yönü (dünya)
    const C = kameraMerkezi(c as GsKamera);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      const m = (i === j ? 1 : 0) - d[i] * d[j];
      A[i * 3 + j] += m;
      b[i] += m * C[j];
    }
  }
  const det =
    A[0] * (A[4] * A[8] - A[5] * A[7]) - A[1] * (A[3] * A[8] - A[5] * A[6]) + A[2] * (A[3] * A[7] - A[4] * A[6]);
  // ponytail: tekillik eşiği kaba (kamera sayısına göre ölçekli); yanlış
  // pivot yalnız döndürme hissini bozar, görüntüyü değil.
  if (Math.abs(det) < 1e-3 * cams.length ** 3) return yedek;
  const inv = [
    A[4] * A[8] - A[5] * A[7], A[2] * A[7] - A[1] * A[8], A[1] * A[5] - A[2] * A[4],
    A[5] * A[6] - A[3] * A[8], A[0] * A[8] - A[2] * A[6], A[2] * A[3] - A[0] * A[5],
    A[3] * A[7] - A[4] * A[6], A[1] * A[6] - A[0] * A[7], A[0] * A[4] - A[1] * A[3],
  ].map((v) => v / det);
  return uygula(inv, b as Vec3);
}

// ── yörünge matematiği (satır sıralı 3×3) ────────────────────────────────

/** Rodrigues: birim eksen etrafında açı kadar dönme. */
function donme(ax: Vec3, a: number): number[] {
  const [x, y, z] = ax;
  const c = Math.cos(a), s = Math.sin(a), k = 1 - c;
  return [
    c + x * x * k, x * y * k - z * s, x * z * k + y * s,
    y * x * k + z * s, c + y * y * k, y * z * k - x * s,
    z * x * k - y * s, z * y * k + x * s, c + z * z * k,
  ];
}

function carp(A: number[], B: number[]): number[] {
  const o = new Array(9).fill(0);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) o[i * 3 + j] += A[i * 3 + k] * B[k * 3 + j];
  return o;
}

const devrik = (A: number[]) => [A[0], A[3], A[6], A[1], A[4], A[7], A[2], A[5], A[8]];
const uygula = (A: number[], v: Vec3): Vec3 => [
  A[0] * v[0] + A[1] * v[1] + A[2] * v[2],
  A[3] * v[0] + A[4] * v[1] + A[5] * v[2],
  A[6] * v[0] + A[7] * v[1] + A[8] * v[2],
];

/** Kamera merkezi C = −Rᵀt. */
export function kameraMerkezi(k: GsKamera): Vec3 {
  const c = uygula(devrik(k.R), k.t as Vec3);
  return [-c[0], -c[1], -c[2]];
}

/**
 * Çekim geometrisi (saf): taban oranı = en uzak iki kamera merkezi /
 * medyan sahne derinliği (gezinmeDerinligi ile aynı tanım, ama derinlik
 * modeli GEREKMEZ — yalnız SfM), dönme = bakış eksenleri (R'nin 2. satırı)
 * arasındaki en büyük açı. Nokta yoksa taban oranı NaN (bilinmiyor).
 */
export function cekimGeometrisi(
  kameralar: readonly { R: ArrayLike<number>; t: ArrayLike<number> }[], noktalar: readonly Vec3[],
): { tabanOrani: number; donmeDerece: number } {
  const merkez = kameralar.map((k) => kameraMerkezi({ R: Array.from(k.R), t: Array.from(k.t) } as GsKamera));
  let taban = 0, enKucukCos = 1;
  for (let i = 0; i < kameralar.length; i++) for (let j = i + 1; j < kameralar.length; j++) {
    taban = Math.max(taban, Math.hypot(merkez[i][0] - merkez[j][0], merkez[i][1] - merkez[j][1], merkez[i][2] - merkez[j][2]));
    const a = kameralar[i].R, b = kameralar[j].R;
    enKucukCos = Math.min(enKucukCos, a[6] * b[6] + a[7] * b[7] + a[8] * b[8]);
  }
  const derinlik: number[] = [];
  const adim = Math.max(1, Math.ceil(noktalar.length / 1000));
  for (const { R, t } of kameralar) for (let i = 0; i < noktalar.length; i += adim) {
    const p = noktalar[i];
    const z = R[6] * p[0] + R[7] * p[1] + R[8] * p[2] + t[2];
    if (Number.isFinite(z) && z > 0) derinlik.push(z);
  }
  derinlik.sort((x, y) => x - y);
  const med = derinlik.length ? derinlik[derinlik.length >> 1] : NaN;
  return {
    tabanOrani: med > 0 ? taban / med : NaN,
    donmeDerece: Math.acos(Math.max(-1, Math.min(1, enKucukCos))) * 180 / Math.PI,
  };
}

/**
 * Kamerayı pivot etrafında katı döndürür: önce `yukari` ekseninde `yaw`,
 * sonra kameranın sağ ekseninde `pitch`; `yakinlas` < 1 pivota yaklaştırır.
 * Kamera Q ile taşınınca: R' = R·Qᵀ, C' = P + Q(C − P), t' = −R'C'.
 */
export function yorunge(k: GsKamera, pivot: Vec3, yukari: Vec3, yaw: number, pitch: number, yakinlas = 1): GsKamera {
  const sag: Vec3 = [k.R[0], k.R[1], k.R[2]]; // R'nin 0. satırı = kamera x ekseni (dünyada)
  const Q = carp(donme(sag, pitch), donme(yukari, yaw));
  const C = kameraMerkezi(k);
  const d = uygula(Q, [C[0] - pivot[0], C[1] - pivot[1], C[2] - pivot[2]]);
  const C2: Vec3 = [pivot[0] + d[0] * yakinlas, pivot[1] + d[1] * yakinlas, pivot[2] + d[2] * yakinlas];
  const R2 = carp(k.R, devrik(Q));
  const t2 = uygula(R2, C2);
  return { ...k, R: R2, t: [-t2[0], -t2[1], -t2[2]] };
}
