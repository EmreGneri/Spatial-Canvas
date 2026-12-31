import type { OrneklemePenceresi } from './reconstruction/videoReferenceSampling.ts';
import * as THREE from 'three';
import { sampleAoGrid, sampleImageGrid, sampleVolumePositions } from './reconstruction/index.ts';
import { applyLayerGap } from './reconstruction/layers.ts';
import { sampleMetricPhotoPositions, type MetricPhotoProjection } from './reconstruction/metricPhotoGeometry.ts';
import type { VideoGuideMask } from './reconstruction/videoDepthEdges.ts';

/**
 * Texture sözleşmesi — ARCHITECTURE.md ile birebir.
 *
 * y-flip politikası: tek yerde çözülür, o da burası. Texture upload'larında
 * flipY=true → v=1 = görselin ÜSTÜ. Başka hiçbir yerde (shader, UV, CPU)
 * flip yoktur.
 */

// 512×512 = 262.144 parçacık (eskiden 384² = 147.456; ölçüm: RTX 5070'te çizim 1M'de bile 165 fps tavanında).
export const POSITION_TEXTURE_SIZE = 512;

/** Depth: R32F, tek kanal, 0 = uzak / 1 = yakın. Satır 0 = görselin üstü. */
export function createDepthTexture(
  data: Float32Array,
  width: number,
  height: number,
): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, width, height, THREE.RedFormat, THREE.FloatType);
  tex.flipY = true; // v=1 → üst satır
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Point cloud dünya boyutları (Gün 2): yükseklik 2 birim, depth 0..1 → z -1..+1.
 * z ORİJİN ETRAFINDA ORTALANIR: OrbitControls hedefi (0,0,0) bulutun ortasına
 * denk gelsin diye. Ortalanmazsa yörünge bulutun arka yüzeyi etrafında döner.
 */
export const POINTS_WORLD_HEIGHT = 2;
/**
 * Sampler'ın depthRange sözleşmesi (DEĞİŞTİRME): z = (d − 0.5)·range,
 * range = 2 → dünya z ∈ [-1, +1]. GPU rampası/duvar sabitleri buna göre
 * kuruludur (shader'lardaki POINTS_DEPTH_RANGE / BACK_PLANE_Z).
 */
export const POINTS_DEPTH_RANGE = 2;

/**
 * 2.5D hacim bükme (veri katmanı): sahne yana döndürüldüğünde "düz kart"
 * görüntüsünü engellemek için ön plan öznesine (yüz/gövde) hafif elipsoit
 * kavis kazandırılır; arka plan düz kalır (w_fg ≈ 0). Yüksek α yüzü topa
 * çevirir ve arkada devasa boş çanak bırakır — düşük tutulur; kapalı hacim
 * rekonstrüksiyonu (sampler: ön/arka yüz + yan duvarlar) boşluğu kapatır.
 * z aralığı sözleşmesi değişmez: sonuç her zaman [-1, +1]'e kırpılır.
 */
export const VOLUME_CURVATURE = 0.1;

/**
 * Önem tabanlı örnekleme güvenlik sınırları: arka plan yoğunluğu ortalamanın
 * %15'inin altına düşmez, ön plan (yüz) yoğunluğu standart gridin en fazla
 * 2.5 katı olur. Yoğunluk = önem / ortalama önem; clamp birebir bunu uygular.
 */
export const SAMPLE_MIN_DENSITY = 0.15;
export const SAMPLE_MAX_DENSITY = 2.5;

/**
 * Home: RGBA32F, 384×384. xyz = rest position (the particle springs here),
 * w = opacity: foreground points are opaque and background points use the
 * sampler's low-opacity backdrop value.
 * Gün 3: positionTexture artık ping-pong RT texture'ı; simülasyon her karede
 * onu üzerine yazar, home CPU'dan bir kez doldurulur. Jitter tohumu artık
 * shader'larda aUv hash'iyle türetilir (w artık seed taşımaz).
 */
export function createHomeTexture(): THREE.DataTexture {
  const n = POSITION_TEXTURE_SIZE * POSITION_TEXTURE_SIZE;
  const data = new Float32Array(n * 4);
  // w ilk değeri rastgele olabilir; fillPositionsFromDepth üzerine α yazar.
  for (let i = 0; i < n; i++) {
    data[i * 4 + 3] = Math.random();
  }
  const tex = new THREE.DataTexture(
    data,
    POSITION_TEXTURE_SIZE,
    POSITION_TEXTURE_SIZE,
    THREE.RGBAFormat,
    THREE.FloatType,
  );
  tex.flipY = true;
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

export interface PositionFillOptions {
  /** Half-resolution video splats never upload a particle home texture. */
  videoSplatTarget?: Float32Array;
  layers?: import('./reconstruction/layers.ts').DepthLayers;
  layerGap?: number;
  /** Calibrated photo surface, already cropped and fitted with one similarity transform. */
  metricProjection?: MetricPhotoProjection | null;
  /** Elipsoit kavis şiddeti (α). 0 = kapalı (düz kart). Varsayılan VOLUME_CURVATURE. */
  curvature?: number;
  /**
   * Ön plan nesne maskesi (0..1, depth ile aynı çözünürlük): siluete AND
   * edilir (segmentation.ts → resample → Engine). Opsiyonel.
   */
  foregroundMask?: Float32Array;
  /**
   * Önem tabanlı UV örneklemesi: örnekleme noktaları yüz/ön plan bölgesine
   * yoğunlaşır (kısıtlar: SAMPLE_MIN/MAX_DENSITY). false = eski doğrusal grid.
   * Varsayılan KAPALI: world xy stays on the uniform grid, so a bent sampling
   * coordinate magnifies the subject in x/y but not z (see sampler.ts).
   */
  importanceSampling?: boolean;
  /** Preserve video UVs and depth regardless of segmentation mask. */
  fullFrame?: { cameraDistance: number; aspect?: number; projectInShader?: boolean };
  referenceVideo?: { aspect: number; depthRatio?: number };
  samplingWindow?: OrneklemePenceresi | null;
  /** Video-only disparity edge cleanup, 0 (off) through 4. */
  videoEdgeCleanup?: number;
  videoFlowConfidence?: Float32Array;
  videoGuideMask?: VideoGuideMask;
  /** Photo only: hide contour pixels on the far side of a depth edge (sampler.ts). */
  photoEdgeCull?: boolean;
  /** Face relief weight: no edge fill where the face shape is already physical (sampler.ts). */
  edgeFillGuard?: Float32Array;
  /** Photo only: edge fill sized from each part's own half-width (sampler.ts). */
  localEdgeFill?: boolean;
  /** Photo only: measured world depth of the subject (sampler.ts). */
  zSpan?: number;
  /** Override the default point cloud height for video frame fitting. */
  worldHeight?: number;
  /**
   * GÜN 6 (video 3D — madde 4): home texture güncelleme yumuşaklığı (0..1).
   * 1 = toptan yaz (varsayılan), <1 = eski home verisiyle karıştır: yeni =
   * eski·(1−blend) + yeni·blend. xyz blendlenir; w (iki seviyeli opaklık)
   * aynen yazılır — ara opaklık değeri üretilmez. Video modunda home her
   * karede değişir; toptan yazılırsa yay kuvveti parçacığı sürekli dürter
   * (atiyoloji kaybı, titreme). 0.8 parçacık ataletini korurken videoyu takip
   * eder.
   */
  blend?: number;
}

/**
 * Depth çıktısından home texture'ı doldurur (dinlenme konumları). Kapalı
 * hacim rekonstrüksiyonu rekonstrüksiyon katmanında yapılır (sampler.ts);
 * bu fonksiyon yalnızca GPU sözleşmesini üstlenir: aUv grid yazımı, y-flip
 * (upload'da) and w = alpha. Background texels are intentional, low-opacity
 * image-backed backdrop points; they are not dead samples.
 */
export function fillPositionsFromDepth(
  tex: THREE.DataTexture,
  depth: Float32Array,
  depthWidth: number,
  depthHeight: number,
  opts: PositionFillOptions = {},
) {
  const n = opts.videoSplatTarget ? POSITION_TEXTURE_SIZE / 2 : POSITION_TEXTURE_SIZE;
  const data = opts.videoSplatTarget ?? tex.image.data as Float32Array;
  const blend = opts.blend ?? 1;
  const xyz = opts.metricProjection && !opts.fullFrame
    ? sampleMetricPhotoPositions(opts.metricProjection, n)
    : sampleVolumePositions(depth, depthWidth, depthHeight, {
    gridSize: n,
    // A full overwrite samples straight into the texture: no 4 MB array and copy per frame.
    target: blend >= 1 ? data : undefined,
    worldHeight: opts.worldHeight ?? POINTS_WORLD_HEIGHT,
    depthRange: POINTS_DEPTH_RANGE,
    curvature: opts.curvature ?? VOLUME_CURVATURE,
    foregroundMask: opts.foregroundMask,
    importanceSampling: opts.importanceSampling === true,
    fullFrame: opts.fullFrame,
    referenceVideo: opts.referenceVideo,
    samplingWindow: opts.samplingWindow,
    videoEdgeCleanup: opts.videoEdgeCleanup,
    videoFlowConfidence: opts.videoFlowConfidence,
    videoGuideMask: opts.videoGuideMask,
    photoEdgeCull: opts.photoEdgeCull,
    edgeFillGuard: opts.edgeFillGuard,
    localEdgeFill: opts.localEdgeFill,
    zSpan: opts.zSpan,
    layers: opts.layers,
    layerGap: opts.layerGap,
  });
  if (opts.metricProjection && !opts.fullFrame && opts.layers && opts.layerGap)
    applyLayerGap(xyz, n, opts.layers, opts.layerGap);
  if (xyz === data) {
    // already written in place
  } else if (blend >= 1) {
    for (let o = 0, k = 0; o < data.length; o += 4, k += 4) {
      data[o] = xyz[k];
      data[o + 1] = xyz[k + 1];
      data[o + 2] = xyz[k + 2];
      data[o + 3] = xyz[k + 3];
    }
  } else {
    // GÜN 6 (madde 4): yeni konum eskiyle karışır — w iki seviyeli opaklık
    // aynen yazılır (ara değer üretilmez; aksi halde shader'lar nesne ayırmayı
    // yarı-opak sanar).
    const keep = 1 - blend;
    for (let o = 0, k = 0; o < data.length; o += 4, k += 4) {
      data[o] = data[o] * keep + xyz[k] * blend;
      data[o + 1] = data[o + 1] * keep + xyz[k + 1] * blend;
      data[o + 2] = data[o + 2] * keep + xyz[k + 2] * blend;
      data[o + 3] = xyz[k + 3];
    }
  }
  if (!opts.videoSplatTarget) tex.needsUpdate = true;
}

/**
 * GÖRSEL RENK TEXTURE'U (Tur 11): RGBA8, 384×384, home texture'ı ile aynı
 * grid düzeni. xyz değil — RGB piksel rengi (a = 255). Render shader'ları
 * bunu uImageTexture adıyla aUv'de okur: her parçacık, konumunun örneklediği
 * FOTOĞRAF pikselinin rengini taşır (varsayılan mavi derinlik rampası
 * yerine). fillImageColorTexture konumlarla BİREBİR aynı remap'i kullandığı
 * için renkler asla parçacıklardan kaymaz.
 */
export function createImageColorTexture(): THREE.DataTexture {
  const n = POSITION_TEXTURE_SIZE;
  const data = new Uint8Array(n * n * 4);
  const tex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.flipY = true; // v=1 → üst satır (y-flip politikası: yalnızca burada)
  tex.colorSpace = THREE.SRGBColorSpace; // sRGB enkode fotoğraf → doğru ton
  // Particles read texel centres, where both filters agree; the shell of Solid and Crystal reads between them.
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

const videoColorGrids = new WeakMap<THREE.DataTexture, Float32Array>();

export interface ImageColorFillOptions {
  samplingWindow?: OrneklemePenceresi | null;
  /** Önem tabanlı örnekleme — fillPositionsFromDepth ile AYNI ayar. Varsayılan KAPALI. */
  importanceSampling?: boolean;
  /**
   * Ön plan maskesi — fillPositionsFromDepth ile AYNI girdi (hizalama): renk
   * grid'i konum grid'iyle birebir aynı remap'i kurmalıdır, aksi halde
   * renkler parçacıklardan kayar. Opsiyonel.
   */
  foregroundMask?: Float32Array;
  /** Live video has no room for the photo-only AO pass on every frame. */
  skipAo?: boolean;
  /** Mask-aware edge colors (sampleImageGrid); on by default when a mask is given. */
  foregroundColorIsolation?: boolean;
  /** Photo: original model confidence (same grid as `foregroundMask`); see sampleImageGrid. */
  foregroundColorMask?: Float32Array;
}

/**
 * Renk texture'ını fotoğraf RGB'sinden doldurur (sampler.ts sampleImageGrid):
 * grid texel'i (i,j), konum texel'inin örneklediği aynı depth pikselini
 * fotoğrafta bilinear örnekler. `depth` remap'in kaynağıdır (konum katmanı
 * ile hizalama buradan gelir); rgb fotoğraf pikselleri 0..1'dir.
 */
export function fillImageColorTexture(
  tex: THREE.DataTexture,
  rgb: Float32Array,
  imgWidth: number,
  imgHeight: number,
  depth: Float32Array,
  depthWidth: number,
  depthHeight: number,
  opts: ImageColorFillOptions = {},
) {
  const n = POSITION_TEXTURE_SIZE;
  const data = tex.image.data as Uint8Array;
  const sampleOpts = {
    gridSize: n,
    samplingWindow: opts.samplingWindow,
    importanceSampling: opts.importanceSampling === true,
    foregroundMask: opts.foregroundMask,
    foregroundColorIsolation: opts.foregroundColorIsolation,
    foregroundColorMask: opts.foregroundColorMask,
    areaAverage: true,
  };
  // Reuse the 3 MiB sampling grid for each video texture.
  const scratch = opts.skipAo ? videoColorGrids.get(tex) : undefined;
  const grid = sampleImageGrid(rgb, imgWidth, imgHeight, depth, depthWidth, depthHeight, sampleOpts, scratch);
  if (opts.skipAo && scratch !== grid) videoColorGrids.set(tex, grid);
  // ALPHA = bakılı oklüzyon (Gün C): aynı remap, aynı hizalama. Render
  // shader'ları .a'yı AO çarpanı olarak tüketir (uAoStrength); ek texture yok.
  const ao = opts.skipAo ? null : sampleAoGrid(depth, depthWidth, depthHeight, sampleOpts);
  for (let o = 0, k = 0, a = 0; o < data.length; o += 4, k += 3, a++) {
    data[o] = Math.round(grid[k] * 255);
    data[o + 1] = Math.round(grid[k + 1] * 255);
    data[o + 2] = Math.round(grid[k + 2] * 255);
    data[o + 3] = ao ? Math.round(Math.min(1, Math.max(0, ao[a])) * 255) : 255;
  }
  tex.needsUpdate = true;
}
