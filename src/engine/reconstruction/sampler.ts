import { computeReferenceVideoBody, pencereyeTasi, type OrneklemePenceresi } from './videoReferenceSampling.ts';
import { MASK_DILATE_RADIUS } from './silhouette.ts';
/**
 * PARÇACIK SAMPLER (veri katmanı, CPU).
 *
 * Önceki turun %60/%25/%15 bütçe ayırması (ön/arka yüz + duvar) 384×384
 * ızgarasından sırayla satır/indeks çaldığı için GPGPU parçacık mimarisinde
 * ön yüzeyde yatay boşluklar ve yırtılmalar oluşuyordu — 2B grid uzamsal
 * olarak bölünemez. Bütçe ayırma tamamen kaldırıldı: 147.456 parçacığın
 * TAMAMI ön yüzeyde 1:1 kesintisiz grid olarak örneklenir (her texel kendi
 * grid konumunda, aUv sürekliliği bozulmaz, hiçbir piksel/satır sökülmez).
 *
 * Derinlik detayı depth.ts'te üretilir (ROI stretch + Sobel kabartma); bu
 * modül yalnızca grid'i örnekler:
 *   z = (d − 0.5)·zSpan + kavis + kenar dökümü,
 * zSpan = ANATOMIC_DEPTH_RATIO · 2 · min(rx, ry) — SİLÜET ORANLI derinlik
 * uzamı (siluet yoksa eski sabit `range`). Ön plan dalındaki z uzayı
 * sabitlerinin TAMAMI zUnit = zSpan/2 ile ölçeklenir (EDGE_WALL_Z,
 * THIN_SHELL_Z, kavis); ARKA PLAN dalı ölçeklenmez — duvar `range` ve
 * BACKDROP_Z_PIN ile geride kalır.
 * Kavis EVRENSELDİR (subject-agnostic): Z_kavis = α · zUnit · sqrt(max(0, 1 − R²)) ·
 * w_fg — elipsoit, dünya merkezine oturur ve ön plan maskesiyle (w_fg)
 * sınırlanır; kafa/insan varsayımı yoktur, her tür özne (nesne, araç,
 * manzara) aynı yüzey kavisleştirmesini alır. Yandan bakıldığında tek
 * katman hissini azaltmak için siluet SINIRININ (boundaryDistance haritası)
 * iç bandındaki parçacıklar EDGE_WALL_Z'ye yumuşak lerp ile arkaya DÖKÜLÜR —
 * ∂M'den içeri gittikçe azalan kademeli dolgu; merkezden dışa elipsoidal
 * sönümlemeyle arkada dik kutu değil oval kaide oluşur. Kadraj (grid)
 * kenarları sınır DEĞİLDİR: çerçevenin kestiği siluet düz kalır, prizma
 * duvarı oluşmaz (silhouette.ts kararı).
 *
 * GPU transferi yapmaz; çıktı N×4 xyzα'dır: w kanalı texel sahibinin tohumu
 * değil, İKİ SEVİYELİ OPAKLIKTIR (Tur 11: w = 1 ön plan, w = BACKDROP_OPACITY
 * arka plan — 0 yoktur, her texel nokta taşır). α, depth değerinden değil
 * GEOMETRİK SİLUETTEN gelir
 * (silhouette.ts: delik doldurma + bileşen analizi + sert binary maske) —
 * yüzdeki koyu gölgeler/siyah saç siluet içinde kaldıkça α = 0 yapılmaz.
 *  TUR 9 (TARİHÇE — Tur 11'de AŞILDI): arka plan pikselleri için nokta
 *  üretilmezdi; maske = 0 texel ölüydü: (x, y, 0, 0), depth/kavis/döküm
 *  hesabı atlanırdı; siluet sınırı sert bıçak kesimiydi.
 *  TUR 10: (a) İNCE KABUK — en dış siluet pikselleri ön yüzlerinin en az
 *  THIN_SHELL_Z (0.05) arkasına düşer; profil açısında kağıt inceliğinde iç
 *  boşluk görünmez. (b) 2-KATMANLI MİMARİ — oklüzyon deliğini (öznenin
 *  arkasındaki boşluk) doldurmak için AYRI arka plan katmanı üretilir
 *  (sampleBackdropPositions): siluet bölgesi, çevredeki gerçek arka plandan
 *  push-pull inpaint edilmiş duvar derinliğinde BACKDROP_OPACITY (0.4) ile
 *  noktalar taşır; yana dönüşte zifiri siyah boşluk yerine yumuşak duvar
 *  devamı görünür. Ön plan sert binary sözleşmesi DEĞİŞMEZ — katman ayrı
 *  texture'da yaşar.
 *  TUR 11 (tek buffer): 2-katmanlı mimari KALDIRILDI. Maske = 0 texel artık
 *  ÖLÜ DEĞİLDİR — her texel nokta taşır: siluet içi ön plan (w = 1, kendi
 *  derinliği/kavisi), siluet dışı ARKA PLAN noktası (w = BACKDROP_OPACITY,
 *  gerçek arka plan derinliği, sabit BACKDROP_Z_PIN arkada). Ayrı backdrop
 *  texture'ı, render'da material/uPositions takası ve BACKDROP_Z_PUSH ile
 *  oynamak ortadan kalktı: fg + bg TEK GPGPU buffer'ında yaşar, render tek
 *  draw call'dır. Arka plan texel'leri fotoğrafın GERÇEK arka plan
 *  pikselleri olduğu için sampler'ın nokta katmanında inpaint'e gerek yoktur —
 *  renkler uImageTexture (sampleImageGrid) ile aynı remap üzerinden fotoğraftan
 *  gelir. Öznenin ARKASINDAKİ açılma boşlukları Engine'in ayrı, düşük
 *  çözünürlüklü ve maskeli photo-backdrop düzleminde tamamlanır; bu düzlem
 *  sampler/GPGPU grid'ini veya fotoğrafın ön plan renklerini değiştirmez.
 * Boyut/karakter jitter'ı için tohum üretimi render shader'larına
 * aUv hash'i olarak taşındı (pointCloudMaterial.ts, asciiMaterial.ts).
 * Sözleşmeler (ARCHITECTURE.md): aUv grid, y-flip (yalnızca upload'da),
 * z ∈ [-1, +1].
 */

import { buildSilhouette, localThickness } from './silhouette.ts';
import { resampleVideoDepthEdges, type VideoGuideMask } from './videoDepthEdges.ts';

export const VOLUME_GRID_SIZE = 384;

/**
 * ANATOMİK DERİNLİK ORANI: efektif z uzamı, siluetin DÜNYA yarı-eksenlerinin
 * küçüğüne oranlanır — zSpan = ANATOMIC_DEPTH_RATIO · 2 · min(rx, ry).
 *
 * Eskiden z uzamı sabit `range` (2) idi: derinlik uzamı HER ZAMAN bulut
 * yüksekliğinin tamamıydı, yani 25 cm derinliğindeki bir büst boyu kadar
 * derin çiziliyordu (kullanıcı şikâyeti: "kafa üstü anatomik olmayacak kadar
 * dışarı fırlıyor"). 0.7 oranı, gerçek bir gövdenin derinliğinin en dar
 * silüet eksenine yakın olduğu gözleminden gelir; ölçü siluetten okunduğu
 * için özne-agnostiktir (kafa/insan varsayımı yok).
 *
 * Siluet yoksa (body = null) ESKİ DAVRANIŞ korunur: zSpan = range.
 */
export const ANATOMIC_DEPTH_RATIO = 0.7;

/**
 * Kenar dökümü hedef z'si: siluet sınırındaki band arkaya doğru çekilir
 * (yan bakışta ön yüzeyin arkasındaki boşluk yerine dolu kütle görünür).
 */
export const EDGE_WALL_Z = -0.8;

/**
 * İnce kabuk (Tur 10): en dış siluet pikselleri ön yüzlerinin (döküm öncesi
 * z) en az bu kadar ARKASINA düşer — profil açısında kağıt inceliğinde iç
 * boşluk görünmez. Kadraj kenarı sönümü dökümü zayıflatan bölgelerde bile
 * kabuk garantilidir.
 */
export const THIN_SHELL_Z = 0.05;
/** İnce kabuk bandı: siluet sınırına bu kadar yakın (piksel) pikseller kabuğa girer. */
const THIN_SHELL_PX = 3;

/**
 * Arka plan noktası opaklığı (Tur 11 — tek buffer): siluet DIŞINDAKİ her
 * texel bir arka plan noktası taşır (w = BACKDROP_OPACITY). Ön plan (1.0)
 * ile aynı grid'de, aynı texture'da yaşar; render shader'ı w'yi alpha
 * çarpanı yapar. 0.4 = duvar belirgin ama öznenin önüne geçmez.
 */
export const BACKDROP_OPACITY = 0.4;
/**
 * VIDEO backdrop opacity. Video dims outside-mask pixels instead of hiding
 * them. THE single attenuation point: the sampler writes this value into w and
 * the fragment shaders multiply alpha by vOpacity exactly once (no second
 * constant, and the photo-style `col *= 0.4` darkening is skipped for video),
 * so the effect is never squared. 0.2 is a tunable starting value, not proven
 * optimal (see docs/benchmarks/video-depth-reference.md).
 */
export const VIDEO_BACKDROP_OPACITY = 0.2;
/**
 * Arka plan düzlemi sabiti (Tur 11): arka plan noktalarının z'si
 * (d − 0.5)·range − BACKDROP_Z_PIN olarak SABİTLENİR — duvar, ön plan
 * kabuğunun kenar dökümüyle aynı z düzlemine düşüp parıldamasın diye tüm
 * grid için arka sınıra sabit mesafede tutulur. Ayar kolu DEĞİLDİR (Tur 11
 * kararı): katmanlar tek buffer'da olduğundan z uyumsuzluğu kaynağı yoktur.
 */
const BACKDROP_Z_PIN = 0.15;

/**
 * Kenar dökümü yarıçapı (siluet bbox yarı eksenlerinin min'ine oran):
 * d1 = BACK_FILL_DEPTH · min(rx, ry) içindeki parçacıklar sınıra yaklaştıkça
 * arkaya dökülür; sınırın ötesinde kalan gövde içi (yüz, alın) dokunulmaz.
 */
const BACK_FILL_DEPTH = 0.35;
/**
 * Local edge fill (photo): the fill may push a part back by at most this share of the part's own
 * half-width. Without it the band and the push are sized from the whole body, so an arm, a neck
 * or a shoulder sits entirely inside the band and is shoved toward the back wall (measured
 * against MoGe-2 on 5 photos: the edge band ended 13-35 px behind the reference).
 * ponytail: one ratio for limbs (round, ~1) and torso (~0.6); split if a part reads too flat.
 */
export const LOCAL_FILL_ROLL = 0.5;

const DEFAULT_WORLD_HEIGHT = 2;
const DEFAULT_DEPTH_RANGE = 2;
const DEFAULT_CURVATURE = 0.1;
/**
 * Oval kaide sönümü: arka dökümün gücü figürün ağırlık merkezinden dışarı
 * doğru elipsoidal sönümlenir — merkezde tam, kenarlara doğru BUST_ROUND
 * oranında sığlaşır (dik kutu duvarı yerine oval kaide).
 */
const BUST_ROUND = 0.5;
/** Elipsoidal sönümün başladığı normalize mesafe (bbox yarı ekseni cinsinden). */
const BUST_FADE_LO = 0.55;
/** Elipsoidal sönümün tamamlandığı normalize mesafe. */
const BUST_FADE_HI = 1.15;
/** Sönümde dikey bileşenin ağırlığı: üst/alt kenarlar yanlardan önce sığlaşır. */
const BUST_VERT_WEIGHT = 0.65;

/** Ön plan maskesi (kavis eşiği): w_fg = smoothstep(0.2, 0.7, depth). */
const FG_MASK_NEAR = 0.2;
const FG_MASK_FAR = 0.7;

/**
 * Önem tabanlı örnekleme güvenlik sınırları: arka plan yoğunluğu ortalamanın
 * %15'inin altına düşmez, ön plan (yüz) yoğunluğu standart gridin en fazla
 * 2.5 katı olur (buffers.ts'teki SAMPLE_MIN/MAX_DENSITY ile aynı değerler).
 */
const SAMPLE_MIN_DENSITY = 0.15;
const SAMPLE_MAX_DENSITY = 2.5;

/**
 * Fg maskesi (segmentation) önem ağırlığı (Gün B): depth+center+contrast
 * formülüne maskenin kattığı ek terim. Maske = 1 ön plan bölgesi → +0.4
 * önem — "yüz/ön plan" garantisi; duvara yapışık özne veya derinlik
 * ayrımı yapan arka plan maskenin güveniyle yoğunlaşır. Yoğunluk ortalama
 * normalizasyonu + SAMPLE_MIN/MAX_DENSITY clamp'ı arkasından geçtiği için
 * skala güvenlidir.
 */
const FG_IMPORTANCE_WEIGHT = 0.4;

import { applyLayerGap, type DepthLayers } from './layers.ts';

export interface VolumeSampleOptions {
  /** Write into this array (length gridSize² × 4) instead of allocating one; it is returned. */
  target?: Float32Array;
  layers?: DepthLayers;
  layerGap?: number;
  /** Grid boyutu (kare). Varsayılan 384. */
  gridSize?: number;
  /** Bulut dünya yüksekliği. Varsayılan 2 (POINTS_WORLD_HEIGHT). */
  worldHeight?: number;
  /** z aralığı (POINTS_DEPTH_RANGE). Varsayılan 2. */
  depthRange?: number;
  /** Elipsoit kavis şiddeti (α). 0 = düz. Varsayılan 0.1. */
  curvature?: number;
  /**
   * Ön plan nesne maskesi (0..1, depth ile aynı çözünürlük/boyut): siluete
   * AND edilir — yalnızca maske ≥ 0.5 olan pikseller ön plan adayıdır.
   * Opsiyonel (segmentation.ts çıktısı).
   */
  foregroundMask?: Float32Array;
  /**
   * Önem tabanlı örnekleme — OPT-IN (varsayılan KAPALI). The remap bends only
   * the SAMPLING coordinate; world xy stays on the uniform grid. A dense
   * (important) region therefore gets MAGNIFIED in x/y while z is unchanged:
   * a centered photo bust came out ~1.8x wider and half as deep relative to
   * its width in every render mode. Downstream (splat radius/normals, point
   * size) assumes uniform grid spacing, so geometry-true output needs it off.
   */
  importanceSampling?: boolean;
  /** A video is a complete scene; its mask affects opacity but never geometry. */
  /** `aspect`: kaynak video en-boyu (derinlik ızgarasınınki değil). */
  fullFrame?: { cameraDistance: number; aspect?: number; projectInShader?: boolean };
  /** Reference anatomical video path; photo behaviour is unchanged. */
  /** depthRatio: zSpan = ratio · 2 · rx (default VIDEO_DEPTH_RATIO, the reference value). */
  referenceVideo?: { aspect: number; depthRatio?: number };
  samplingWindow?: OrneklemePenceresi | null;
  /** Video-only edge cleanup strength (0 = off, 1..4 = 1..2 source pixels). */
  videoEdgeCleanup?: number;
  /** Confidence in propagated video depth, at the input depth resolution. */
  videoFlowConfidence?: Float32Array;
  /** Original-resolution segmentation for subpixel contour placement. */
  videoGuideMask?: VideoGuideMask;
  /** Photo only: hide contour pixels that sit on the far side of a depth edge, and keep the two sides of a step apart. */
  photoEdgeCull?: boolean;
  /**
   * 0..1 at the input depth resolution: 1 switches the edge fill off. The fill band is sized
   * from the whole body (BACK_FILL_DEPTH), so on a bust it reaches across the face and bends
   * the cheeks back a second time on top of the face relief's physical shape (sana.jpg: face
   * depth 1.8x the face mesh). The face relief weight is passed here.
   */
  edgeFillGuard?: Float32Array;
  /** Photo only: size the edge fill from each part's own half-width (see LOCAL_FILL_ROLL). */
  localEdgeFill?: boolean;
  /** Photo only: measured world depth of the subject (separatedSpan) instead of the silhouette's guess. */
  zSpan?: number;
}

/**
 * Depth haritasından 3B parçacık konumlarını üretir. Çıktı: N×4 Float32Array
 * (parçacık başına x, y, z, α). Grid 1:1 kesintisizdir: texel (i,j)'nin xy'si
 * kendi grid konumudur; önem remap'i yalnızca hangi depth pikselinin
 * örneklendiğini büker.
 *
 * w kanalı (α): GEOMETRİK siluetten (silhouette.ts) örneklenen SERT BINARY
 * opaklık — delik doldurma sonrası siluet içi 1, dışı tam 0. Arka plan
 * texel'leri ÖLÜ DEĞİLDİR (Tur 11): siluet dışı her texel, gerçek arka
 * plan derinliğinde BACKDROP_Z_PIN arkada ve BACKDROP_OPACITY opaklıkla
 * bir nokta taşır — tek buffer, render tek draw call.
 */
export function sampleVolumePositions(
  depth: Float32Array,
  depthWidth: number,
  depthHeight: number,
  opts: VolumeSampleOptions = {},
): Float32Array {
  const grid = opts.gridSize ?? VOLUME_GRID_SIZE;
  const n = grid * grid;
  const halfH = (opts.worldHeight ?? DEFAULT_WORLD_HEIGHT) / 2;
  const halfW = (opts.referenceVideo?.aspect ?? depthWidth / depthHeight) * halfH;
  const range = opts.depthRange ?? DEFAULT_DEPTH_RANGE;
  const curvature = opts.curvature ?? DEFAULT_CURVATURE;
  const out = opts.target?.length === n * 4 ? opts.target : new Float32Array(n * 4);
  if (opts.fullFrame) {
    const cameraDistance = opts.fullFrame.cameraDistance;
    const frameHalfW = (opts.fullFrame.aspect ?? depthWidth / depthHeight) * halfH;
    const videoMask = opts.foregroundMask?.length === depthWidth * depthHeight
      ? opts.foregroundMask : null;
    // Döngü: geri çağrılı Float32Array.from her ara karede belirgin pahalıydı (F14).
    let flowConfidence: Float32Array | null = null;
    if (opts.videoFlowConfidence?.length === depth.length) {
      const source = opts.videoFlowConfidence;
      flowConfidence = new Float32Array(source.length);
      for (let k = 0; k < source.length; k++) {
        const value = source[k];
        flowConfidence[k] = value > 0 ? (value < 1 ? value : 1) : 0; // NaN -> 0
      }
    }
    if (!(cameraDistance > range / 2)) {
      throw new Error('Full-frame camera distance must exceed the depth range');
    }
    const edges = (opts.videoEdgeCleanup ?? 0) > 0
      ? resampleVideoDepthEdges(depth, depthWidth, depthHeight, grid,
        opts.videoEdgeCleanup!, videoMask, opts.videoGuideMask)
      : null;
    const guide = edges && opts.videoGuideMask && opts.videoGuideMask.width > 0
      && opts.videoGuideMask.height > 0
      && opts.videoGuideMask.data.length === opts.videoGuideMask.width * opts.videoGuideMask.height
      ? opts.videoGuideMask : null;
    for (let j = 0; j < grid; j++) {
      const v = 1 - (j + 0.5) / grid;
      const y = (j + 0.5) / grid * depthHeight - 0.5;
      for (let i = 0; i < grid; i++) {
        const u = (i + 0.5) / grid;
        const x = u * depthWidth - 0.5;
        const offset = (j * grid + i) * 4;
        const z = Math.min(1, Math.max(-1,
          ((edges ? edges.depth[j * grid + i]
            : sampleBilinear(depth, depthWidth, depthHeight, x, y)) - 0.5) * range));
        // Perspective division uses cameraDistance - z. Undo it here so the
        // original video frame stays aligned from the reference camera.
        const xyScale = opts.fullFrame.projectInShader ? 1 : (cameraDistance - z) / cameraDistance;
        out[offset] = (u - 0.5) * 2 * frameHalfW * xyScale;
        out[offset + 1] = (v - 0.5) * 2 * halfH * xyScale;
        out[offset + 2] = z;
        out[offset + 3] = videoMask
          ? (sampleBilinear(videoMask, depthWidth, depthHeight, x, y) >= 0.5
            ? 1 : VIDEO_BACKDROP_OPACITY)
          : 1;
        if (guide) {
          const gx = Math.min(guide.width - 1, Math.floor(u * guide.width));
          const gy = Math.min(guide.height - 1, Math.floor((j + 0.5) / grid * guide.height));
          out[offset + 3] = guide.data[gy * guide.width + gx] >= 0.5 ? 1 : VIDEO_BACKDROP_OPACITY;
        }
        if (edges) out[offset + 3] *= edges.confidence[j * grid + i];
        if (flowConfidence) {
          out[offset + 3] *= sampleBilinear(flowConfidence, depthWidth, depthHeight, x, y);
        }
      }
    }
    if (opts.layers && opts.layerGap) applyLayerGap(out, grid, opts.layers, opts.layerGap);
    return out;
  }
  const remap =
    opts.importanceSampling !== true
      ? null
      : buildImportanceRemap(depth, depthWidth, depthHeight, opts.foregroundMask ?? null);
  // Siluet: delik doldurma + gradyan kesme + bileşen analizi + satır dolgusu
  // + SERT BINARY alpha/isForeground (Tur 9) ve siluet sınırına mesafe (dist).
  // α hem opaklık hem kavis maskesi; dist kenar dökümünü besler. Opsiyonel
  // nesne maskesi (segmentation.ts) siluete AND edilir — subject-agnostic ön
  // plan izolasyonu; maske < 0.5 arka plan hiçbir geometri kuralıyla ön plana
  // diriltilemez (perde/çanak oluşmaz).
  const { alpha, dist } = buildSilhouette(
    depth,
    depthWidth,
    depthHeight,
    opts.foregroundMask ?? null,
  );
  // Kaide geometrisi: siluetin ağırlık merkezi + yarı eksenleri (döküm
  // sönümünün merkezi) her görüntü için siluet geometrisinden hesaplanır —
  // özne neredeyse oraya oturur, önceden sabitlenmiş UV yok. Kafa/insan
  // varsayımı YOKTUR: aynı hesaplama her özne şekline uygulanır.
  const body = opts.referenceVideo
    ? computeReferenceVideoBody(alpha, depthWidth, depthHeight, halfH, opts.referenceVideo.aspect)
    : computeBodyGeometry(alpha, depthWidth, depthHeight, halfH);
  const d1 = body ? BACK_FILL_DEPTH * Math.min(body.rx, body.ry) : 0;
  // Silüet-oranlı z uzamı: derinlik artık bulut yüksekliğine değil ÖZNENİN
  // kendi genişliğine oranlıdır (bkz. ANATOMIC_DEPTH_RATIO). zUnit = zSpan/2
  // — z uzayındaki TÜM sabitler (EDGE_WALL_Z, THIN_SHELL_Z, kavis) kullanım
  // yerinde bununla ölçeklenir; ölçeklenmezlerse kabuk yine kutuya döner
  // (yüzey küçülür, duvar/kabuk eski uzamda kalır). Sabitlerin KENDİLERİ
  // değişmez — sözleşme değerleri oldukları gibi durur.
  // GÜN E (bulgu 4, YENİDEN AÇILDI VE DÜZELTİLDİ) — KADRAJ ORANI ARTEFAKTI.
  //
  // Dünya uzayında y hep ±halfH, x ise ±halfW = (w/h)·halfH'tir. Yani DİKEY
  // fotoğrafta dünya genişliği 1'in ALTINA iner (özüm.jpg 0.751, ayna selfie
  // 0.562) ve siluetin rx'i bu daralmış ölçekte ölçülür. Sonuç: aynı özne,
  // yalnızca kadraj yönü yüzünden daha SIĞ çiziliyordu.
  //
  // Ölçüm (gerçek fotoğraflar, 2026-08-14) — son nokta bulutu z aralığı
  // pratikte zSpan'a eşit çıkıyor (stretch zaten doyuyor):
  //   karina (yatay 1.50)  rx 1.499 / ry 0.997 → zSpan 1.396 · z aralığı 1.342
  //   özüm   (dikey 0.75)  rx 0.454 / ry 0.653 → zSpan 0.635 · z aralığı 0.550
  //   ayna   (dikey 0.56)  rx 0.384 / ry 0.894 → zSpan 0.538 · z aralığı 0.513
  // min(rx, ry) üstelik kadraja göre FARKLI FİZİKSEL EKSENİ seçiyordu:
  // karina'da yükseklik (rx > ry), dikey karelerde genişlik.
  //
  // Düzeltme: özne yarı ekseni, kadrajın KISA kenarı biriminde ölçülür
  // (min(halfW, halfH)'e bölünür). Yatay kadrajda halfH = min olduğu için
  // davranış AYNEN korunur (bölen 1); dikey kadrajda daralma geri alınır.
  // ANATOMIC_DEPTH_RATIO'ya dokunulmaz — düzeltilen şey anatomi değil, kadraj
  // yönünün derinliğe sızmasıdır (yön bir sahne özelliği değildir).
  const zSpan = opts.referenceVideo
    ? referenceVideoZSpan(body, range, opts.referenceVideo.depthRatio)
    : opts.zSpan ?? zSpanFromBody(body, depthWidth, depthHeight, halfH, range);
  const zUnit = zSpan / 2;
  // KONTUR DERİNLİK KENARI (fotoğraf; MoGe yolunun KENAR_RTOL ayıklamasının eşdeğeri):
  // maskenin yumuşak saçağı siluetin 1-2 px dışına taşar ve orada arka plan derinliği
  // vardır. Bu pikseller opak özne noktası olunca öznenin arkasında saçılmış nokta ve
  // yandan bakınca arkaya uzayan perde oluyordu. Arka plan noktası gibi davranırlar.
  // A point that stays but touches such a pixel lies on the subject: it reads the subject's depth there.
  let surface = depth;
  if (opts.photoEdgeCull) {
    const cull = photoContourEdgePixels(depth, depthWidth, depthHeight, alpha, dist);
    surface = depth.slice();
    for (let i = 0; i < cull.length; i++) if (cull[i]) {
      alpha[i] = 0;
      const x = i % depthWidth, y = (i - x) / depthWidth;
      for (let b = Math.max(0, y - 1); b <= Math.min(depthHeight - 1, y + 1); b++) for (let a = Math.max(0, x - 1); a <= Math.min(depthWidth - 1, x + 1); a++)
        surface[i] = Math.max(surface[i], depth[b * depthWidth + a]);
    }
  }

  const referenceEdges = opts.referenceVideo && (opts.videoEdgeCleanup ?? 0) > 0
    ? resampleVideoDepthEdges(depth, depthWidth, depthHeight, grid,
      opts.videoEdgeCleanup!, opts.foregroundMask, opts.videoGuideMask) : null;
  const fillGuard = opts.edgeFillGuard;
  if (fillGuard && fillGuard.length !== depth.length) {
    throw new RangeError(`edgeFillGuard boyutu (${fillGuard.length}) depth ile aynı olmalı (${depth.length})`);
  }
  const thick = opts.localEdgeFill && body && d1 > 0 ? localThickness(dist, depthWidth, depthHeight) : null;
  const pen = opts.samplingWindow;
  // u, x and the bilinear taps depend only on the column (and v, y on the row): computed once,
  // with the same arithmetic as sampleBilinear, so every sample is bit-identical.
  const colU = new Float64Array(grid), colX = new Float64Array(grid), colTx = new Float64Array(grid);
  const colX0 = new Int32Array(grid), colX1 = new Int32Array(grid);
  for (let i = 0; i < grid; i++) {
    const ug = (i + 0.5) / grid;
    const u = pen ? pencereyeTasi(ug, pen.x0, pen.x1) : ug;
    const x = remap ? remap.xOf(u) - 0.5 : u * depthWidth - 0.5;
    const x0 = Math.max(0, Math.floor(x));
    colU[i] = u; colX[i] = x; colX0[i] = x0; colX1[i] = Math.min(depthWidth - 1, x0 + 1);
    colTx[i] = Math.min(1, Math.max(0, x - x0));
  }
  for (let j = 0; j < grid; j++) {
    const tg = (j + 0.5) / grid;
    const t = pen ? pencereyeTasi(tg, pen.y0, pen.y1) : tg;
    const v = 1 - t;
    const y = remap ? remap.yOf(t) - 0.5 : t * depthHeight - 0.5;
    const ry = (v - 0.5) * 2;
    const y0 = Math.max(0, Math.floor(y));
    const r0 = y0 * depthWidth, r1 = Math.min(depthHeight - 1, y0 + 1) * depthWidth;
    const ty = Math.min(1, Math.max(0, y - y0));
    const bil = (map: Float32Array, i: number) => {
      const tx = colTx[i], a0 = colX0[i], a1 = colX1[i];
      const top = map[r0 + a0] * (1 - tx) + map[r0 + a1] * tx;
      const bot = map[r1 + a0] * (1 - tx) + map[r1 + a1] * tx;
      return top * (1 - ty) + bot * ty;
    };
    for (let i = 0; i < grid; i++) {
      const u = colU[i];
      const x = colX[i];
      const o = (j * grid + i) * 4;
      const wx = (u - 0.5) * 2 * halfW;
      const wy = (v - 0.5) * halfH * 2;
      out[o] = wx;
      out[o + 1] = wy;
      // SERT BINARY ön plan kapısı (Tur 9): bilinear örnekleme + 0.5 eşiği —
      // çıktı {0, 1}; siluet sınırındaki alt-piksel kesişimleri temiz kesilir.
      const a = bil(alpha, i) >= 0.5 ? 1 : 0;
      if (a < 0.5) {
        // TUR 11 (tek buffer): arka plan texel'i ÖLÜ DEĞİLDİR. Gerçek arka
        // plan derinliğinde, BACKDROP_Z_PIN arkada, BACKDROP_OPACITY ile bir
        // nokta taşır — fotoğrafın kendi arka planı (duvar/zemin), öznenin
        // önüne geçmeyecek opaklıkta. Kavis/döküm/kabuk hesabı yapılmaz
        // (düz duvar); z yine [-1, +1] sözleşmesine kırpılır.
        const d = referenceEdges
        ? sampleBilinear(referenceEdges.depth, grid, grid, (x + 0.5) * grid / depthWidth - 0.5, (y + 0.5) * grid / depthHeight - 0.5)
        : bil(depth, i);
        out[o + 2] = Math.min(1, Math.max(-1, (d - 0.5) * range - BACKDROP_Z_PIN));
        out[o + 3] = opts.referenceVideo ? VIDEO_BACKDROP_OPACITY : BACKDROP_OPACITY;
        continue;
      }
      const d = referenceEdges
        ? sampleBilinear(referenceEdges.depth, grid, grid, (x + 0.5) * grid / depthWidth - 0.5, (y + 0.5) * grid / depthHeight - 0.5)
        : opts.photoEdgeCull && !(fillGuard && bil(fillGuard, i) > FACE_CORE)
          ? sampleSurface(surface, depthWidth, depthHeight, x, y, (zSpan * depthHeight) / (2 * halfH)) : bil(surface, i);
      // Depth terimi: (d − 0.5)·zSpan — uzam siluet oranlıdır (range değil);
      // dünya z sözleşmesi [−1, +1] son kırpmada korunur.
      let z = (d - 0.5) * zSpan;
      // Ön plan maskesi: depth arttıkça kavis güçlenir, arka plan düz kalır.
      const wFg = smoothstep(FG_MASK_NEAR, FG_MASK_FAR, d);
      if (curvature > 0) {
        // Z_kavis = α · zUnit · sqrt(max(0, 1 − R²)) · w_fg. Elipsoit merkezi
        // (0,0) (dünya merkezi), yarı eksenler halfW/halfH; R dünya
        // koordinatında normalize edilir. EVRENSEL formül: insan varsayımı
        // yoktur, her özne (nesne, araç, manzara) aynı yüzey kavisleştirmesini
        // alır. zUnit çarpanı: kavis de z uzamıyla birlikte küçülmezse ince
        // bir büstte bombe yüzeyin kendisinden baskın çıkar.
        const rx = (u - 0.5) * 2;
        const r2 = rx * rx + ry * ry;
        z += curvature * zUnit * Math.sqrt(Math.max(0, 1 - r2)) * wFg;
      }
      // İnce kabuk (Tur 10): kabuk ön yüzün (döküm öncesi z) en az
      // THIN_SHELL_Z ARKASINA iner — kenar dökümü buna eklenir.
      const zFront = z;
      // Siluet sınırına mesafe (piksel): kenar dökümü ve ince kabuk ortak
      // kullanır (dist haritası; kadrajı dolduran ön plan içi INF kalır).
      const dPx = body ? bil(dist, i) : 0;
      // Kenar dökümü (oval backing): siluet SINIRINA mesafeye (dist)
      // bağlı olarak z arkaya bükülür — sınırda hedefe tam döküm, d1'e
      // ulaşınca etkisiz. Sabit kutu sınırı yerine döküm gücü figürün ağırlık
      // merkezinden dışarı doğru elipsoidal sönümlenir (dikey bileşen daha
      // güçlü: üst/alt kenarlar yanlardan önce sığlaşır) — arkada dik açılı
      // prizma değil, oval kaide oluşur; iç bölgeler ve görünmez arka plan
      // (α = 0) dokunulmaz.
      if (body && d1 > 0 && a > 0.001) {
        const dW = (dPx / depthWidth) * 2 * halfW;
        const tW = thick ? (bil(thick, i) / depthWidth) * 2 * halfW : Infinity;
        const band = Math.min(d1, BACK_FILL_DEPTH * tW);
        const fill = band > 0 ? (1 - Math.min(1, dW / band)) * (fillGuard ? 1 - Math.min(1, Math.max(0, bil(fillGuard, i))) : 1) : 0;
        if (fill > 0) {
          const dxE = (wx - body.cx) / body.rx;
          const dyE = (wy - body.cy) / body.ry;
          const round =
            1 -
            BUST_ROUND *
              (BUST_VERT_WEIGHT * smoothstep(BUST_FADE_LO, BUST_FADE_HI, Math.abs(dyE)) +
                (1 - BUST_VERT_WEIGHT) * smoothstep(BUST_FADE_LO, BUST_FADE_HI, Math.abs(dxE)));
          // Hunileşmeyi engelle: fill'e smoothstep + sönüm çarpanı — döküm
          // z'yi aniden EDGE_WALL_Z'ye çekmez; lineer dikleşme yerine kenara
          // doğru yumuşayan kademe uygulanır (maks güç 0.35·).
          // Kadraj kenar sönümü: grid kenarlarına (u/v ≈ 0 veya 1) yapışık
          // piksellerde döküm gücü sıfırlanır — çerçeve boyunca kare prizma
          // duvarı oluşmaz; siluet bbox'ı kadrajın içindeyse döküm tam güçle
          // devam eder.
          const edgeFade = Math.min(u, Math.min(1 - u, Math.min(v, 1 - v))) * 4.0;
          const edgeFactor = Math.min(1.0, edgeFade);
          const fillSmooth = smoothstep(0, 1, fill) * 0.35 * edgeFactor;
          // Döküm hedefi de z uzamıyla ölçeklenir (EDGE_WALL_Z · zUnit):
          // sabit −0.8 ince bir büstte yüzeyin kat kat arkasına düşer, kabuk
          // yine kutuya döner.
          const push = (EDGE_WALL_Z * zUnit - z) * fillSmooth * round;
          z += thick ? Math.max(push, -LOCAL_FILL_ROLL * tW * smoothstep(0, 1, fill)) : push;
        }
      }
      // THIN SHELL (Tur 10): en dış siluet pikselleri (dist ≤ THIN_SHELL_PX)
      // ön yüzlerinin en az THIN_SHELL_Z arkasına düşer — döküm gücü kadraj
      // kenarı sönümüyle zayıflayan bölgelerde bile profil açısında kağıt
      // inceliğinde iç boşluk görünmez. Döküm zaten daha arkaya çektiyse
      // min() korur. Kabuk kalınlığı da z uzamıyla ölçeklenir (·zUnit) —
      // sabit 0.05 daralan uzamda oransal olarak kalınlaşırdı.
      if (dPx <= THIN_SHELL_PX) z = Math.min(z, zFront - THIN_SHELL_Z * zUnit);
      // z aralığı sözleşmesi: her zaman [-1, +1], orijine ortalı kalır.
      out[o + 2] = Math.min(1, Math.max(-1, z));
      // Opaklık: SERT BINARY siluet (0 veya 1 — Tur 9). Siluet içi (gölge,
      // siyah saç dahil) tam 1; arka plan texel'leri yukarıda BACKDROP_OPACITY
      // ile yazılır ve buraya asla ulaşmaz. shader'lar bu değeri alpha
      // çarpanı yapar (Tur 11: w iki seviyelidir — 1 ön plan, 0.4 arka plan).
      out[o + 3] = a;
    }
  }
  if (opts.referenceVideo && (referenceEdges || opts.videoFlowConfidence?.length === depth.length)) {
    for (let j = 0; j < grid; j++) for (let i = 0; i < grid; i++) {
      const u = pen ? pencereyeTasi((i + 0.5) / grid, pen.x0, pen.x1) : (i + 0.5) / grid;
      const t = pen ? pencereyeTasi((j + 0.5) / grid, pen.y0, pen.y1) : (j + 0.5) / grid;
      let confidence = referenceEdges ? sampleBilinear(referenceEdges.confidence, grid, grid, u * grid - 0.5, t * grid - 0.5) : 1;
      if (opts.videoFlowConfidence?.length === depth.length) {
        const value = sampleBilinear(opts.videoFlowConfidence, depthWidth, depthHeight, u * depthWidth - 0.5, t * depthHeight - 0.5);
        confidence *= Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
      }
      out[(j * grid + i) * 4 + 3] *= confidence;
    }
  }
  if (opts.layers && opts.layerGap) applyLayerGap(out, grid, opts.layers, opts.layerGap);
  return out;
}

// ---------------------------------------------------------------------------
// GÖRSEL RENK ÖRNEKLEYİCİ (Tur 11): fotoğraf RGB'sini, konumlarla BİREBİR
// aynı grid/remap sözleşmesi üzerinden 384×384'lük renk texture'ına taşır.
//
// Önem tabanlı örnekleme (buildImportanceRemap) örnekleme koordinatını
// büktüğü için fotoğraf GPU'da HAM bind edilip shader'da aUv ile okunamaz —
// texel (i,j) konumda hangi depth pikselini örnekliyorsa renkte de AYNI
// pikseli okumalıdır. Bu fonksiyon remap'i depth üzerinden aynı şekilde
// kurar, rgb'yi o koordinatta bilinear örnekler (imgW/depthW ölçeğiyle).
// Çıktı N×3 Float32Array (0..1); buffers.ts bunu RGBA8 texture'a yazar ve
// render shader'ı uImageTexture adıyla aUv'de okur — her parçacık kendi
// fotoğraf pikselinin rengini taşır (varsayılan mavi derinlik rampası yerine).
// ---------------------------------------------------------------------------

export interface ImageSampleOptions {
  samplingWindow?: OrneklemePenceresi | null;
  /** Grid boyutu (kare). Varsayılan 384 — sampleVolumePositions ile aynı. */
  gridSize?: number;
  /** Önem remap'i — sampleVolumePositions ile BİREBİR aynı ayar (hizalama). */
  importanceSampling?: boolean;
  /**
   * Ön plan maskesi — sampleVolumePositions ile BİREBİR aynı girdi (hizalama):
   * renk grid'i konum grid'iyle aynı remap'i kurmalıdır, aksi halde renkler
   * parçacıklardan kayar. Opsiyonel.
   */
  foregroundMask?: Float32Array;
  /** Maske verildiğinde ön plan kenarında arka plan rengi karışmaz (varsayılan
   * açık). Yalnız kenar değişir; iç ve arka plan bit bit aynı kalır. */
  foregroundColorIsolation?: boolean;
  /** Original model confidence before the geometry dilation (same grid as `foregroundMask`).
   * Given, it decides which texels carry subject colour; `foregroundMask` still decides which
   * points are subject. Points admitted only by the dilation then take the nearest subject texel's
   * colour instead of the wall's (audit 2026-10-31 item 9). Omitted: previous behaviour. */
  foregroundColorMask?: Float32Array;
  /** Where a grid cell spans two or more source pixels, average all of them. The four bilinear taps skip
   * the rest, which made hair and fabric of a large photo sparkle. */
  areaAverage?: boolean;
}

/**
 * Fotoğraf RGB'sini konum grid'iyle aynı eşleme üzerinden örnekler.
 * `depth` remap'in kaynağıdır (yoğunluk), renk verisi `rgb`dir; ikisinin
 * en-boy oranı aynı olmalıdır (letterbox kırpımı bunu garantiler).
 */
export function sampleImageGrid(
  rgb: Float32Array,
  imgW: number,
  imgH: number,
  depth: Float32Array,
  depthW: number,
  depthH: number,
  opts: ImageSampleOptions = {},
  scratch?: Float32Array,
): Float32Array {
  const grid = opts.gridSize ?? VOLUME_GRID_SIZE;
  const n = grid * grid;
  const out = scratch?.length === n * 3 ? scratch : new Float32Array(n * 3);
  const remap =
    opts.importanceSampling !== true
      ? null
      : buildImportanceRemap(depth, depthW, depthH, opts.foregroundMask ?? null);
  // Depth koordinatını fotoğraf uzayına ölçekle: aspect aynı olduğundan
  // yalnızca çözünürlük oranı gerekir.
  const sx = imgW / depthW;
  const sy = imgH / depthH;
  // Column-only terms once per column; same arithmetic as the former per-pixel bilinear (bit-identical).
  const colX = new Float64Array(grid), colTx = new Float64Array(grid);
  const colA0 = new Int32Array(grid), colA1 = new Int32Array(grid);
  for (let i = 0; i < grid; i++) {
    const ug = (i + 0.5) / grid;
    const u = opts.samplingWindow ? pencereyeTasi(ug, opts.samplingWindow.x0, opts.samplingWindow.x1) : ug;
    const x = remap ? remap.xOf(u) * sx - 0.5 : u * imgW - 0.5;
    const x0 = Math.max(0, Math.floor(x));
    colX[i] = x; colA0[i] = x0 * 3; colA1[i] = Math.min(imgW - 1, x0 + 1) * 3;
    colTx[i] = Math.min(1, Math.max(0, x - x0));
  }
  const mask = opts.foregroundMask;
  const isolate = opts.foregroundColorIsolation !== false && !!mask && mask.length === depthW * depthH;
  const colorMask = opts.foregroundColorMask?.length === depthW * depthH ? opts.foregroundColorMask : null;
  // First source pixel of every cell, and one past the last cell.
  const cells = (from: number, to: number, size: number) => Int32Array.from({ length: grid + 1 },
    (_, i) => Math.min(size, Math.max(0, Math.round((from + (to - from) * i / grid) * size))));
  const win = opts.samplingWindow;
  const spanX = imgW * (win ? win.x1 - win.x0 : 1), spanY = imgH * (win ? win.y1 - win.y0 : 1);
  const average = opts.areaAverage && !remap && Math.max(spanX, spanY) >= 2 * grid && Math.min(spanX, spanY) >= grid;
  const boxX = average ? cells(win?.x0 ?? 0, win?.x1 ?? 1, imgW) : null;
  const boxY = average ? cells(win?.y0 ?? 0, win?.y1 ?? 1, imgH) : null;
  for (let j = 0; j < grid; j++) {
    // t = (j+0.5)/N: yukarıdan aşağı, CDF de o yönde kurulur (konumlarla
    // birebir — texel hizası bozulursa renkler parçacıklardan kayar).
    const tg = (j + 0.5) / grid;
    const t = opts.samplingWindow ? pencereyeTasi(tg, opts.samplingWindow.y0, opts.samplingWindow.y1) : tg;
    const y = remap ? remap.yOf(t) * sy - 0.5 : t * imgH - 0.5;
    const y0 = Math.max(0, Math.floor(y));
    const r0 = y0 * imgW * 3, r1 = Math.min(imgH - 1, y0 + 1) * imgW * 3;
    const ty = Math.min(1, Math.max(0, y - y0));
    for (let i = 0; i < grid; i++) {
      const x = colX[i], tx = colTx[i];
      const o = (j * grid + i) * 3;
      const w00 = (1 - tx) * (1 - ty);
      const w10 = tx * (1 - ty);
      const w01 = (1 - tx) * ty;
      const w11 = tx * ty;
      const i00 = r0 + colA0[i], i10 = r0 + colA1[i], i01 = r1 + colA0[i], i11 = r1 + colA1[i];
      for (let c = 0; c < 3; c++) {
        out[o + c] = rgb[i00 + c] * w00 + rgb[i10 + c] * w10 + rgb[i01 + c] * w01 + rgb[i11 + c] * w11;
      }
      // Only the foreground edge needs a different filter. Interior and
      // background keep the exact original result (including soft masks).
      const alpha = isolate && mask ? sampleBilinear(mask, depthW, depthH, (x + 0.5) / sx - 0.5, (y + 0.5) / sy - 0.5) : 0;
      const subject = alpha >= 0.5 ? colorMask ?? mask! : null;
      if (boxX && boxY) {
        const bx0 = Math.min(imgW - 1, boxX[i]), bx1 = Math.max(bx0 + 1, boxX[i + 1]);
        const by0 = Math.min(imgH - 1, boxY[j]), by1 = Math.max(by0 + 1, boxY[j + 1]);
        // At the subject's edge the cell would mix background in: the four taps below stay.
        const inside = (px: number, py: number) => sampleBilinear(subject!, depthW, depthH, (px + 0.5) / sx - 0.5, (py + 0.5) / sy - 0.5) >= 0.5;
        if (!subject || (inside(bx0, by0) && inside(bx1 - 1, by0) && inside(bx0, by1 - 1) && inside(bx1 - 1, by1 - 1))) {
          let red = 0, green = 0, blue = 0;
          for (let py = by0; py < by1; py++) for (let k = (py * imgW + bx0) * 3, end = (py * imgW + bx1) * 3; k < end; k += 3) {
            red += rgb[k]; green += rgb[k + 1]; blue += rgb[k + 2];
          }
          const share = 1 / ((bx1 - bx0) * (by1 - by0));
          out[o] = red * share; out[o + 1] = green * share; out[o + 2] = blue * share;
          continue;
        }
      }
      if (subject && !sampleForegroundRgb(rgb, imgW, imgH, x, y, subject, depthW, depthH, out, o) && colorMask) {
        nearestForegroundRgb(rgb, imgW, imgH, (x + 0.5) / sx - 0.5, (y + 0.5) / sy - 0.5, colorMask, depthW, depthH, out, o);
      }
    }
  }
  return out;
}

/** A point the dilation made subject but whose taps are all background in the original confidence:
 * colour of the nearest original-foreground texel within MASK_DILATE_RADIUS mask texels (the
 * dilation's own reach), else the ordinary sample stays. */
function nearestForegroundRgb(
  rgb: Float32Array, w: number, h: number, mx: number, my: number,
  mask: Float32Array, mw: number, mh: number, out: Float32Array, offset: number,
) {
  const cx = Math.round(mx), cy = Math.round(my), r = MASK_DILATE_RADIUS;
  let best = -1, bestD = Infinity;
  for (let y = Math.max(0, cy - r); y <= Math.min(mh - 1, cy + r); y++) {
    for (let x = Math.max(0, cx - r); x <= Math.min(mw - 1, cx + r); x++) {
      const d = (x - mx) ** 2 + (y - my) ** 2;
      if (d < bestD && mask[y * mw + x] >= 0.5) { bestD = d; best = y * mw + x; }
    }
  }
  if (best < 0) return;
  const px = Math.min(w - 1, Math.max(0, Math.round((((best % mw) + 0.5) * w) / mw - 0.5)));
  const py = Math.min(h - 1, Math.max(0, Math.round(((((best / mw) | 0) + 0.5) * h) / mh - 0.5)));
  const at = (py * w + px) * 3;
  out[offset] = rgb[at]; out[offset + 1] = rgb[at + 1]; out[offset + 2] = rgb[at + 2];
}

/** Renormalize the existing four bilinear taps over foreground texels only;
 * never invent colors by searching further. If no tap is foreground, keep
 * the ordinary sample already written to `out`. Returns whether any tap was foreground. */
function sampleForegroundRgb(
  rgb: Float32Array, w: number, h: number, x: number, y: number,
  mask: Float32Array, mw: number, mh: number, out: Float32Array, offset: number,
): boolean {
  const x0 = Math.max(0, Math.min(w - 1, Math.floor(x)));
  const y0 = Math.max(0, Math.min(h - 1, Math.floor(y)));
  const tx = Math.max(0, Math.min(1, x - x0));
  const ty = Math.max(0, Math.min(1, y - y0));
  let total = 0, red = 0, green = 0, blue = 0;
  for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
    const px = Math.min(w - 1, x0 + dx);
    const py = Math.min(h - 1, y0 + dy);
    const weight = (dx ? tx : 1 - tx) * (dy ? ty : 1 - ty);
    if (!weight || sampleBilinear(mask, mw, mh, ((px + 0.5) * mw) / w - 0.5, ((py + 0.5) * mh) / h - 0.5) < 0.5) continue;
    const at = (py * w + px) * 3;
    total += weight; red += rgb[at] * weight; green += rgb[at + 1] * weight; blue += rgb[at + 2] * weight;
  }
  if (total > 0 && total < 1) {
    out[offset] = red / total; out[offset + 1] = green / total; out[offset + 2] = blue / total;
  }
  return total > 0;
}

// ---------------------------------------------------------------------------
// BAKILI OKLÜZYON (Gün C — 3D okunurluk).
//
// Tek fotoğraftan gerçek ışık taşıması hesaplanamaz; bu iki fonksiyon depth
// haritasından UCUZ bir oklüzyon yaklaşımı üretir: bir piksel, çevresindeki
// piksellerden ne kadar DAHA GERİDEYSE o kadar kapalıdır (göz çukuru, çene
// altı, saç sınırı, kol-gövde arası). Yönlü ışık + fresnel tek başına yüzeyi
// kabartma gibi göstermiyordu; çukur karartması derinliği okutan asıl sinyaldir.
//
// Çıktı, renk grid'inin ALPHA kanalında taşınır (buffers.fillImageColorTexture)
// — ek texture, ek bant genişliği ve ek draw call yok. Video dokusunda alpha
// = 1 olduğu için efekt kendiliğinden kapanır.
// ponytail: gerçek AO değil, depth farkı sezgiseli; SSAO gerekirse GPU'da
// derinlik tamponundan kurulur.
// ---------------------------------------------------------------------------

/** Örnekleme yarıçapları (depth genişliğine oran) — mikro + orta ölçek çukur. */
const AO_RADII = [0.004, 0.01, 0.02];
/** Bu depth farkı tam kapanma sayılır (0..1 depth uzayında). */
const AO_FALLOFF = 0.08;
/** Kapanmanın karartma kazancı ve en koyu değeri. */
const AO_GAIN = 1.6;
const AO_MIN = 0.35;

/**
 * Depth haritasından oklüzyon haritası (0..1; 1 = açık, AO_MIN = en koyu).
 * 8 yön × 3 yarıçap, kenarlar kelepçeli; sonuç hafif blur'lanır (tap
 * gürültüsü yüzeyde benek bırakmasın).
 */
export function computeAoMap(depth: Float32Array, w: number, h: number): Float32Array {
  if (depth.length !== w * h) {
    throw new RangeError(`computeAoMap: depth boyutu (${depth.length}) ${w}x${h} ile uyuşmuyor`);
  }
  const dirs = [
    [1, 0], [-1, 0], [0, 1], [0, -1],
    [1, 1], [1, -1], [-1, 1], [-1, -1],
  ];
  const radii = AO_RADII.map((r) => Math.max(1, Math.round(r * w)));
  const taps = dirs.length * radii.length;
  const occ = new Float32Array(depth.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = depth[y * w + x];
      let sum = 0;
      for (const r of radii) {
        for (const [dx, dy] of dirs) {
          const nx = Math.min(w - 1, Math.max(0, x + dx * r));
          const ny = Math.min(h - 1, Math.max(0, y + dy * r));
          // Komşu daha YAKIN (depth büyük) ise merkezi kapatır.
          const diff = depth[ny * w + nx] - c;
          if (diff > 0) sum += Math.min(1, diff / AO_FALLOFF);
        }
      }
      occ[y * w + x] = sum / taps;
    }
  }
  const smooth = boxBlur(occ, w, h, 1);
  for (let i = 0; i < smooth.length; i++) {
    smooth[i] = Math.min(1, Math.max(AO_MIN, 1 - smooth[i] * AO_GAIN));
  }
  return smooth;
}

/**
 * Oklüzyonu konum/renk grid'iyle BİREBİR aynı remap üzerinden grid'e taşır
 * (hizalama kuralı: sampleImageGrid ile aynı girdiler). Çıktı N² (0..1).
 */
export function sampleAoGrid(
  depth: Float32Array,
  depthW: number,
  depthH: number,
  opts: ImageSampleOptions = {},
): Float32Array {
  const grid = opts.gridSize ?? VOLUME_GRID_SIZE;
  const out = new Float32Array(grid * grid);
  const ao = computeAoMap(depth, depthW, depthH);
  const remap =
    opts.importanceSampling !== true
      ? null
      : buildImportanceRemap(depth, depthW, depthH, opts.foregroundMask ?? null);
  for (let j = 0; j < grid; j++) {
    const tg = (j + 0.5) / grid;
    const t = opts.samplingWindow ? pencereyeTasi(tg, opts.samplingWindow.y0, opts.samplingWindow.y1) : tg;
    const y = remap ? remap.yOf(t) - 0.5 : t * depthH - 0.5;
    for (let i = 0; i < grid; i++) {
      const ug = (i + 0.5) / grid;
      const u = opts.samplingWindow ? pencereyeTasi(ug, opts.samplingWindow.x0, opts.samplingWindow.x1) : ug;
      const x = remap ? remap.xOf(u) - 0.5 : u * depthW - 0.5;
      out[j * grid + i] = sampleBilinear(ao, depthW, depthH, x, y);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Kaide geometrisi (evrensel, subject-agnostic): siluet maskesinin (α ≥ 0.5)
// ağırlık merkezi + sınır kutusu yarı eksenleri. Kenar dökümünün (oval
// backing) sönüm merkezi olarak kullanılır. Kafa/insan varsayımı YOKTUR —
// aynı hesaplama her özne şekline uygulanır.
// ---------------------------------------------------------------------------

export interface BodyGeometry {
  /** Maske ağırlık merkezi (dünya koordinatı, x) — oval sönüm merkezi. */
  cx: number;
  /** Maske ağırlık merkezi (dünya koordinatı, y). */
  cy: number;
  /** Elipsoid yarı ekseni (x, dünya). Dejenere durumlarda küçük tutulur. */
  rx: number;
  /** Elipsoid yarı ekseni (y, dünya). Dejenere durumlarda küçük tutulur. */
  ry: number;
}

/**
 * Siluet-oranlı z uzamı (yukarıdaki GÜN E notu): sampleVolumePositions ile AYNI formül.
 * Dışa açık: yüz rölyefi (Engine.setDepth) derinlik birimini dünya ölçeğine bununla çevirir.
 */
export function zSpanFromBody(
  body: BodyGeometry | null,
  depthWidth: number,
  depthHeight: number,
  halfH: number,
  range: number,
): number {
  const halfWWorld = (depthWidth / depthHeight) * halfH;
  const frameShortHalf = Math.min(halfWWorld, halfH);
  return body ? (ANATOMIC_DEPTH_RATIO * 2 * Math.min(body.rx, body.ry)) / frameShortHalf : range;
}

/** Reference video z span (personal-video-parity.md); one rule for the sampler and the face relief unit. */
/** Reference video depth ratio (personal-video-parity.md). */
export const VIDEO_DEPTH_RATIO = 0.42;
/**
 * Video frames classified 'vücut' (ui/category.ts): the reference ratio over the full mask width
 * (arms, instrument) left the torso a thin slab (0.18–0.26 torso depth/width, portraits 0.43);
 * the photo path's anatomical ratio. Measured: CHANGELOG 2026-11-17.
 */
export const VIDEO_BODY_DEPTH_RATIO = ANATOMIC_DEPTH_RATIO;
export function referenceVideoZSpan(body: BodyGeometry | null, range: number, ratio = VIDEO_DEPTH_RATIO): number {
  return body ? Math.min(2 / 1.4, ratio * 2 * body.rx) : range;
}

/** zSpan the sampler will use for a video frame (same silhouette, same body rule). */
export function videoZSpan(
  depth: Float32Array, depthWidth: number, depthHeight: number, foregroundMask: Float32Array | null,
  halfH: number, range: number, aspect: number, ratio?: number,
): number {
  const { alpha } = buildSilhouette(depth, depthWidth, depthHeight, foregroundMask);
  return referenceVideoZSpan(computeReferenceVideoBody(alpha, depthWidth, depthHeight, halfH, aspect), range, ratio);
}

/** Derinlik + maske için sampler'ın kullanacağı zSpan (siluet aynı yoldan kurulur). */
export function subjectZSpan(
  depth: Float32Array,
  depthWidth: number,
  depthHeight: number,
  foregroundMask: Float32Array | null,
  halfH: number,
  range: number,
): number {
  const { alpha } = buildSilhouette(depth, depthWidth, depthHeight, foregroundMask);
  return zSpanFromBody(computeBodyGeometry(alpha, depthWidth, depthHeight, halfH), depthWidth, depthHeight, halfH, range);
}

export function computeBodyGeometry(
  alpha: Float32Array,
  w: number,
  h: number,
  halfH: number,
): BodyGeometry | null {
  const halfW = (w / h) * halfH;
  let sx = 0;
  let sy = 0;
  let sw = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let hit = false;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const m = alpha[y * w + x];
      if (m < 0.5) continue;
      const wx = (x / w - 0.5) * 2 * halfW;
      const wy = (1 - (y + 0.5) / h - 0.5) * 2 * halfH;
      sx += wx * m;
      sy += wy * m;
      sw += m;
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (wy < minY) minY = wy;
      if (wy > maxY) maxY = wy;
      hit = true;
    }
  }
  if (!hit || sw <= 0) return null;
  return {
    cx: sx / sw,
    cy: sy / sw,
    rx: Math.max(0.01, (maxX - minX) / 2),
    ry: Math.max(0.01, (maxY - minY) / 2),
  };
}

// ---------------------------------------------------------------------------
// Önem tabanlı örnekleme (buffers.ts'ten taşındı — GPU katmanı yalnızca
// transfer yapar; bu mekanikler CPU katmanının işi).
// ---------------------------------------------------------------------------

export interface UvRemap {
  /** q ∈ [0,1] → depth sütun koordinatı (0..w−1). */
  xOf(q: number): number;
  /** t ∈ [0,1] (üstten alta) → depth satır koordinatı (0..h−1). */
  yOf(t: number): number;
}

export function buildImportanceRemap(
  depth: Float32Array,
  w: number,
  h: number,
  fgMask?: Float32Array | null,
): UvRemap {
  // Boyut güvenliği: fgMask depth ile aynı çözünürlükte olmalı (Engine setDepth
  // resample + dilate eder; burada yalnızca sözleşmeyi denetleriz — sessiz
  // yanlış sonuç yerine RangeError).
  if (fgMask && fgMask.length !== w * h) {
    throw new RangeError(
      `buildImportanceRemap: fgMask boyutu (${fgMask.length}) depth ile aynı olmalı (${w * h})`,
    );
  }
  const smooth = boxBlur(depth, w, h, 2);
  // Foreground centroid: segmask varsa "center" terimi kadraj merkezine değil
  // ÖZNENİN kütle merkezine göre hesaplanır. Sabit kadraj-merkezi bükmesi
  // kenarda duran/çerçeveye dayanan öznenin yoğunluğunu eritiyordu ("çok orta
  // fokuslu"); maske yoksa eski davranış aynen korunur.
  let fcx = w / 2;
  let fcy = h / 2;
  if (fgMask) {
    let sx = 0;
    let sy = 0;
    let sw = 0;
    for (let i = 0; i < fgMask.length; i++) {
      const f = fgMask[i];
      if (f > 0) {
        sx += (i % w) * f;
        sy += ((i / w) | 0) * f;
        sw += f;
      }
    }
    if (sw > 0) {
      fcx = sx / sw;
      fcy = sy / sw;
    }
  }
  const im = new Float32Array(w * h);
  for (let i = 0; i < im.length; i++) {
    const x = i % w;
    const y = (i / w) | 0;
    const dx = x / w - fcx / w;
    const dy = y / h - fcy / h;
    const center = 1 - Math.min(1, Math.sqrt(dx * dx + dy * dy) * 2);
    const contrast = Math.abs(depth[i] - smooth[i]);
    const fg = fgMask ? Math.min(1, Math.max(0, fgMask[i])) : 0;
    // GÜN E (bulgu 10) — MASKE VARKEN `depth` TERİMİ KULLANILMAZ.
    //
    // Bu remap AYRILABİLİRDİR: X ve Y için ayrı 1B CDF kurulur (sütun/satır
    // toplamları). `depth` terimi öznenin İÇİNDEKİ yakın/uzak farkını sütun
    // yoğunluğuna çevirir; öznenin uzak kalan yarısının sütunları düşük
    // yoğunluk alır ve CDF örnekleri oradan ÇEKER — o bölge nokta bulutunda
    // DELİK olur. Eskiden zararsızdı çünkü maske içi derinlik neredeyse
    // sabitti (özüm.jpg'de p25-p75 = 0.135); bulgu 8 stretch'i gerçekten
    // çalıştırınca aralık ~6× açıldı ve terim baskın hâle geldi (kullanıcı
    // raporu: Karina'nın eli ve yüzünün sağ yarısı nesne ayırma AÇIKKEN
    // kayboluyor — maske KUSURSUZ olmasına rağmen).
    //
    // `depth` teriminin amacı maske YOKKEN "yakın olan önemlidir" vekiliydi;
    // maske varken bu işi `fg` terimi zaten yapar. Maskesiz yol AYNEN korunur.
    const near = fgMask ? 0 : 0.5 * depth[i];
    im[i] = near + 0.3 * center + 0.2 * contrast + FG_IMPORTANCE_WEIGHT * fg;
  }
  const density = boxBlur(im, w, h, 2);
  let sum = 0;
  for (const v of density) sum += v;
  const mean = sum / density.length || 1;
  for (let i = 0; i < density.length; i++) {
    density[i] = Math.min(
      SAMPLE_MAX_DENSITY,
      Math.max(SAMPLE_MIN_DENSITY, density[i] / mean),
    );
  }
  const cx = new Float64Array(w);
  const cy = new Float64Array(h);
  for (let i = 0; i < density.length; i++) {
    cx[i % w] += density[i];
    cy[(i / w) | 0] += density[i];
  }
  const cdfX = makeCdf(cx);
  const cdfY = makeCdf(cy);
  return { xOf: (q) => invCdf(cdfX, q), yOf: (t) => invCdf(cdfY, t) };
}

/** Sütun/satır toplamlarından [0,1]'e birikimli dağılım; son hücre tam 1. */
function makeCdf(bin: Float64Array): Float64Array {
  const cdf = new Float64Array(bin.length);
  let total = 0;
  for (const v of bin) total += v;
  if (total <= 0) {
    // Sıfır önem (düz grid gibi): doğrusal fallback = eski davranış.
    for (let i = 0; i < cdf.length; i++) cdf[i] = i / Math.max(1, cdf.length - 1);
    return cdf;
  }
  let acc = 0;
  for (let i = 0; i < cdf.length; i++) {
    acc += bin[i];
    cdf[i] = acc / total;
  }
  cdf[cdf.length - 1] = 1;
  return cdf;
}

/** q'yu CDF üzerinde ikili aramayla bulur; komşular arası lineer interpolasyon. */
function invCdf(cdf: Float64Array, q: number): number {
  const n = cdf.length;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cdf[mid] < q) lo = mid + 1;
    else hi = mid;
  }
  const prev = lo === 0 ? 0 : cdf[lo - 1];
  const span = cdf[lo] - prev;
  // Son hücrede (q=1) interpolasyon lo+1'e taşar — sözleşme [0, n−1]; grid
  // koordinatı u = (i+0.5)/N hiçbir zaman tam 1 olmasa da uç değer kelepçeli.
  return Math.min(n - 1, span > 0 ? lo + (q - prev) / span : lo);
}

/** Bilinear örnekleme; grid dışı taşmalar kenara kelepçelenir. */
export const PHOTO_EDGE_JUMP = 0.25;
export const PHOTO_EDGE_CONTOUR_PX = 3;
/** Contour pixels (dist ≤ PX) whose 5×5 depth range > JUMP and which sit well below the local max. */
export function photoContourEdgePixels(depth: Float32Array, w: number, h: number, alpha: Float32Array, dist: Float32Array): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (alpha[i] < 0.5 || dist[i] > PHOTO_EDGE_CONTOUR_PX) continue;
    let mn = depth[i], mx = depth[i];
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const yy = y + dy, xx = x + dx;
      if (yy < 0 || yy >= h || xx < 0 || xx >= w) continue;
      const v = depth[yy * w + xx];
      if (v < mn) mn = v; else if (v > mx) mx = v;
    }
    if (mx - mn > PHOTO_EDGE_JUMP && mx - depth[i] > PHOTO_EDGE_JUMP * 0.4) out[i] = 1;
  }
  return out;
}

/**
 * Depth between two pixels (rise over run, 87 degrees) from which they are two surfaces. The steepest face in
 * 24 measurements reached 19, a hand before a body starts at about 40.
 */
export const APART = 20;
/** Rise over run across one cell of a photo's shell from which it is a step. The steepest face in 19 measurements reached 10.4. */
export const PHOTO_STEEP = 11;
/** `edgeFillGuard` from which a point lies inside the face. The side of a nose is steep, and still one surface. */
export const FACE_CORE = 0.99;

/**
 * Bilinear on one surface. Across a step the nearer pixel's surface: a mean would hang in the air between both.
 * `unit`: pixels that one unit of depth is drawn at.
 */
export function sampleSurface(depth: Float32Array, w: number, h: number, x: number, y: number, unit: number): number {
  const px = Math.max(0, Math.min(w - 1, x)), py = Math.max(0, Math.min(h - 1, y));
  const x0 = Math.floor(px), y0 = Math.floor(py), fx = px - x0, fy = py - y0;
  const right = x0 < w - 1 ? 1 : 0, down = y0 < h - 1 ? w : 0, i = y0 * w + x0;
  const a = depth[i], b = depth[i + right], c = depth[i + down], d = depth[i + right + down];
  const low = Math.min(a, b, c, d), high = Math.max(a, b, c, d);
  if ((high - low) * unit <= APART) return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
  const middle = (low + high) / 2, near = (fy < 0.5 ? (fx < 0.5 ? a : b) : fx < 0.5 ? c : d) > middle;
  let sum = 0, weight = 0;
  const add = (value: number, share: number) => { if ((value > middle) === near) { sum += value * share; weight += share; } };
  add(a, (1 - fx) * (1 - fy)); add(b, fx * (1 - fy)); add(c, (1 - fx) * fy); add(d, fx * fy);
  return sum / weight;
}

export function sampleBilinear(
  map: Float32Array,
  w: number,
  h: number,
  x: number,
  y: number,
): number {
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(w - 1, x0 + 1);
  const y1 = Math.min(h - 1, y0 + 1);
  const tx = Math.min(1, Math.max(0, x - x0));
  const ty = Math.min(1, Math.max(0, y - y0));
  const top = map[y0 * w + x0] * (1 - tx) + map[y0 * w + x1] * tx;
  const bot = map[y1 * w + x0] * (1 - tx) + map[y1 * w + x1] * tx;
  return top * (1 - ty) + bot * ty;
}

/** GLSL-style smoothstep: e0 altı 0, e1 üstü 1, arada Hermite geçiş. */
function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Ayrık kutu blur (x sonra y) — küçük kernel yeterli. */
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
