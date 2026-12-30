import { PORTRAIT_POSITION } from '../engine/reconstruction/portraitAnatomy.ts';
import * as THREE from 'three';
import { LIGHT_DIRECTION_GLSL, SOURCE_COLOR_GLSL } from './sourceColor.ts';
import { POINTS_DEPTH_RANGE, POINTS_WORLD_HEIGHT, POSITION_TEXTURE_SIZE } from '../engine/buffers';
import { VIDEO_BACKDROP_OPACITY } from '../engine/reconstruction/sampler';
import type { ParamDef } from '../engine/params';

/**
 * POINT CLOUD MATERIAL — render katmanı. Sahiplik: Zeynep.
 *
 * `src/engine/points.ts` içindeki yer tutucu material'ın yerine geçer:
 *   engine.setPointsMaterial(createPointCloudMaterial())
 *
 * Sözleşme (ARCHITECTURE.md · Point Cloud Sözleşmesi):
 * - Konumlar CPU dizisinden değil, `uPositions` texture'ından okunur. Geometri
 *   yalnızca `aUv` grid'ini taşır; position attribute boş, frustumCulled = false
 *   (ikisini de points.ts kurar, burası ona dokunmaz).
 * - `uPositions` zorunlu. Ping-pong nedeniyle okunan texture her karede
 *   değiştiği için değerini **Engine yazar** — burada yalnızca tanımlanır.
 * - z orijine ortalıdır (−1..+1); renk rampası için `z / POINTS_DEPTH_RANGE + 0.5`.
 * - `w` kanalı parçacık başına OPASİTE'dir (α): Tur 11'den beri İKİ seviyeli
 *   — 1 = ön plan, BACKDROP_OPACITY (0.4) = arka plan noktası (tek buffer).
 *   Değeri veri katmanı yazar (sampler.ts, buffers.ts); shader burada alpha
 *   çarpanı olarak tüketir. Jitter tohumu artık aUv hash'iyle türetilir.
 * - RENK (Tur 11): `uImageTexture` varsa (uHasImage = 1) parçacık rengi
 *   fotoğraftan gelir — `texture2D(uImageTexture, sourceColorUv(vUv))`; vUv = aUv olduğu
 *   için texel (i,j) konumla birebir aynı fotoğraf pikselini okur. Değerini
 *   Engine.setPhoto yazar (fotoğraf setDepth'te aynı remap ile grid'e
 *   örneklenir). uHasImage = 0 iken (kamera/video) eski derinlik rampası.
 */

export interface PointCloudMaterialUniforms {
  /**
   * Simülasyonun ping-pong RT texture'ı. Değeri Engine her karede yazar;
   * material'ın kendisi asla atama yapmaz. İlk kare çizilmeden önce Engine
   * mutlaka yazdığı için başlangıçtaki null hiçbir draw call'a ulaşmaz.
   */
  uPortraitWeight: { value: number };
  uPortraitDelta: { value: THREE.Texture | null };
  uPositions: { value: THREE.Texture | null };
  /** 2..20 — birim mesafedeki nokta boyutu (piksel) */
  uPointSize: { value: number };
  /** 1 for live video; keeps photo and synthetic point sizing unchanged at 0. */
  uVideoFootprint: { value: number };
  uPhotoRayDistance: { value: number };
  uVideoRayDistance: { value: number };
  uPhotoWideFill: { value: number };
  uTextureQuality: { value: number };
  /** Reference video viewport height in CSS pixels (Engine); zero outside Engine. */
  uViewportHeightPx: { value: number };
  /** Reference renderer grid spacing; only video sizing uses this. */
  uVideoWorldStep: { value: number };
  /**
   * Live video: newest Worker person mask (R32F, full source frame, Engine.setVideoLiveMask).
   * While on it replaces the opacity written with the last depth frame; position stays depth-timed.
   */
  uLiveMask: { value: THREE.Texture | null };
  uLiveMaskOn: { value: number };
  uLiveMaskOffset: { value: THREE.Vector2 };
  /** Renderer pixel ratio / startup ratio (Engine). Keeps photo sprites steady under adaptive DPR. */
  uDprScale: { value: number };
  /** 1: Engine draws opaque discs (diskLook.ts) instead of this soft cloud. No shader reads it. */
  uDiskLook: { value: number };
  /** Disc look only: near discs grow and far ones shrink, 0..1 (at 1 twice and half the size). */
  uDiskDepth: { value: number };
  /** Content-adaptive photo energy; video and depth ramps retain unit energy. */
  uPhotoEnergy: { value: number };
  /** 0..1 — aUv hash tohumuyla boyut saçılması; 0 = hepsi eşit boyutta */
  uSizeJitter: { value: number };
  /**
   * 0..1 — Z hacmi. Ön plan parçacıkları tohumlarına göre kendi ön yüzeyleri
   * ile sabit arka düzlem (z = −0.5) arasına dağıtılır; 0 = kapalı (yalnızca
   * ön yüzey, eski 2.5D görünüm), 1 = arka düzleme kadar dolu blok.
   * Veri katmanı yan duvar üretmiyor (volume.ts) — hacim burada doğuyor.
   */
  uExtrusionDepth: { value: number };
  /** derinlik rampasının yakın ucu (z = +1) */
  uNearColor: { value: THREE.Color };
  /** derinlik rampasının uzak ucu (z = −1) */
  uFarColor: { value: THREE.Color };
  /**
   * Fotoğraf renk texture'ı (Tur 11): 384×384 RGBA8, konum grid'iyle aynı
   * eşleme (sampler.ts sampleImageGrid). Değerini Engine.setPhoto yazar;
   * null iken (kamera/video) uHasImage = 0'dır ve derinlik rampası kullanılır.
   * Tur 12: video aktifken Engine buraya canlı VideoTexture bağlar.
   */
  uImageTexture: { value: THREE.Texture | null };
  uDecodeVideo: { value: number };
  /** 0 = fotoğraf yok (derinlik rampası), 1 = fotoğraf renkleri açık */
  uHasImage: { value: number };
  /**
   * Nesne ayırma (Tur 12 — şikayet 4): 1 → arka plan parçacıkları (w < 0.5)
   * tamamen atılır (beyaz kağıt/perde yok, yalnızca büst); 0 → tüm sahne
   * çizilir ve arka plan pikselleri parlayıp özneyi yutmasın diye karartılır.
   * Değerini Engine.setObjectSeparation yazar.
   */
  uObjectSeparation: { value: number };
  /**
   * Renk modu (Tur 12 — şikayet 3): 1 (varsayılan) → parçacık rengi doğrudan
   * görselin RGB dokusundan (uImageTexture); 0 → dokular yok sayılır, renk
   * uNearColor/uFarColor derinlik gradyanından türetilir. Değerini
   * Engine.setUseTextureColor yazar.
   */
  uUseTextureColor: { value: number };
  /** 0..1 — nokta kenarının yumuşaklığı; 0 = sert daire */
  uSoftness: { value: number };
  /** 0..3 — genel parlaklık çarpanı */
  uBrightness: { value: number };
  /**
   * GÜN 6 (3D iyileştirme 1) — yüzey normalleri + ışık: 0..1 ışık şiddeti.
   * 0 = kapalı (eski düz görünüm). Normal, uPositions komşu texellerinden
   * türetilir (CPU/ek texture gerekmez).
   */
  uLightStrength: { value: number };
  /** Işık yönü (dünya uzayı, normalize) — n·light diffuse. */
  uLightDir: { value: THREE.Vector3 };
  /** How far the light swings around the picture, 0..1; 0 keeps it still. */
  uLightMotion: { value: number };
  /** Seconds; written by Engine. */
  uTime: { value: number };
  /**
   * GÜN 6 (3D iyileştirme 2) — fresnel: 0..1. Siluet kenarlarını n·view
   * yönüne göre aydınlatır (hacim hissi). Power = uFresnelStrength * 5 + 1.
   */
  uFresnelStrength: { value: number };
  /** Normal türetme ölçeği — aşırı kavisli/bantlı depth'te normale gürültü.
   *  Küçük tut; büyükçe yüzey çizgileri görünür. */
  uNormalScale: { value: number };
  /**
   * GÜN C — bakılı oklüzyon şiddeti (0..1). Oklüzyon renk grid'inin ALPHA
   * kanalında gelir (sampler.computeAoMap): çukurlar kararır, kabartma okunur.
   * Doku yokken / video dokusunda alpha = 1 → etkisiz. 0 = kapalı.
   */
  uAoStrength: { value: number };
  /** Gün A (fog) — global look köprüsünden (Engine.lookUniforms) yazılır. */
  uFogDensity: { value: number };
  uFogColor: { value: THREE.Color };
}

/**
 * Parametre sözleşmesi (Gün 4): point cloud modunun preset'e giren kolları.
 * Renkler hex olarak serileştirilir (kind: 'color'). uPositions hesaplanır,
 * kullanıcı kolu değil — yok.
 */
export const POINTS_PARAMS: ParamDef[] = [
  { key: 'uPointSize', label: 'nokta boyutu', min: 2, max: 20, default: 6 },
  { key: 'uDiskLook', label: 'disk görünümü', min: 0, max: 1, default: 0, kind: 'toggle' },
  { key: 'uDiskDepth', label: 'yakın disk farkı', min: 0, max: 1, default: 0.5 },
  { key: 'uSizeJitter', label: 'boyut saçılması', min: 0, max: 1, default: 0.3 },
  { key: 'uExtrusionDepth', label: 'Extrusion Depth', min: 0, max: 1, default: 0 },
  { key: 'uNearColor', label: 'yakın rengi', min: 0, max: 1, default: 0, kind: 'color' },
  { key: 'uFarColor', label: 'uzak rengi', min: 0, max: 1, default: 0, kind: 'color' },
  { key: 'uSoftness', label: 'yumuşaklık', min: 0, max: 1, default: 0.5 },
  { key: 'uBrightness', label: 'parlaklık', min: 0, max: 3, default: 1 },
  { key: 'uLightStrength', label: 'ışık gölgesi', min: 0, max: 1, default: 0.45 },
  { key: 'uLightMotion', label: 'ışık hareketi', min: 0, max: 1, default: 0 },
  { key: 'uFresnelStrength', label: 'kenar parlaması', min: 0, max: 1, default: 0.35 },
  { key: 'uNormalScale', label: 'normal ölçeği', min: 0, max: 2, default: 0.8 },
  { key: 'uAoStrength', label: 'oklüzyon (AO)', min: 0, max: 1, default: 0.6 },
];

/** ShaderMaterial, uniform'ları tipli görünsün diye daraltılmış. */
export type PointCloudMaterial = THREE.ShaderMaterial & {
  uniforms: PointCloudMaterialUniforms;
};

/** Position grid the photo brightness/bloom profile (modKalite.ts) was calibrated on. */
const PHOTO_TUNED_GRID = 384;

/** Bring the summed discs to the photo's own brightness. Where they pile up, the bright tail is capped before
 * the overlap compresses its tonal detail. Where a larger screen spreads them apart (their size is in physical
 * pixels), they gain the lost energy, up to the point where a single disc is as bright as its photo pixel. */
export function computePhotoEnergy(
  grid: number, dprScale: number, bufferHeight: number,
  projectionY: number, aspect: number, linearP95: number,
): number {
  if (![grid, dprScale, bufferHeight, projectionY, aspect, linearP95]
    .every((value) => Number.isFinite(value) && value > 0) || linearP95 < 1 / 255) return 1;
  // Default sprite: diameter 6, jitter 0.3, integrated soft-disc alpha 0.575.
  const discEnergy = Math.PI / 16 * 6 ** 2 * (1 + 0.3 ** 2 / 3) * 0.575;
  const focalPx = 0.5 * projectionY * bufferHeight;
  const overlap = discEnergy * (PHOTO_TUNED_GRID / grid) ** 2
    * (grid * dprScale / focalPx) ** 2 / aspect;
  const gain = Math.max(1, Math.min((grid / PHOTO_TUNED_GRID) ** 2, 1 / overlap));
  return Math.min(gain, 1 / (overlap * linearP95));
}

const VERTEX = /* glsl */ `
  uniform sampler2D uPositions;
      ${PORTRAIT_POSITION}
  uniform float uPointSize;
  uniform float uPhotoRayDistance;
  uniform float uVideoRayDistance;
  uniform float uPhotoWideFill;
  uniform float uTextureQuality;
  uniform float uSoftness;
  varying float vDiscSoftness;
  varying vec2 vFillStep;
  varying vec3 vPhotoBridge;
  uniform float uVideoFootprint;
  uniform float uHasImage;
  uniform float uObjectSeparation;
  uniform float uViewportHeightPx;
  uniform float uVideoWorldStep;
  uniform sampler2D uLiveMask;
  uniform float uLiveMaskOn;
  uniform vec2 uLiveMaskOffset;
  uniform vec4 uSourceUvTransform;
  uniform float uDprScale;
  uniform float uSizeJitter;
  uniform float uExtrusionDepth;
  uniform float uNormalScale;

  attribute vec2 aUv;

  varying vec2 vUv;
  varying float vDepth;
  varying float vOpacity;
  varying float vExtrusion;
  varying vec3 vNormal;
  varying vec3 vViewDir;
  varying float vViewDepth;

  /**
   * Hacmin arka sınırı (z, orijine ortalı ±1 sözleşmesinde). Parçacıklar ön
   * yüzeyleriyle bu düzlem arasına dağıtılır; veri katmanı yalnızca ön yüzey
   * + ince kabuk üretiyor (volume.ts: "KAPALI MESH / SIDE-WALL ÜRETMEZ"),
   * yan duvarlar bu yüzden render tarafında doğuyor.
   */
  const float BACK_PLANE_Z = -0.5;
  const float TEX_STEP = 1.0 / ${POSITION_TEXTURE_SIZE}.0;

  void main() {
    vec4 pos = portraitPosition(aUv);

    // Tur 11: renk, konumla aynı texel'i örnekler (uImageTexture grid ile
    // birebir eşleşir) — parçacık kendi fotoğraf pikselinin rengini alır.
    vUv = aUv;

    // z orijin etrafında ortalı (−1..+1) → rampa için 0..1'e geri.
    vDepth = clamp(pos.z / ${POINTS_DEPTH_RANGE.toFixed(1)} + 0.5, 0.0, 1.0);

    // w = parçacık opaklığı (α): 1 ön plan, 0.4 arka plan (Tur 11 — tek
    // buffer). Veri katmanı yazar, simülasyon korur.
    vOpacity = clamp(pos.w, 0.0, 1.0);
    // Live video: same threshold and dim level as sampler.ts, from the mask that is newer than
    // the depth frame. aUv covers the sampling window, the mask the whole source frame.
    if (uLiveMaskOn > 0.5) {
      vec2 maskUv = uSourceUvTransform.xy + aUv * uSourceUvTransform.zw - uLiveMaskOffset;
      bool inside = all(greaterThanEqual(maskUv,vec2(0.0))) && all(lessThanEqual(maskUv,vec2(1.0)));
      vOpacity = inside && texture2D(uLiveMask, maskUv).r >= 0.5
        ? 1.0 : ${VIDEO_BACKDROP_OPACITY.toFixed(1)};
    }

    // Tohum artık aUv hash'i: parçacık başına sabit, 0..1, boyut saçılması.
    // DİKKAT: pos.w BURADA KULLANILAMAZ — o opaklık ve yalnızca iki değeri var
    // (1 / 0.4). Onunla dağıtım yapılsaydı blok değil iki ince levha çıkardı.
    float seed = fract(sin(aUv.x * 12.9898 + aUv.y * 78.233) * 43758.5453);

    // -- Z HACMİ (Volumetric Shell): %70 ön yüzey / %30 kavisli arka dolgu --
    // Ön yüzeyin (yüz, göz, elbise) netliği KESİNLİKLE korunur: seed < 0.7
    // olan parçacıklar ön yüzeyde (pos.z) kalır — dağıtım, parçacıkların
    // çoğunu boşluğa fırlatan eski "her seed'i Z'ye yay" mantığının tersine
    // yalnızca kalan %30'u arkaya kavisli döker.
    //
    // Yalnızca ön plana uygulanır (w >= 0.5): arka plan noktaları veri
    // katmanının koyduğu duvardır, onları öne çekmek duvarı bulanıklaştırır.
    // t = (seed − 0.7) / 0.3: seed < 0.7 için 0 (tam ön yüzey), 0.7..1
    // aralığında 0..1'e çekilir; uExtrusionDepth arka kütle kalınlığını ayarlar.
    float t = clamp((seed - 0.7) / 0.3, 0.0, 1.0);
    float extrude = t * uExtrusionDepth * step(0.5, vOpacity);
    if (uHasImage > 0.5 && uVideoFootprint < 0.5 && uObjectSeparation < 0.5) extrude = 0.0;

    // Hedef ASLA parçacığın önüne düşmez: zaten arka düzlemden geride olan bir
    // parçacık (siluet kenarındaki döküm) öne çekilmesin diye min() ile kırpılır.
    float backZ = min(pos.z, BACK_PLANE_Z);
    // Avoid a second translucent copy of the entire moving scene.
    if (uVideoFootprint > 0.5 && uObjectSeparation < 0.5) extrude = 0.0;
    float z = mix(pos.z, backZ, extrude);

    // Fragment gölgelemesi bu değeri okur: 0 = ön yüzey, büyüdükçe içeri.
    vExtrusion = extrude;

    // GÜN 6 (3D iyileştirme 1) — YÜZEY NORMALİ: komşu texellerin z farkından.
    // dz/dx, dz/dy → yüzey eğimi; ama ön yüze bakarken z artışı "bize doğru"
    // (: z = (d−0.5)·2). Normal = normalize(−D·dzdx, −D·dzdy, 1) — düz yüzey
    // (0,0,1), kavisler yönelir. ORİJİNAL yüzey z'sinden (pos.z, extrude
    // öncesi) türetilir: arka dolgu parçacıkları da aynı normali alır, hacim
    // yekpare bir kesit gibi ışık alır.
    vec4 pL = portraitPosition(aUv + vec2(-TEX_STEP, 0.0));
    float zL = pL.z;
    vec4 pR = portraitPosition(aUv + vec2(TEX_STEP, 0.0));
    float zR = pR.z;
    vec4 pD = portraitPosition(aUv + vec2(0.0, -TEX_STEP));
    float zD = pD.z;
    vec4 pU = portraitPosition(aUv + vec2(0.0, TEX_STEP));
    #if defined(REVEAL_SURFACE) && REVEAL_SURFACE == 1
      // Interpolated depth between two planes must not leave an opaque
      // dotted line across a disocclusion. Keep both actual endpoints.
      vec2 search = normalize(cameraPosition.xy + vec2(1e-7)) * (3.0 * TEX_STEP);
      vec4 back = portraitPosition(aUv + search);
      vec4 front = portraitPosition(aUv - search);
      if (min(back.w, front.w) > 0.8 && front.z - pos.z > 0.07 && pos.z - back.z > 0.07
          && front.z - back.z > 0.35) vOpacity = 0.0;
    #endif
    float zU = pU.z;
    vec3 surf = normalize(vec3(
      -(zR - zL) * uNormalScale,
      -(zU - zD) * uNormalScale,
      1.0
    ));
    vNormal = surf;

    // GÜN 6 (3D iyileştirme 2) — görüş yönü (dünya uzayı) — fresnel için.
    vec3 worldPos = vec3(pos.xy, z);
    // Reconstruct the reference-camera ray from the flat image grid. Keep
    // the front surface on that ray while leaving extrusion behind it.
    bool photoRays = uPhotoRayDistance > 0.0 && uVideoFootprint < 0.5 && uHasImage > 0.5;
    if (photoRays) worldPos.xy *= 1.0 - pos.z / uPhotoRayDistance;
    // Keep each video sample on its original camera ray. Otherwise a depth
    // change alone moves RGB sideways and opens cracks between adjacent planes.
    float videoRayScale = 1.0;
    if (uVideoFootprint > 0.5 && uVideoRayDistance > 0.0) {
      videoRayScale = max(0.1, 1.0 - pos.z / uVideoRayDistance);
      worldPos.xy *= videoRayScale;
    }
    vViewDir = normalize(cameraPosition - worldPos);

    vec4 mv = modelViewMatrix * vec4(worldPos, 1.0);
    // Gün A (fog): kamera uzaklığı — fragment sis karışımı bu değeri kullanır.
    vViewDepth = -mv.z;

    // Tohumla boyut saçılması. 1 etrafında simetrik: ortalama boyut sabit kalır,
    // uSizeJitter = 0 iken çarpan tam 1 olur (saçılma kapanır).
    float scatter = uSizeJitter;
    vDiscSoftness = uSoftness;
    float diameterScale = 1.0;
    if (uTextureQuality > 0.5) {
      // Keep deliberate high-scatter presets and the zero endpoint. At
      // ordinary settings a less random footprint suppresses surface grain.
      scatter *= mix(0.2, 1.0, smoothstep(0.3, 0.85, scatter));
      // Preserve expected additive energy: E[(1 + uniform(-j,j))^2].
      diameterScale = sqrt((3.0 + uSizeJitter*uSizeJitter) / (3.0 + scatter*scatter));
      if (uVideoFootprint < 0.5) {
        // Photo discs are smaller than the video footprint. Soften the rim
        // to suppress subpixel shimmer, conserving the integrated smoothstep.
        float s = uSoftness;
        float t = s + 1.12 * s * (1.0-s) * smoothstep(0.0, 0.5, s);
        vDiscSoftness = min(t, 1.0);
        t = vDiscSoftness;
        diameterScale *= sqrt((1.0-s+0.3*s*s) / (1.0-t+0.3*t*t));
      }
    }
    float jitter = mix(1.0 - scatter, 1.0 + scatter, seed) * diameterScale;

    // max() kırpması ZORUNLU: kameranın arkasına/üstüne düşen noktalarda
    // -mv.z ~ 0 olur, bölme patlar ve dev noktalar ekranı beyazlatır.
    // gl_PointSize is physical pixels; the DPR scale keeps the sprite's
    // on-screen size under adaptive DPR. The video path intentionally follows
    // the reference CSS viewport sizing instead.
    float legacySize = uPointSize * jitter * uDprScale / max(-mv.z, 0.1);
    // Reference appearance: soft additive sprites use projected
    // world grid spacing. Keep the photo sizing path above unchanged.
    float videoSize = uPointSize * jitter * uVideoWorldStep * projectionMatrix[1][1]
      * 0.5 * uViewportHeightPx / max(-mv.z, 0.1);
    // Scale the footprint with the grid to avoid depth-driven brightness pumping.
    videoSize *= videoRayScale;
    gl_PointSize = mix(legacySize, videoSize, step(0.5, uVideoFootprint));

    vPhotoBridge = vec3(0.0);
    vFillStep = vec2(0.0);
    #ifndef VIDEO_OCCLUSION_CORE
    bool videoScene = uVideoRayDistance > 0.0 && uVideoFootprint > 0.5 && uObjectSeparation < 0.5
      && viewMatrix[2][2] < 0.9998;
    if ((photoRays || videoScene) && extrude < 0.001 && vOpacity >= 0.5 && uViewportHeightPx > 0.0) {
      // Only the farther surface may extend toward an opening. Reuse the
      // four normal samples. Never connect a discarded silhouette pixel.
      vec4 q = pL;
      vec2 inward = vec2(TEX_STEP, 0.0);
      if (pR.z > q.z) { q = pR; inward = vec2(-TEX_STEP, 0.0); }
      if (pD.z > q.z) { q = pD; inward = vec2(0.0, TEX_STEP); }
      if (pU.z > q.z) { q = pU; inward = vec2(0.0, -TEX_STEP); }
      if (q.w >= 0.5 && q.z - pos.z > 0.015 && mv.z < -0.1) {
        vec2 stepXY = q.xy - pos.xy;
        q.xy *= 1.0 - q.z / (photoRays ? uPhotoRayDistance : uVideoRayDistance);
        vec3 next = (modelViewMatrix * vec4(q.xyz, 1.0)).xyz;
        vec2 delta = (next.xy / max(-next.z, 0.1) - mv.xy / -mv.z)
          * (0.5 * uViewportHeightPx * projectionMatrix[1][1]);
        float gap = length(delta);
        float diameter = max(gl_PointSize, 1.0);
        // Keep the original small-gap rule at the reference view. Only
        // extrapolate a wider strip when the far side has stable support.
        float pixels = gap / max(uDprScale, 0.001);
        // Scale the angular budget with output resolution, with a hard
        // raster cost ceiling even on a large export or a high-DPI display.
        float budget = clamp(uViewportHeightPx / 768.0, 0.75, 1.4);
        float widePixels = gap / budget;
        if (next.z < -0.1 && dot(delta, stepXY) > 0.0 && gap > diameter + 0.25
            && (pixels < 12.0 || widePixels < 88.0) && dot(stepXY, stepXY) < 0.001) {
          float narrow = 1.0 - smoothstep(9.0, 12.0, pixels);
          float wide = 0.0;
          float facing = viewMatrix[2][2];
          if (pixels > 9.0 && widePixels < 88.0 && facing < 0.998 && facing > 0.15 && uPhotoWideFill > 0.0) {
            vec2 inner = aUv + 3.0 * inward;
            vec4 a = portraitPosition(aUv + inward);
            vec4 b = portraitPosition(aUv + 2.0 * inward);
            vec4 c = portraitPosition(inner);
            float spread = max(abs(a.z-pos.z), max(abs(b.z-pos.z), abs(c.z-pos.z)));
            // A sloping depth edge can span several texels. Continue each
            // short section only while moving toward the background. Do
            // not pull colour through a second, nearer silhouette.
            if (uObjectSeparation < 0.5 && min(a.w, b.w) >= 0.5
                && max(a.z, b.z) <= pos.z + 0.025 && widePixels < 54.0) {
              wide = (1.0 - smoothstep(0.988, 0.998, facing))
                * (1.0 - smoothstep(40.0, 54.0, widePixels)) * uPhotoWideFill;
            }
            if (min(a.w, min(b.w, c.w)) >= 0.5 && spread < min(0.045, 0.3 * (q.z-pos.z))
                && all(greaterThan(inner, vec2(0.0))) && all(lessThan(inner, vec2(1.0)))) {
              wide = max(wide, (1.0 - smoothstep(0.98, 0.998, facing)) * smoothstep(0.15, 0.35, facing)
                * (1.0 - smoothstep(70.0, 88.0, widePixels)) * uPhotoWideFill);
            }
          }
          float trust = mix(narrow, 1.0, wide);
          vec2 extension = delta * ((1.0 - diameter / gap) * trust);
          vPhotoBridge = vec3(extension.x, -extension.y, diameter);
          float extent = max(abs(extension.x), abs(extension.y));
          gl_PointSize = diameter + 2.0 * extent;
          if (wide > 0.0) {
            // Center the raster square on the segment to bound overdraw.
            mv.xy += extension * (-mv.z / (uViewportHeightPx * projectionMatrix[1][1]));
            gl_PointSize = diameter + extent;
            vFillStep = inward;
          }
        }
      }
    }
    #endif
    gl_Position = projectionMatrix * mv;
  }
`;

const FRAGMENT = /* glsl */ `
  varying vec3 vPhotoBridge;
  varying vec2 vFillStep;
  uniform vec3 uNearColor;
  uniform vec3 uFarColor;
  uniform sampler2D uImageTexture;
  ${SOURCE_COLOR_GLSL}
  uniform float uHasImage;
  uniform float uObjectSeparation;
  uniform float uVideoFootprint;
  uniform float uPhotoEnergy;
  uniform float uUseTextureColor;
  varying float vDiscSoftness;
  uniform float uBrightness;
  ${LIGHT_DIRECTION_GLSL}
  uniform float uLightStrength;
  uniform float uFresnelStrength;
  uniform float uAoStrength;
  uniform float uFogDensity;
  uniform vec3 uFogColor;

  varying vec2 vUv;
  varying float vDepth;
  varying float vOpacity;
  varying float vExtrusion;
  varying vec3 vNormal;
  varying vec3 vViewDir;
  varying float vViewDepth;

  /** Arka düzleme oturan parçacık bu oranda karartılır (0.5 = %50 koyu). */
  const float EXTRUSION_SHADE = 0.5;
  /** Grid size the photo look was tuned at (see ENERGY note in main()). */
  const float PHOTO_GRID_ENERGY = ${((PHOTO_TUNED_GRID / POSITION_TEXTURE_SIZE) ** 2).toFixed(4)};
  /** Photo plate edge fade, as a fraction of the frame on each side. */
  const float PHOTO_EDGE_FADE = 0.12;
  void main() {
    // Tur 12 (şikayet 4): nesne ayırma AÇIK iken arka plan parçacıkları
    // (w = BACKDROP_OPACITY < 0.5) tamamen atılır — ekranda beyaz kağıt/
    // perde kalmaz, yalnızca 3B büst görünür.
    // VIDEO: backdrop is DIMMED, never discarded (the subject stays readable
    // against a still-visible scene). Photo keeps the discard.
    if (uVideoFootprint < 0.5 && uObjectSeparation > 0.5 && vOpacity < 0.5) discard;

    // Nokta merkezinden radyal mesafe, kenarda 1.0 olacak şekilde.
    float r = length(gl_PointCoord - 0.5) * 2.0;
    float fill = 0.0;
    if (vPhotoBridge.z > 0.0) {
      // Distance to a short segment, not a larger disk. The original
      // footprint stays anchored and the fill stops before the next sample.
      vec2 span = vPhotoBridge.xy;
      float diameter = vPhotoBridge.z;
      float extent = max(abs(span.x), abs(span.y));
      bool wide = any(notEqual(vFillStep, vec2(0.0)));
      vec2 px = (gl_PointCoord - 0.5) * (diameter + (wide ? extent : 2.0 * extent));
      if (wide) {
        px += 0.5 * span;
        fill = smoothstep(0.5 * diameter, 2.0 * diameter, length(px));
      }
      float along = clamp(dot(px, span) / max(dot(span, span), 1e-6), 0.0, 1.0);
      r = 2.0 * length(px - along * span) / diameter;
    }
    if (r > 1.0) discard;

    // Soft particle: sert daire yerine yumuşayan kenar. uSoftness = 0'da
    // smoothstep'in iki eşiği çakışıp tanımsız davranmasın diye alt sınır var.
    float soft = max(vDiscSoftness, 0.001);
    float alpha = 1.0 - smoothstep(1.0 - soft, 1.0, r);

    // Opaklık (Tur 11): ön plan 1.0, arka plan noktaları 0.4 — iki katman
    // tek buffer'da, tek draw call; mantık hatası yok, w doğrudan alpha.
    // VIDEO: vOpacity already holds VIDEO_BACKDROP_OPACITY (sampler.ts); this one
    // multiply is the only attenuation (no discard, no extra constant).
    alpha *= vOpacity;

    // Additive stacking: per-pixel energy grows with particle density. Photo
    // post-FX (bloom threshold, exposure) was tuned at the 384x384 grid, so the
    // 512x512 grid must deposit the same energy per pixel or the whole subject
    // saturates and bloom floods the frame. Video keeps the reference sprite.
    alpha *= mix(PHOTO_GRID_ENERGY, 1.0, step(0.5, uVideoFootprint));
    alpha *= uPhotoEnergy;
    // Photo seen from the side: more points land on one pixel. The plate's per-pixel foreshortening is
    // |n.ray| / cos(off-axis angle); the bare ray term would also darken a zoomed front view's edges.
    vec3 viewRay = normalize(vViewDir);
    float plateFacing = abs(viewRay.z) / max(dot(vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]), viewRay), 1e-3);
    alpha *= mix(clamp(plateFacing, 0.2, 1.0), 1.0, step(0.5, uVideoFootprint));

    // PLATE EDGE (photo only): the outer band of the grid melts into the black
    // canvas, so a photo without a separated subject does not read as a hard
    // rectangle. Product of the two axes rounds the corners. Video is untouched.
    vec2 edge = smoothstep(0.0, PHOTO_EDGE_FADE, min(vUv, 1.0 - vUv));
    // The edges of a full photograph contain real scene content.
    if (uHasImage < 0.5 || uObjectSeparation > 0.5)
      alpha *= mix(edge.x * edge.y, 1.0, step(0.5, uVideoFootprint));

    // Renk (Tur 12 — şikayet 3): uUseTextureColor AÇIK ve doku varsa parçacık
    // kendi pikselinin RGB'sini alır (fotoğraf grid'i ya da canlı video);
    // KAPALI ise doku yok sayılır, renk Near/Far derinlik gradyanından gelir.
    // ALPHA kanalı = bakılı oklüzyon (Gün C); doku yokken 1 (nötr).
    vec4 img = uHasImage > 0.5 ? decodeSourceColor(texture2D(uImageTexture, sourceColorUv(vUv))) : vec4(0.0, 0.0, 0.0, 1.0);
    // Smooth the continuation with actual far-side colors. Never sample
    // across the foreground edge or recolor the original particle core.
    if (fill > 0.0 && uUseTextureColor > 0.5) {
      vec3 inner = decodeSourceColor(texture2D(uImageTexture, sourceColorUv(vUv + vFillStep))).rgb
        + decodeSourceColor(texture2D(uImageTexture, sourceColorUv(vUv + 2.0 * vFillStep))).rgb
        + decodeSourceColor(texture2D(uImageTexture, sourceColorUv(vUv + 3.0 * vFillStep))).rgb;
      img.rgb = mix(img.rgb, (img.rgb + inner) * 0.25, fill);
    }
    vec3 col = (uHasImage > 0.5 && uUseTextureColor > 0.5)
      ? img.rgb
      : mix(uFarColor, uNearColor, vDepth);
    // OKLÜZYON: çukurlar (göz boşluğu, çene altı, kol-gövde arası) kararır —
    // bulutta hacmi okutan en güçlü ipucu. uAoStrength = 0 → nötr.
    col *= mix(1.0, img.a, uAoStrength);
    // Tur 12 (şikayet 4): nesne ayırma KAPALI iken arka plan pikselleri
    // derinlikle karartılır (×0.4) — parlak duvar büstü yutmasın.
    if (uVideoFootprint < 0.5 && uObjectSeparation < 0.5 && vOpacity < 0.5) col *= 0.4;

    // SAHTE GÖLGELENDİRME: içeri itilen parçacık kararır. Yan duvarlar boyunca
    // ön yüzeyden arkaya doğru sürekli bir gradyan oluşur — hacmi okutan şey
    // konumdan çok bu; düz renkli bir blok profilden yine yassı görünürdü.
    // vExtrusion = 0 iken çarpan tam 1: efekt kapalıyken renk hiç değişmez.
    col *= 1.0 - EXTRUSION_SHADE * vExtrusion;

    // GÜN 6 (3D iyileştirme 1) — DİFFUSE IŞIK: yüzey normali ışık yönüyle
    // çarpılır; düz yüzey tam aydınlık, ışığa yönelen kavisler gölgelenir.
    // Arka plan duvarı (w < 0.5) ve içeri itilen parçacıklar da ışık alır —
    // profil kesiti okunur. 0.5 altı yumuşak geçiş (ışık sıfırlanmaz, yüzey
    // kararmaz): zift siyah delikler oluşmaz.
    if (uLightStrength > 0.001) {
      vec3 n = normalize(vNormal);
      float ndl = dot(n, lightDirection());
      float diffuse = 0.5 + 0.5 * ndl; // rampa: (−1..1) → 0..1
      col *= mix(1.0, diffuse, uLightStrength);
    }

    // GÜN 6 (3D iyileştirme 2) — FRESNEL: siluet kenarlarında (n·view → 0)
    // parlak halka. Kavisli yüzeylerin kenarı (yüz/torso profili) aydınlanır,
    // düz bölgeler (alın, duvar) etkilenmez. Güç: slider 0..1 → pow 1..6.
    if (uFresnelStrength > 0.001) {
      vec3 n = normalize(vNormal);
      vec3 v = normalize(vViewDir);
      float nv = clamp(abs(dot(n, v)), 0.0, 1.0);
      float fres = pow(1.0 - nv, 1.0 + uFresnelStrength * 5.0);
      if (vOpacity < 0.5) fres *= 0.35; // duvar kenar parlaması sönük
      // Preserve the photograph's colour at grazing angles (separation on or off).
      bool photoTint = uHasImage > 0.5 && uVideoFootprint < 0.5 && uUseTextureColor > 0.5;
      col += (photoTint ? col : vec3(1.0)) * (fres * uFresnelStrength * 2.0);
    }

    col *= uBrightness;

    // Gün A (fog): kamera uzaklığıyla üstel sis — uFogDensity = 0 iken
    // çarpan tam 1 (görünüm hiç değişmez). Uzak parçacıklar arka renge
    // yığılır, derinlik katmanları ayrışır.
    float fogF = 1.0 - exp(-uFogDensity * uFogDensity * vViewDepth * vViewDepth);
    col = mix(col, uFogColor, fogF);

    // Both sources retain the reference soft additive sprite falloff.
    gl_FragColor = vec4(col, alpha);
  }
`;

export function createPointCloudMaterial(): PointCloudMaterial {
  // Her material kendi uniform objesini alır; iki instance state paylaşmaz.
  const uniforms: PointCloudMaterialUniforms = {
    uPortraitDelta: { value: null },
    uPortraitWeight: { value: 0 },
    uPositions: { value: null },
    uPointSize: { value: 6 },
    uVideoFootprint: { value: 0 },
    uPhotoRayDistance: { value: 0 },
    uVideoRayDistance: { value: 0 },
    uPhotoWideFill: { value: 1 },
    uTextureQuality: { value: 0 },
    uViewportHeightPx: { value: 0 },
    uVideoWorldStep: { value: POINTS_WORLD_HEIGHT / POSITION_TEXTURE_SIZE },
    uLiveMask: { value: null },
    uLiveMaskOn: { value: 0 },
    uLiveMaskOffset: { value: new THREE.Vector2() },
    // 1 outside Engine (embed, tests): the startup size, unchanged.
    uDprScale: { value: 1 },
    uPhotoEnergy: { value: 1 },
    uDiskLook: { value: 0 },
    uDiskDepth: { value: 0.5 },
    uSizeJitter: { value: 0.3 },
    // 0 = kapalı: mevcut görünüm ve kayıtlı preset'ler aynen korunur.
    uExtrusionDepth: { value: 0 },
    uNearColor: { value: new THREE.Color(0.85, 0.95, 1.0) },
    uFarColor: { value: new THREE.Color(0.06, 0.1, 0.28) },
    // Tur 11: fotoğraf bağlanana kadar kapalı — Engine.setPhoto açar.
    uImageTexture: { value: null },
    uDecodeVideo: { value: 0 },
    uHasImage: { value: 0 },
    // Tur 12: nesne ayırma kapalı (tüm sahne), renk modu açık (doku) —
    // değerleri Engine yönetir.
    uObjectSeparation: { value: 0 },
    uUseTextureColor: { value: 1 },
    uSoftness: { value: 0.5 },
    uBrightness: { value: 1 },
    // GÜN 6 (3D iyileştirme 1+2): ışık + fresnel — varsayılan AÇIK (demo için
    // anında görünür); kullanıcı slider 0'a çekerek kapatır. Işık: üst-sol ön,
    // hafif. Eski preset'ler (bu alanlar yoktu) applyParams ile atlanır — ışık
    // kapatılmaz, yeni görünüm alırlar.
    uLightStrength: { value: 0.45 },
    uLightDir: { value: new THREE.Vector3(0.45, 0.75, 0.6).normalize() },
    uLightMotion: { value: 0 },
    uTime: { value: 0 },
    uFresnelStrength: { value: 0.35 },
    uNormalScale: { value: 0.8 },
    uAoStrength: { value: 0.6 },
    // Gün A (fog): kapalı başlar — Engine.lookUniforms her karede işler.
    uFogDensity: { value: 0 },
    uFogColor: { value: new THREE.Color(0.02, 0.03, 0.07) },
  };

  const material = new THREE.ShaderMaterial({
    name: 'point-cloud',
    // ShaderMaterial index signature'lı bir uniform sözlüğü bekler; dışarıya
    // açtığımız katı arayüzü bozmamak için daraltma yalnızca burada.
    uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    transparent: true,
    // Soft additive sprites must not clip particles rendered behind them.
    depthWrite: false,
    // Reference appearance for video; photo appearance unchanged.
    blending: THREE.AdditiveBlending,
  });

  // ShaderMaterial uniform'ları gevşek tipler; burada kurduğumuz obje birebir bu.
  return material as PointCloudMaterial;
}
