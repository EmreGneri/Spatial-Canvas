import { maskeBboxPenceresi, type OrneklemePenceresi } from './reconstruction/videoReferenceSampling.ts';
﻿import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { inferLayers, applyShellLayerGap, layerShellIndices, type DepthLayers, type LayerId } from './reconstruction/layers.ts';
import { attachLayerVisibility } from '../shaders/layerVisibility.ts';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import {
  createHomeTexture,
  createImageColorTexture,
  createDepthTexture,
  fillImageColorTexture,
  fillPositionsFromDepth,
  POINTS_WORLD_HEIGHT,
  POINTS_DEPTH_RANGE,
  POSITION_TEXTURE_SIZE,
  VOLUME_CURVATURE,
} from './buffers';
import { createPointsCloud } from './points';
import { computePhotoEnergy } from '../shaders/pointCloudMaterial';
import { tapEkle } from './export.ts';
import { cameraMove, MOVE_SECONDS, type CameraMove } from './cameraMove.ts';
import { createVideoOcclusionMaterial, videoOcclusionMode, VIDEO_OCCLUSION_DEFAULTS, type VideoOcclusionMode, type VideoOcclusionTuning } from './videoOcclusion.ts';
import { createRevealSurface } from './revealSurface.ts';
import { computeVideoSurface, sameSurfaceInput, sceneRelief, type VideoSurfaceInput, type VideoSurfaceState } from './reconstruction/videoSurface.ts';
import { videoStats } from './vision/videoStats.ts';
import { takePicture } from './vision/videoPicture';
import type { HeldPicture } from './vision/cameraDelay';
import { computeVideoEnergy, linearP95 } from './vision/videoExposure';
import type { PreparedSurface } from './vision/videoSurfaceClient.ts';
import { createPhotoSurface } from './photoSurface.ts';
import { createCheekSurface } from './cheekSurface.ts';
import { splatlariIsinaOturt } from './splatGeometri.ts';
import { drawReduced } from './drawReduced.ts';
import { createHiddenSurface, createVideoFill, texturedHiddenSurface, type HiddenMeshInput } from './hiddenSurface.ts';
import { hiddenSurfaceInput } from './reconstruction/hiddenSurface.ts';
import { createDiskBackdrop, createDiskLook } from './diskLook.ts';
import type { YuzSonucu } from './vision/yuzTespit.ts';
import { bodyProportions, separatedSpan } from './reconstruction/bodyProportions.ts';
import { portraitCorrection } from './reconstruction/portraitAnatomy.ts';
import { SplatObject, fillGaussiansFromPointCloud, uploadGaussianData } from './splats';
import type { GaussianBufferData } from '../shaders/splatFixture';
import { splatOpacityGate, type SplatSortMode } from '../shaders/splatSort';
import { createTrajectoryOverlay, type TrajectoryOverlay } from '../shaders/trajectoryOverlay';
import type { PoseTrackRecord } from './vision/types';
import { createSimulation, type SimulationUniforms } from './simulation';
import { createGrainPass, type GrainPass, type GrainPassUniforms } from '../shaders/grainPass';
import {
  createFeedbackPass,
  type FeedbackPass,
  type FeedbackPassUniforms,
  FEEDBACK_PARAMS,
} from '../shaders/feedbackPass';
import {
  createChromaticPass,
  type ChromaticPass,
  type ChromaticPassUniforms,
  CHROMATIC_PARAMS,
} from '../shaders/chromaticPass';
import {
  createFxaaPass,
  type FxaaPass,
} from '../shaders/fxaaPass';
import {
  createBloomPass,
  type BloomPass,
  type BloomPassUniforms,
  BLOOM_PARAMS,
} from '../shaders/bloomPass';
import { createLookUniforms, type LookUniforms, LOOK_PARAMS } from '../shaders/look';
import { SIM_PARAMS } from './simulation';
import { GRAIN_PARAMS } from '../shaders/grainPass';
import { applyParams, collectParams, type ParamDef, type ParamValues } from './params';
import { activeNodes, createDefaultGraph, topologicalOrder, validateGraph, type Graph } from './graph';
import { buildSilhouette, MASK_DILATE_RADIUS, resampleBilinear } from './reconstruction/silhouette.ts';
import { settleContour } from './reconstruction/derinlikDetay.ts';
import { buildShellMesh, type ShellMeshData } from './reconstruction/mesh.ts';
import { applySeparationCrop, computeMaskCropRect, cropChannels, kabukMaskesi } from './reconstruction/crop.ts';
import { buildMetricPhotoShell, PHOTO_SHELL_GRID, createFullPhotoProjection, createMetricPhotoProjection, cropMetricPhotoGeometry, metrikYuzRolyefi, subjectDepth, updateMetricPhotoSplatGeometry, type MetricPhotoGeometry } from './reconstruction/metricPhotoGeometry.ts';
import { photoReferenceCamera } from './reconstruction/photoPerspective.ts';
import { subjectZSpan, videoZSpan } from './reconstruction/sampler.ts';
import { yuzAgirligi, yuzler, yuzRolyefiUygula, type YuzRolyefi } from './reconstruction/yuzRolyef.ts';
import { inpaintMaskedPhoto } from './reconstruction/photo-inpaint.ts';
import type { CameraPose, MediaType } from './preset';

const MAX_DPR = 2;
/** false: bulutun arkasındaki düz "kâğıt" foto düzlemi hiç çizilmez (kamera dönünce görünüyordu). */
const BACKDROP_GORUNUR = false;
/** true: ayırma kapalıyken arka plan maskeyle kesilip bulanık doldurulur (eski davranış). */
const BACKDROP_INPAINT = false;
const DEFAULT_CAMERA_DISTANCE = 3.5;
/** Picture height against the clip's frame. */
const CLIP_FILL = 1.04;
/** Share of the picture at each side that a clip's sliding frame leaves out: a camera move pulls it into view. */
const CLIP_EDGE = 0.04;
/** Longest side of the photo pixels kept for the colour grid: a separated subject still gets several per point. */
const PHOTO_DATA_EDGE = 3072;
/** Longest side of the photo texture on the shell; the picture is about that wide on a full screen. */
const PHOTO_DETAIL_EDGE = 2048;

/**
 * Pass sÃ¶zleÅŸmesi (ARCHITECTURE.md): Engine pass iÃ§lerine dokunmaz; her pass
 * opsiyonel `update(time)` kancasÄ± sunar, Engine her karede Ã§aÄŸÄ±rÄ±r.
 */
export interface TickablePass {
  update?: (time: number) => void;
}

/**
 * Veri katmanÄ±nÄ±n Ã§ekirdeÄŸi (Emre). GÃ¼n 3: positionTexture artÄ±k DataTexture
 * deÄŸil â€” GPGPU simÃ¼lasyonunun ping-pong render target texture'Ä±. SimÃ¼lasyon
 * her karede konumlarÄ± shader'da hesaplar; render katmanÄ± aynÄ± ÅŸekilde
 * Ã¶rnekler (texture2D(uPositions, aUv)).
 */
/** Video kenar temizliği varsayılan gücü (0 kapalı … 4). 0: referans yoldaki video görünümü (2026-10-25); kaydırıcı açar. */
export const VIDEO_EDGE_CLEANUP_DEFAULT = 0;

/** Release within 8 degrees of a quarter turn lands exactly on it (portrait <-> landscape). */
export function snapRoll(roll: number): number {
  const quarter = Math.round(roll / (Math.PI / 2)) * (Math.PI / 2);
  return Math.abs(roll - quarter) < (8 * Math.PI) / 180 ? quarter % (2 * Math.PI) : roll;
}

export class Engine {
  // Güç 2: ucuzlatılmış CPU çekirdeği setDepth başına ~4-5 ms ekliyor (eskiden 11-13 ms);
  // görünür Chrome'da (RTX 5070) canlı 4K ~56-58 FPS ve hazır 1080p ~159 FPS değişmedi (2026-10-25).
  private videoEdgeCleanupStrength = VIDEO_EDGE_CLEANUP_DEFAULT;

  /** Disparity expansion and discontinuity rejection, only for full-frame video. */
  setVideoEdgeCleanup(strength: number) {
    this.videoEdgeCleanupStrength = Number.isFinite(strength)
      ? Math.max(0, Math.min(4, Math.round(strength))) : 0;
  }

  readonly renderer: THREE.WebGLRenderer;
  readonly homeTexture: THREE.DataTexture;
  readonly points: THREE.Points;
  readonly simType: THREE.TextureDataType;
  /** Log iÃ§in: 'RGBA32F' | 'RGBA16F' */
  readonly simTextureLabel: string;

  /**
   * GÃ–RSEL RENK TEXTURE'U (Tur 11): fotoÄŸraf RGB'si, konumlarla aynÄ± grid
   * eÅŸlemesiyle (sampler.ts sampleImageGrid) buraya yazÄ±lÄ±r; render
   * shader'larÄ± uImageTexture adÄ±yla aUv'de okur â€” her parÃ§acÄ±k kendi
   * fotoÄŸraf pikselinin rengini taÅŸÄ±r. FotoÄŸraf yÃ¼klenene kadar null'dur;
   * material'lar uHasImage = 0 ile derinlik rampasÄ±na dÃ¼ÅŸer (kamera/video).
   */
  private imageColorTexture: THREE.DataTexture | null = null;
  /** setPhoto ile alÄ±nan fotoÄŸraf pikselleri (0..1, interleaved rgb) â€” CPU
   *  Ã¶rneklemesi iÃ§in saklanÄ±r; GPU tarafÄ± imageColorTexture'tÄ±r. */
  private photoData: Float32Array | null = null;
  private photoDetail?: THREE.CanvasTexture;
  /** Germesiz fotoğraf derinliği (DepthResult.sahneDerinligi): nesne ayırma KAPALIYKEN çizilir. */
  private sahneDerinligi: Float32Array | null = null;
  /** Video derinlik oranı (sampler VIDEO_DEPTH_RATIO / VIDEO_BODY_DEPTH_RATIO); undefined = referans. */
  private videoDerinlikOrani: number | undefined = undefined;
  private metricPhotoGeometry: MetricPhotoGeometry | null = null;
  private photoCapture: { projection: ReturnType<typeof createMetricPhotoProjection>; geometry: MetricPhotoGeometry } | null = null;
  private photoWidth = 0;
  private photoHeight = 0;
  private photoLinearP95 = 0;
  /** Bright end of the live picture, smoothed; 0 = not measured yet. */
  private videoLinearP95 = 0;
  private photoGridAspect = 1;
  /** Full screen: camera distance against the starting one when it was entered; 0 = off. */
  private pictureFill = 0;
  /** Share of the view height that the picture takes without zoom. */
  private pictureHigh = 1;
  /** Sprite size against the screen while drawing at another size: sprites are physical pixels. */
  private renderScale = 1;
  /** Offline clip (`startClip`): the live loop rests and the buffer keeps the clip's size. */
  private clip: { stale: boolean; centre: number } | null = null;
  private photoBackdrop: THREE.Mesh | null = null;
  private photoBackdropTexture: THREE.CanvasTexture | null = null;
  private photoBackdropCanvas: HTMLCanvasElement | null = null;

  /**
   * VÄ°DEO RENK DOKUSU (Tur 12): aktif video kaynaÄŸÄ± canlÄ± VideoTexture olarak
   * uImageTexture'a baÄŸlanÄ±r (GPU tarafÄ±, kare kare upload). Konum grid'i
   * luminanceHeightMap ile aynÄ± oranda Ã¶rneklediÄŸi iÃ§in aUv ile birebir
   * hizalÄ±dÄ±r. Video yokken null â€” fotoÄŸraf grid'i (imageColorTexture) geÃ§er.
   */
  private videoElement: HTMLVideoElement | null = null;
  private realtimeVideoColor = true;
  private stopVideoColorListeners: (() => void) | null = null;
  private videoTexture: THREE.VideoTexture | null = null;
  private videoSamplingWindow: OrneklemePenceresi | null = null;
  private videoWorldHeight = POINTS_WORLD_HEIGHT;
  private videoAspect = 1;


  /**
   * Nesne ayÄ±rma (Tur 12 â€” ÅŸikayet 4): AÃ‡IK iken shader'lar arka plan
   * parÃ§acÄ±klarÄ±nÄ± (w < 0.5) tamamen atar â€” ekranda beyaz kaÄŸÄ±t/perde kalmaz,
   * yalnÄ±zca bÃ¼st gÃ¶rÃ¼nÃ¼r. KAPALI iken tÃ¼m sahne Ã§izilir; arka plan
   * pikselleri parlayÄ±p Ã¶zneyi yutmasÄ±n diye karartÄ±lÄ±r (Ã—0.4).
   */
  private yuzRolyefi: YuzRolyefi | null = null;
  private objectSeparation = false;
  /**
   * XR (AR/VR) oturumu SUNUYOR mu. Açıkken post-FX zinciri BYPASS edilir —
   * sebebi `xrOturumuAc`'ta yazılı.
   */
  private xrSunuyor = false;
  /**
   * Renk modu (Tur 12 â€” ÅŸikayet 3): AÃ‡IK (varsayÄ±lan) â†’ parÃ§acÄ±k rengi
   * doÄŸrudan gÃ¶rselin RGB dokusundan; KAPALI â†’ dokular yok sayÄ±lÄ±r, renk
   * saÄŸ paneldeki Near/Far derinlik gradyanÄ±ndan tÃ¼retilir.
   */
  private useTextureColor = true;

  /** EXT_color_buffer_float tespiti â€” sim RT tÃ¼rÃ¼ buna gÃ¶re seÃ§ilir. */
  static readonly EXT_COLOR_BUFFER_FLOAT = 'EXT_color_buffer_float';

  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private pointsMaterial: THREE.Material;
  private currentDepthTexture: THREE.DataTexture | null = null;
  private composer: EffectComposer;
  /** ?videoOrtme experiment (videoOcclusion.ts); 0 adds nothing to the scene. */
  private videoOcclusion: VideoOcclusionMode = typeof location === 'undefined' ? 0 : videoOcclusionMode(location.search);
  private videoOcclusionTuning: VideoOcclusionTuning = { ...VIDEO_OCCLUSION_DEFAULTS };
  private occlusion: { points: THREE.Points; source: THREE.Material; key: string } | null = null;
  private occlusionIgnoredLogged = '';
  private revealSurface?: ReturnType<typeof createRevealSurface>;
  private photoSurface?: ReturnType<typeof createPhotoSurface>;
  private cheekSurface?: ReturnType<typeof createCheekSurface>;
  /** Whole-scene photo in Points, Solid, Crystal or Splat: what its subject hides, built once per photo on first use. */
  private hiddenSurface?: ReturnType<typeof createHiddenSurface>;
  private hiddenInput?: HiddenMeshInput;
  private stopHiddenJob?: () => void;
  /** Splat video without separation, and the depth frame its openings were filled for. */
  private videoFill?: ReturnType<typeof createVideoFill>;
  private videoFillInput?: object;
  private diskLook?: ReturnType<typeof createDiskLook>;
  /** Behind a separated photo's discs. undefined: not built yet, null: no usable subject. */
  private diskBackdrop?: ReturnType<typeof createDiskBackdrop>;
  private portraitDelta?: THREE.DataTexture;
  private feedbackPass: FeedbackPass;
  private chromaticPass: ChromaticPass;
  private grainPass: GrainPass;
  /** GÃ¼n A: FXAA (parametresiz, her zaman aÃ§Ä±k) â€” anti-alias yokken pÄ±rÄ±ltÄ±yÄ± keser. */
  private fxaaPass: FxaaPass;
  /** GÃ¼n A: bloom sarmalayÄ±cÄ± â€” sÃ¶zlÃ¼ÄŸÃ¼ (BLOOM_PARAMS) iÃ§ parametrelere taÅŸÄ±r. */
  private bloomPass: BloomPass;
  /** GÃ¼n A: ACES tonemapping + exposure (zincirin son Ã§Ä±ktÄ±sÄ±). */
  private outputPass: OutputPass;
  /** GÃ¼n A: global look kÃ¶prÃ¼sÃ¼ (exposure + fog) â€” output dÃ¼ÄŸÃ¼mÃ¼nÃ¼n kollarÄ±. */
  private look: LookUniforms = createLookUniforms();
  private resizeObserver: ResizeObserver;
  private simulation: ReturnType<typeof createSimulation>;
  private raycaster = new THREE.Raycaster();
  private mousePlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  private mouseWorld = new THREE.Vector3();
  private ndc = new THREE.Vector2();

/** Ä°lk depth simÃ¼lasyonu tohumlar; sonrakiler yalnÄ±zca home'u tazeler. */
  private seeded = false;
  /**
   * Son setDepth'te kullanÄ±lan iÅŸlenmiÅŸ fg maskesi (Engine iÃ§i). Renk grid'i
   * de aynÄ± remap'i kurmalÄ± — setPhoto sonradan gelirse maskesiz remap
   * kurar ve renkler parÃ§acÄ±klardan kayar (GÃ¼n B).
   */
  private lastFgMask: Float32Array | null = null;
  private lastColorMask: Float32Array | null = null;
  /** Fotoğraf kırpmasının gerçek alan oranı (tam / kırpık); ayırma düğmesinden tahmin edilmez. */
  private neonCropDensity = 1;
  private lastFrameTime = 0;
  private suspended = false;
  private frameCount = 0;
  private lastFpsSample = 0;
  /** Her saniye gÃ¼ncellenir â€” FPS geÃ§idi (384 â†’ 256 kararÄ±) buna bakar. */
  fps = 0;

  /** Kaynak tÃ¼rÃ¼ (preset'e yalnÄ±zca bu yazÄ±lÄ±r; medyanÄ±n kendisi asla). */
  mediaType: MediaType = 'synthetic';

  /**
   * GÃœN 6 (video 3D â€” madde 4): video/kamera kaynaÄŸÄ± aktifken home depth'i
   * her karede deÄŸiÅŸir. Toptan yazÄ±lÄ±rsa yay parÃ§acÄ±ÄŸÄ± sÃ¼rekli dÃ¼rter
   * (atiyoloji kaybÄ± + titreme). Bu bayrak aÃ§Ä±kken fillPositionsFromDepth
   * blend ile yazÄ±lÄ±r (0.8) ve yay/Ã¶lÃ¼ bÃ¶lge videoya gÃ¶re gevÅŸetilir.
   * YalnÄ±zca startLuminanceLoop (canlÄ±) sÄ±rasÄ±nda true â€” fotoÄŸraf yolu deÄŸil.
   */
  dynamicHome = false;
  private layerGap = 0;
  private layerVisible = new THREE.Vector3(1, 1, 1);
  private layers: DepthLayers | null = null;
  private layerTexture: THREE.DataTexture | null = null;
  private layerTextureDirty = false;
  private layerInput: { depth: Float32Array; width: number; height: number; mask?: Float32Array } | null = null;

  /** 0 varsayılan görüntüyü aynen korur; birim motorun dünya z birimidir. */
  setLayerGap(gap: number) {
    if (!Number.isFinite(gap) || gap < 0 || gap > 2) throw new RangeError('Layer gap must be between 0 and 2');
    if (this.gaussianSource === 'authored') throw new Error('Layers require a photo or live video depth grid');
    if (gap === this.layerGap) return;
    this.layerGap = gap;
    const d = this.currentDepthTexture;
    if (d) {
      this.setDepth(d.image.data as Float32Array, d.image.width, d.image.height,
        this.lastFgMask ?? undefined, d.image.width, d.image.height,
        undefined, undefined, this.lastColorMask ?? undefined);
      if (!this.videoTexture) this.yenidenTohumla();
    }
  }

  /** Geometriyi yeniden örneklemeden katmanı shader'da gizler. */
  setLayerVisible(layer: LayerId, visible: boolean) {
    if (![0,1,2].includes(layer) || typeof visible !== 'boolean') throw new RangeError('Invalid layer visibility');
    this.layerVisible.setComponent(layer, visible ? 1 : 0);
    if (this.videoTexture && this.currentDepthTexture) {
      const image = this.currentDepthTexture.image;
      this.setDepth(image.data as Float32Array, image.width, image.height,
        this.lastFgMask ?? undefined, image.width, image.height);
    }
    if (!this.layers && this.layerInput) this.updateLayers();
    if (!this.layerTexture || this.layerTextureDirty) this.updateLayerTexture();
    this.pushSharedUniformsAll();
  }

  getLayers() {
    if (this.gaussianSource === 'authored') return null;
    const l = this.layers;
    return l ? { ratios: [...l.ratios], thresholds: [...l.thresholds], masked: l.masked,
      width: l.width, height: l.height, gap: this.layerGap, visible: this.layerVisible.toArray() } : null;
  }

  private updateLayers() {
    const input = this.layerInput;
    if (!input) return;
    this.layers = inferLayers(input.depth, input.width, input.height, input.mask,
      this.videoTexture ? this.layers ?? undefined : undefined);
    this.layerTextureDirty = true;
    this.updateLayerTexture();
  }

  private updateLayerTexture() {
    const l = this.layers;
    if (!l || (this.layerVisible.x===1 && this.layerVisible.y===1 && this.layerVisible.z===1)) return;
    let tex = this.layerTexture;
    if (!tex || tex.image.width !== l.width || tex.image.height !== l.height) {
      tex?.dispose();
      tex = new THREE.DataTexture(new Float32Array(l.width*l.height*4),l.width,l.height,THREE.RGBAFormat,THREE.FloatType);
      tex.flipY = true; tex.minFilter = THREE.NearestFilter; tex.magFilter = THREE.NearestFilter;
      tex.generateMipmaps = false;
      this.layerTexture = tex;
    }
    const data = tex.image.data as Float32Array;
    for (let i=0;i<l.labels.length;i++) {
      data[i*4]=l.weights[i*3]; data[i*4+1]=l.weights[i*3+1]; data[i*4+2]=l.weights[i*3+2]; data[i*4+3]=1;
    }
    tex.needsUpdate = true;
    this.layerTextureDirty = false;
  }

  /** Graf = sahnenin tek doÄŸruluk kaynaÄŸÄ± (GÃ¼n 4). */
  private graph: Graph = createDefaultGraph();
  /** Aktif render modlarÄ±: ad â†’ { material, parametre tanÄ±mlarÄ± }. */
  private renderModes = new Map<string, { material: THREE.Material; params: ParamDef[] }>();
  private renderModeName = 'points';
  /** Newest Worker person mask for the points shader (setVideoLiveMask). */
  private videoLiveMask: THREE.DataTexture | null = null;
  private videoLiveMaskOn = false;
  private liveOffset = new THREE.Vector2();
  private videoSplatHome?: Float32Array;
  private videoShellMask?: THREE.DataTexture;
  private liveMaskSource?: Float32Array;
  private maskTrackingLost = false;
  private trackVideoFrame?: () => void;
  /**
   * GÃœN 7+8: 'feedback' graf dÃ¼ÄŸÃ¼mÃ¼ post-pass zincirinin tamamÄ±nÄ± yÃ¶netir â€”
   * feedback birikimi â†’ chromatic â†’ bloom â†’ grain/vignette, FXAA ile birlikte
   * (ARCHITECTURE.md Â· Pass Zinciri). Zincirdeki sabit sÄ±ra:
   *   RenderPass â†’ FXAA â†’ feedback â†’ chromatic â†’ bloom â†’ grain â†’ Output
   * Grain kapatÄ±lÄ±rken zincirdeki yeri not edilir â€” geri aÃ§Ä±lÄ±nca aynÄ± yere
   * dÃ¶ner; feedback/chromatic/bloom/fxaa her zaman composer'da durur,
   * enabled ile aÃ§Ä±lÄ±r/kapanÄ±r.
   */
  private postPassEnabled = true;
  /** Grain pass kapatÄ±lÄ±rken zincirdeki yeri â€” geri aÃ§Ä±lÄ±nca aynÄ± yere dÃ¶ner. */
  private grainPassIndex = 5;
/** Aktif material'Ä± Engine mi Ã¼retti? YalnÄ±zca Ã¶yleyse dispose eder. */
  private ownsPointsMaterial = true;
  /**
   * GÃœN B ('solid' modu): kapalÄ± kabuk mesh — buildShellMesh Ã§Ä±ktÄ±sÄ±nÄ±
   * BufferGeometry'ye taÅŸÄ±r; nokta bulutu solid modda gizlenir (fotoÄŸraf-only).
   */
  private solidMesh: THREE.Mesh | null = null;
  /** Solid modda Ã§izilebilir geometri var mÄ± (setShellGeometry verisi)? */
  private solidReady = false;
  /**
   * Solid seÃ§iliyken kabuk yoksa (fotoÄŸraf yÃ¼klenmemiÅŸ) nokta bulutunda
   * son SAÄLAM material kalÄ±r — solid shader uv/normal attribute'larÄ±
   * ister, points geometrisinde yoktur, takÄ±lÄ±rsa kÄ±rÄ±k render olur.
   * Kabuk kurulunca (setShellGeometry) solid material uygulanÄ±r.
   */
  private lastNonSolidMaterial: THREE.Material | null = null;

  /**
   * GÜN D/render şeridi — 5. render modu 'splat'. Nesne YALNIZCA mod
   * kaydedilince (registerRenderMode('splat', …)) kurulur: splat kaydedilmemiş
   * bir kurulumda (embed) üç 384² texture + 147k instance boşuna ayrılmasın.
   */
  private splatObject: SplatObject | null = null;
  /** A captured scene owns the splat textures until the media source changes. */
  private gaussianSource: 'point-cloud' | 'authored' = 'point-cloud';
  private gaussiansDirty = false;
  /** CPU sıralama yolu (radix = tam, bucket = yaklaşık). SPLAT_PARAMS dışı kol. */
  private splatSortModeName: SplatSortMode = 'radix';
  /** Sıralama kapısı: bu opaklığın altındaki splat hiç çizilmez. */
  private splatMinOpacity = 0.02;
  /** Viewport (px) — splat Jacobian'ının piksel ölçeği. resize yazar. */
  private viewportPx = new THREE.Vector2(1, 1);

  /** GÜN 5 — keyframe frustum'ları + yörünge çizgisi (poz varsa kurulur). */
  private trajectoryOverlay: TrajectoryOverlay | null = null;
  private poseTrack: PoseTrackRecord[] = [];
  private trajectoryVisible = true;
  /** D.4 timeline seçimi (null = tüm keyframe'ler). */
  private selectedKeyframe: number | null = null;

  /**
   * GÜN 3 — crystal'ın SPLAT varyantı. Kabuk mesh'i yalnız fotoğraf yolunda
   * kurulur; video → 3B sonucu splat bulutudur. Crystal modu seçiliyken
   * kabuk YOKSA bu material splat nesnesine takılır, böylece mod her iki
   * kaynakta da çizer. Knob'lar ORTAK (uniform nesneleri paylaşılıyor).
   */
  private crystalSplatMaterial: THREE.Material | null = null;

  /**
   * SIFIRLAMA — "başlangıç noktası" anlık görüntüleri.
   * Efektlerle oynadıktan sonra (ya da yeni bir görsele geçerken) kullanıcı
   * başlangıca dönemiyordu: graf sıfırlaması yalnız düğümleri geri alıyor,
   * material/pass uniform'larına dokunmuyordu. Burada kayıt/kurulum anındaki
   * GERÇEK değerler saklanır; ParamDef.default'tan türetmek renk kollarını
   * bozardı (kind: 'color' için default sayıdır).
   */
  private paramDefaults = new Map<string, ParamValues>();
  private passDefaults: {
    grain: ParamValues;
    feedback: ParamValues;
    chromatic: ParamValues;
    bloom: ParamValues;
    look: ParamValues;
    sim: ParamValues;
  } | null = null;
  /** Kamera başlangıç pozu (kurulumdaki konum + hedef). */
  private cameraHome = {
    pos: new THREE.Vector3(0, 0, DEFAULT_CAMERA_DISTANCE),
    target: new THREE.Vector3(0, 0, 0),
  };

  /**
   * "Canlı fotoğraf" paralaks sway (viral sprint, hızlı prototip — ParamDef
   * yok, preset'e kaydolmaz). Sway AÇILDIĞI ANDAKI kamera pozunun etrafında
   * salınır (cameraHome'a SIFIRLAMAZ — kullanıcının manuel çevirdiği kare
   * korunur). `swayBasePos/Target` yoksa sway kapalıdır (tek doğruluk kaynağı).
   */
  private swayEnabled = false;
  private swayStartPos: THREE.Vector3 | null = null;
  private swayStartTarget: THREE.Vector3 | null = null;
  private swayBasePos: THREE.Vector3 | null = null;
  private swayBaseTarget: THREE.Vector3 | null = null;
  private swayTime = 0;
  private swayAmplitudeDeg = 4;
  private swaySpeed = 1;
  /** Ready-made move on top of the same base pose as the sway; replaces it while set. */
  private move: CameraMove | null = null;
  /** OrbitControls sürüklerken sway duraklar — elle kontrolle çakışmasın. */
  private userInteracting = false;
  /** View roll (radians) about the view axis: Shift+drag turns the scene in the screen plane,
   *  e.g. a portrait video laid landscape. Applied after OrbitControls, which has no roll. */
  private viewRoll = 0;
  /** Cached video z span for the face relief unit (see setDepth). */
  private videoYuzSpan: VideoSurfaceState['faceSpan'] = null;

  /** Çizim sonrası kanca (tracker HUD). Bkz. `setFrameTap`. */
  private frameTap: ((view: HTMLCanvasElement) => void) | null = null;
  /** Ek kancalar (kayıt pompası); tracker'ın `frameTap`'ine dokunmaz. */
  private frameTaps = new Set<(view: HTMLCanvasElement) => void>();

  /** DÜZ VİDEO: kaynağı 3B'ye çevirmeden gösteren, kameraya bağlı düzlem.
   *  Bkz. `setFlatVideo`. Kapalıyken hiç kurulmaz. */
  private flatMesh: THREE.Mesh | null = null;
  private flatVideoOn = false;
  private cameraInScene = false;

  /**
   * GÃœN 6 (opt): otomatik DPR dÃ¼ÅŸÃ¼rme. FPS sÃ¼rdÃ¼rÃ¼lebilir eÅŸiÄŸin (30) altÄ±na
   * dÃ¼ÅŸerse drawing buffer 384â†’256'ya iner (karede 2.25x daha az piksel);
   * tekrar 45+ olursa geri yÃ¼kselir. Histerezis: sÄ±k sÄ±k salÄ±nÄ±m yapmaz.
   * KullanÄ±cÄ± yÃ¼ksek DPR istiyorsa capsMaxDpr=1 vererek kapatabilir.
   */
  adaptiveDpr = true;
  private currentDpr = 0;
  /** Pixel ratio at startup; physical-pixel sprite sizes are tuned against it. */
  private initialDpr = 1;
  private lowFpsCount = 0;
  private highFpsCount = 0;

  constructor(container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: false });
    this.currentDpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    this.initialDpr = this.currentDpr;
    this.renderer.setPixelRatio(this.currentDpr);
    container.appendChild(this.renderer.domElement);

    this.homeTexture = createHomeTexture();

    // Ã–n kontrol: float render target'sÄ±z GPGPU aÃ§Ä±lmaz. Yoksa 16 bit'e dÃ¼ÅŸ.
    // WebGL2'de EXT_color_buffer_float ikisini birden aÃ§ar; o yoksa half-float
    // iÃ§in ayrÄ± bir eklenti gerekir â€” ikisi de yoksa sessizce bozulmaz, baÄŸÄ±rÄ±r.
    const gl = this.renderer.getContext();
    const floatRenderable = gl.getExtension(Engine.EXT_COLOR_BUFFER_FLOAT) !== null;
    const halfRenderable =
      floatRenderable || gl.getExtension('EXT_color_buffer_half_float') !== null;
    if (!halfRenderable) {
      console.error('[engine] float render target desteÄŸi yok â€” GPGPU simÃ¼lasyonu Ã§alÄ±ÅŸmaz.');
    }
    this.simType = floatRenderable ? THREE.FloatType : THREE.HalfFloatType;
    this.simTextureLabel = floatRenderable ? 'RGBA32F' : 'RGBA16F';

    this.simulation = createSimulation(this.renderer, this.simType);

    this.camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    this.camera.position.set(0, 0, DEFAULT_CAMERA_DISTANCE);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 1;
    this.controls.maxDistance = 15;
    // Sway: sürüklerken duraklat, bırakınca YENİ pozdan devam et (eski poza
    // sıçramasın) — kullanıcının kadrajı sway'e teslim edilmez.
    this.controls.addEventListener('start', () => {
      this.userInteracting = true;
    });
    this.controls.addEventListener('end', () => {
      this.userInteracting = false;
      this.rebaseSway();
    });

    this.points = createPointsCloud(this.simulation.positionTexture);
    this.pointsMaterial = this.points.material as THREE.Material;
    this.scene.add(this.points);

    this.composer = new EffectComposer(this.renderer);
    // GÃ¼n A (gÃ¶rÃ¼ntÃ¼ kalitesi): ACES sinematik ton eÄŸrisi + exposure. OutputPass
    // zincirin sonunda tonemapping + sRGB dÃ¶nÃ¼ÅŸÃ¼mÃ¼nÃ¼ uygular; exposure
    // lookUniforms'tan gelir (output dÃ¼ÄŸÃ¼mÃ¼ parametresi, renderer.toneMappingExposure).
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = this.look.uExposure.value;
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    // GÃœN 7: Zeynep'in post-pass'leri zincire baÄŸlandÄ± â€” daha Ã¶nce dosyalar
    // hazÄ±rdÄ± ama composer'a hiÃ§ takÄ±lmamÄ±ÅŸtÄ± (gÃ¶rÃ¼nmez Ã¶zellikler). SÄ±ra
    // ARCHITECTURE.md Â· Pass Zinciri ile birebir: FXAA kaynak kareyi
    // yumuÅŸatÄ±r, feedback birikimi Ã¼zerine chromatic, bloom, en son grain.
    // ÃœÃ§Ã¼ de 'feedback' graf dÃ¼ÄŸÃ¼mÃ¼ tarafÄ±ndan aÃ§Ä±lÄ±r/kapanÄ±r (setGraph).
    this.fxaaPass = createFxaaPass();
    this.composer.addPass(this.fxaaPass);
    this.feedbackPass = createFeedbackPass();
    this.chromaticPass = createChromaticPass();
    this.composer.addPass(this.feedbackPass);
    this.composer.addPass(this.chromaticPass);
    this.bloomPass = createBloomPass();
    this.composer.addPass(this.bloomPass);
    this.grainPass = createGrainPass();
    this.composer.addPass(this.grainPass);
    // GÃ¼n A: zincir bÃ¼yÃ¼dÃ¼kÃ§e sabit indeks bozulur â€” grain'in yeri kurulum
    // anÄ±nda okunur, kapatÄ±ldÄ±ÄŸÄ±nda not edilir, geri aÃ§Ä±lÄ±nca oraya dÃ¶ner.
    this.grainPassIndex = this.composer.passes.indexOf(this.grainPass);
    // Pass/look/sim BAŞLANGIÇ değerlerini sakla — sıfırlama bunlara döner.
    // Anlık görüntü pass'ler kurulduktan HEMEN SONRA alınır: preset yükleme
    // ya da graf uygulaması bu değerleri henüz değiştirmemiştir.
    this.passDefaults = {
      grain: collectParams(GRAIN_PARAMS, this.grainUniforms),
      feedback: collectParams(FEEDBACK_PARAMS, this.feedbackUniforms),
      chromatic: collectParams(CHROMATIC_PARAMS, this.chromaticUniforms),
      bloom: collectParams(BLOOM_PARAMS, this.bloomUniforms),
      look: collectParams(LOOK_PARAMS, this.lookUniforms),
      sim: collectParams(SIM_PARAMS, this.simUniforms),
    };
    this.outputPass = new OutputPass();
    this.composer.addPass(this.outputPass);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();

    this.setupMouse();

    this.renderer.setAnimationLoop((time) => {
      if (this.suspended || this.clip) return;
      // SimÃ¼lasyon kare hÄ±zÄ±ndan baÄŸÄ±msÄ±z olsun: 60 fps'te 1. Sekme arka plana
      // dÃ¼ÅŸÃ¼p dÃ¶ndÃ¼ÄŸÃ¼nde dev bir dt gelir, kÄ±rpÄ±lmazsa bulut patlar.
      const dt = this.lastFrameTime ? (time - this.lastFrameTime) / 1000 : 1 / 60;
      this.lastFrameTime = time;
      this.drawFrame(time / 1000, dt);
      // ÇİZİM SONRASI KANCA — konumu KRİTİK. `preserveDrawingBuffer` kapalı
      // olduğu için çizim tamponu yalnızca render ile kompozit arasında
      // geçerlidir (export.ts'teki aynı kural). Kanca dışarıdan bir rAF
      // döngüsünde çağrılsaydı boş kare okurdu.
      this.frameTap?.(this.renderer.domElement);
      for (const t of this.frameTaps) t(this.renderer.domElement);
      this.releasePicture();
      this.countFps();
    });
  }

  /** One frame at a given clock: simulation, camera, draw. The live loop and `startClip` share it. */
  private drawFrame(seconds: number, dt: number) {
    this.simulation.uniforms.uDtScale.value = THREE.MathUtils.clamp(dt * 60, 0.5, 2);
    // First: the geometry of this very picture is set from here, before anything reads it.
    this.pinPicture();
    // Mesh and splat video do not consume the particle simulation.
    if (!this.videoTexture || this.points.visible) this.simulation.step();
    // VideoTexture already signals new frames via requestVideoFrameCallback
    // and implements its own fallback. Do not upload 24 Hz video at 144 Hz.
    if (this.videoTexture && this.videoElement) {
      // Düzlemin ölçüsü fov/en-boy/video oranına bağlı; üçü de çalışma
      // anında değişir (pencere boyutu, yeni kaynak, metadata geç gelir).
      // Her karede yeniden oturtmak birkaç çarpma — ayrı bir olay yolu
      // kurmaktan ucuz ve kaçak bırakmaz.
      if (this.flatVideoOn) this.ensureFlatMesh();
    }
    // Okunan konum texture'Ä± her karede deÄŸiÅŸir (ping-pong) â€” render
    // katmanÄ±nÄ±n material'Ä±na push edilir (uPositions sÃ¶zleÅŸmesi).
    const uPositions = (this.pointsMaterial as THREE.ShaderMaterial).uniforms?.['uPositions'];
    if (uPositions) uPositions.value = this.simulation.positionTexture;
    this.pushLookUniforms();
    this.applySway(dt);
    // A clip owns the pose: damping left over from a drag must not move it.
    if (this.clip) this.camera.lookAt(this.controls.target); else this.controls.update();
    if (this.viewRoll) this.camera.rotateZ(this.viewRoll);
    // SPLAT: alpha blend sırası CPU'da kurulur. controls.update()'ten SONRA
    // (kamera matrisi güncel) ve composer.render()'dan ÖNCE olmalı — bir kare
    // gecikmiş sıra, dönüş sırasında görünür popping demektir.
    if (this.splatObject?.mesh.visible) {
      this.camera.updateMatrixWorld();
      this.splatObject.update(
        this.camera,
        this.splatSortModeName,
        splatOpacityGate(this.splatMinOpacity, this.objectSeparation && !this.videoTexture, this.gaussianSource),
        this.viewportPx,
        this.splatObject.mesh.material as THREE.Material,
      );
    }
    this.trackVideoFrame?.();
    this.syncVideoOcclusion();
    this.tickPasses(seconds);
    if (this.xrSunuyor) {
      // XR'DA POST-FX YOK — ve bu bir eksiklik değil, zincirin yapısı.
      // EffectComposer TEK kamerayla, tam ekran quad'lar üzerinden çalışır;
      // XR'da iki göz ve her karede güncellenen bir XR kamera dizisi var.
      // Quad zinciri sahneyi XR pozuyla çizmez, eski kareyi iki göze birden
      // yamar. Sahne doğrudan çizilir; kullanıcıya AR onboarding'inde
      // "efektler kapalı" YAZILIR (sessiz sapma yok).
      this.renderer.render(this.scene, this.camera);
    } else {
      this.composer.render();
    }
  }

  /** Experiment hook (bench/verify): ?videoOrtme mode and pre-pass tuning at runtime. */
  setVideoOcclusion(mode: VideoOcclusionMode, tuning: Partial<VideoOcclusionTuning> = {}) {
    this.videoOcclusion = mode;
    this.videoOcclusionTuning = { ...this.videoOcclusionTuning, ...tuning };
    this.syncVideoOcclusion();
  }

  /**
   * Pre-pass for live video in the point-cloud draw mode only. It is a child
   * of `points`, so it follows its transform and visibility. Other modes and
   * layer-visibility edits (whose shader patch the pre-pass lacks) skip it.
   */
  private syncVideoOcclusion() {
    // Keep the frontal render unchanged. At oblique angles, hide surfaces
    // behind nearer samples before accumulating the soft point colours.
    const eye = this.camera?.position;
    const scene = !this.objectSeparation && (this.videoTexture || this.photoData)
      && eye && eye.z > 0 && Math.hypot(eye.x, eye.y) > 0.06;
    const mode = (this.videoTexture && this.videoOcclusion) || (scene ? 1 : 0);
    const main = this.pointsMaterial as THREE.ShaderMaterial;
    const v = this.layerVisible;
    const layerEdit = v.x !== 1 || v.y !== 1 || v.z !== 1;
    const disk = this.syncDiskLook();
    const honoured = main.name === 'point-cloud' && !layerEdit && !disk;
    const u = main.uniforms;
    const fill = !!(scene && honoured && !this.videoOcclusion && !this.layerGap
      && u.uHasImage?.value && u.uUseTextureColor?.value
      && (u.uPhotoRayDistance?.value || u.uVideoRayDistance?.value));
    if (fill && !this.revealSurface) {
      this.revealSurface = createRevealSurface(u);
      this.points.add(this.revealSurface);
    }
    if (this.revealSurface) {
      this.revealSurface.visible = fill;
      if (fill) this.revealSurface.material.uniforms = u;
    }
    const photo = fill && !this.videoTexture && u.uPhotoRayDistance?.value > 0;
    if (this.cheekSurface) {
      const name = this.renderModeName;
      const style = name === 'ascii' ? 1 : name === 'neon' ? 2 : name === 'splat' ? 3 : 0;
      const splat = style === 3 && this.splatObject?.mesh.visible && this.gaussianSource !== 'authored';
      const active = style === 3 ? splat : this.points.visible && (style !== 0 || (name === 'points' && photo));
      const point = (this.renderModes.get('points')?.material as THREE.ShaderMaterial)?.uniforms ?? u;
      const mesh = this.cheekSurface;
      mesh.visible = !!(active && scene && this.portraitDelta && !layerEdit && !this.layerGap
        && !this.videoTexture && point.uPhotoRayDistance?.value && point.uHasImage?.value);
      if (mesh.visible) {
        const uniforms = mesh.material.uniforms;
        uniforms.uStyle.value = style;
        uniforms.uPositions.value = splat ? this.homeTexture : this.simulation.positionTexture;
        // Splat positions carry the whole correction (refreshGaussians).
        uniforms.uPortraitWeight.value = style === 3 ? 1 : THREE.MathUtils.smoothstep(
          Math.hypot(eye.x,eye.y)/Math.max(eye.length(),.001),.02,.15);
        uniforms.uPortraitDelta.value = this.portraitDelta;
        uniforms.uPhotoRayDistance = point.uPhotoRayDistance;
        uniforms.uImageTexture = point.uImageTexture;
        uniforms.uBrightness = point.uBrightness;
        if (style === 1) {
          uniforms.uAtlas.value = u.uAtlas.value;
          uniforms.uCharSet.value = u.uCharSet.value;
          uniforms.uGlyphSize.value = u.uPointSize.value * u.uDprScale.value / Math.max(.1,eye.length());
          uniforms.uFirstVisibleGlyph.value = u.uFirstVisibleGlyph.value;
        } else uniforms.uAtlas.value = null;
      }
    }
    if (u?.uPortraitWeight) {
      const face = photo || ((disk || main.name !== 'point-cloud') && scene && !layerEdit && !this.layerGap
        && !this.videoTexture && u.uPhotoRayDistance?.value > 0);
      u.uPortraitDelta.value = face ? this.portraitDelta ?? null : null;
      u.uPortraitWeight.value = face && this.portraitDelta && eye
        ? THREE.MathUtils.smoothstep(Math.hypot(eye.x,eye.y)/Math.max(eye.length(),0.001),.02,.15) : 0;
    }
    if (photo && !this.photoSurface) {
      this.photoSurface = createPhotoSurface(u);
      this.points.add(this.photoSurface);
    }
    if (this.photoSurface) {
      this.photoSurface.visible = photo;
      if (photo) {
        this.photoSurface.material.uniforms = u;
        u.uPhotoDetail ??= { value: null };
        u.uPhotoDetail.value = this.photoDetail ?? u.uImageTexture.value;
      }
    }
    this.syncHiddenSurface(!!scene && !layerEdit);
    this.syncVideoFill(!!scene && !layerEdit);
    if (mode && this.videoTexture && !honoured && !disk && this.occlusionIgnoredLogged !== this.renderModeName) {
      this.occlusionIgnoredLogged = this.renderModeName;
      console.info(`videoOrtme=${mode}: ignored in draw mode '${this.renderModeName}'${layerEdit ? ' (layer edit)' : ''}; only the point-cloud mode honours it`);
    }
    if (!mode || !honoured) {
      if (this.occlusion) this.occlusion.points.visible = false;
      return;
    }
    const { bias, core } = scene && !this.videoOcclusion
      ? { bias: 0.085, core: 0.8 } : this.videoOcclusionTuning;
    const key = `${mode}:${bias}:${core}:${fill}`;
    if (!this.occlusion) {
      const points = new THREE.Points(this.points.geometry);
      points.frustumCulled = false;
      this.points.add(points);
      this.occlusion = { points, source: main, key: '' };
    }
    if (this.occlusion.source !== main || this.occlusion.key !== key) {
      (this.occlusion.points.material as THREE.Material).dispose();
      this.occlusion.points.material = createVideoOcclusionMaterial(main.uniforms, mode, { bias, core }, fill);
      this.occlusion.source = main;
      this.occlusion.key = key;
    }
    this.occlusion.points.visible = true;
  }

  private clearHiddenSurface() {
    this.stopHiddenJob?.();
    this.stopHiddenJob = undefined;
    this.hiddenSurface?.dispose();
    this.hiddenSurface = undefined;
    this.hiddenInput = undefined;
    this.videoFill?.dispose();
    this.videoFill = this.videoFillInput = undefined;
    this.diskBackdrop?.dispose();
    this.diskBackdrop = undefined;
  }

  /**
   * Point Cloud's disc look (diskLook.ts). Its objects are children of `points`; only the soft cloud
   * itself leaves the camera's layer. Hidden layers patch the soft cloud's shader, so they keep that cloud.
   */
  private syncDiskLook(): boolean {
    const main = this.pointsMaterial as THREE.ShaderMaterial, v = this.layerVisible;
    const on = main.name === 'point-cloud' && this.points.visible && main.uniforms.uDiskLook?.value > 0.5
      && v.x === 1 && v.y === 1 && v.z === 1;
    if (!on && !this.diskLook) return false;
    if (on && this.diskLook?.source !== main) {
      this.diskLook?.dispose();
      this.diskLook = createDiskLook(main);
      this.points.add(this.diskLook.underlay, this.diskLook.points);
    }
    const disk = this.diskLook!, u = main.uniforms;
    disk.points.visible = disk.underlay.visible = on;
    if (on) this.points.layers.disableAll(); else this.points.layers.set(0);
    if (on) {
      const w = this.videoSamplingWindow;
      const aspect = !this.videoTexture ? this.photoGridAspect
        : this.videoAspect * (w ? (w.x1 - w.x0) / (w.y1 - w.y0) : 1);
      disk.update(u.uPointSize.value, aspect, this.viewportPx.y,
        this.videoTexture ? u.uVideoWorldStep.value * POSITION_TEXTURE_SIZE : POINTS_WORLD_HEIGHT);
    }
    // Separated photo: the rest of the picture as a flat, soft plate. A calibrated lens has other rays: none there.
    const plate = on && this.objectSeparation && this.useTextureColor && this.photoRayDistance > 0;
    if (plate && this.diskBackdrop === undefined) {
      const image = this.currentDepthTexture?.image, mask = this.lastFgMask;
      this.diskBackdrop = image && mask && this.photoData ? createDiskBackdrop({
        depth: image.data as Float32Array, width: image.width, height: image.height, mask,
        rgb: this.photoData, rgbWidth: this.photoWidth, rgbHeight: this.photoHeight,
        rect: computeMaskCropRect(mask, image.width, image.height),
        worldHeight: POINTS_WORLD_HEIGHT, cameraDistance: DEFAULT_CAMERA_DISTANCE,
      }) : null;
      if (this.diskBackdrop) this.points.add(this.diskBackdrop.mesh);
    }
    if (this.diskBackdrop) {
      this.diskBackdrop.mesh.visible = plate;
      if (plate) this.diskBackdrop.mesh.material.color.setScalar(0.7 * u.uBrightness.value);
    }
    return on;
  }

  /** The front view never shows it. From the side it fills the hole behind the subject. */
  private syncHiddenSurface(oblique: boolean) {
    const mode = this.solidMesh?.visible ? 'shell'
      : this.splatObject?.mesh.visible ? (this.renderModeName === 'splat' && this.gaussianSource !== 'authored' ? 'splat' : null)
      : this.renderModeName === 'points' && this.points.visible ? 'points' : null;
    const usable = !!this.hiddenInput && !this.videoTexture && !!mode;
    if (usable && this.hiddenSurface === undefined) {
      const input = this.hiddenInput!, small = hiddenSurfaceInput(input);
      this.hiddenSurface = createHiddenSurface({ ...input, ...small });
      if (this.hiddenSurface) this.scene.add(this.hiddenSurface.mesh);
      // The smooth one is there at once. The one with the picture's own texture replaces it when it is ready.
      this.stopHiddenJob = texturedHiddenSurface(small, surface => {
        this.hiddenSurface?.dispose();
        this.hiddenSurface = createHiddenSurface(input, surface);
        if (this.hiddenSurface) this.scene.add(this.hiddenSurface.mesh);
      });
    }
    const hidden = this.hiddenSurface;
    const material = (mode === 'shell' ? this.solidMesh!.material : mode === 'splat' ? this.splatObject!.mesh.material
      : this.pointsMaterial) as THREE.ShaderMaterial;
    const eye = this.camera?.position;
    const active = !!(hidden && usable && oblique && eye && this.useTextureColor);
    if (hidden) {
      hidden.mesh.visible = active;
      if (active) hidden.use(mode === 'points' && this.diskLook?.points.visible ? 'disk' : mode!, material);
    }
    if (material.uniforms?.uReveal) {
      material.uniforms.uTorn.value = active ? hidden!.torn : null;
      material.uniforms.uReveal.value = active
        ? THREE.MathUtils.smoothstep(Math.hypot(eye!.x, eye!.y) / Math.max(eye!.length(), .001), .02, .15) : 0;
    }
  }

  /** Solid carries its own fill. Splats leave a depth step open: filled only while the view shows it. */
  private syncVideoFill(oblique: boolean) {
    const input = this.layerInput, splats = this.splatObject;
    const on = !!(oblique && this.videoTexture && this.renderModeName === 'splat' && this.gaussianSource !== 'authored'
      && splats?.mesh.visible && input && !this.layerGap);
    if (on && !this.videoFill) {
      this.videoFill = createVideoFill();
      this.scene.add(this.videoFill.mesh);
    }
    if (!this.videoFill) return;
    this.videoFill.mesh.visible = on;
    if (!on) return;
    const eye = this.camera!.position;
    this.videoFill.use(splats!.mesh.material as THREE.ShaderMaterial,
      THREE.MathUtils.smoothstep(Math.hypot(eye.x, eye.y) / Math.max(eye.length(), .001), .02, .15));
    if (this.videoFillInput === input) return;
    this.videoFillInput = input!;
    this.videoFill.show(buildMetricPhotoShell(createFullPhotoProjection(input!.depth, input!.width, input!.height,
      POINTS_WORLD_HEIGHT, POINTS_DEPTH_RANGE, this.videoAspect, DEFAULT_CAMERA_DISTANCE), 96,
      { cameraDistance: DEFAULT_CAMERA_DISTANCE, near: false, only: true }));
  }

  /** Leave GPU time to WebGPU training while its view covers this canvas. */
  setSuspended(suspended: boolean) {
    this.suspended = suspended;
    this.lastFrameTime = 0;
    if (suspended) this.fps = 0;
  }

  /**
   * Zincirin tamamını BİR kez, çağrıldığı anda çizer (simülasyonu ilerletmez).
   *
   * PNG export için: renderer `preserveDrawingBuffer` olmadan kurulu, yani
   * çizim tamponu tarayıcı kareyi kompozit ettikten sonra geçersizdir. Bir
   * tıklama işleyicisinden `toBlob` çağırmak son karenin ardından gelir ve
   * boş görüntü verir. Yakalamadan hemen önce, AYNI görevde bunu çağırmak
   * tamponu tazeler. Alternatif olan `preserveDrawingBuffer: true` her kare
   * için maliyet getirirdi; bu yalnızca export anında ödenir.
   */
  renderFrame() {
    const uPositions = (this.pointsMaterial as THREE.ShaderMaterial).uniforms?.['uPositions'];
    if (uPositions) uPositions.value = this.simulation.positionTexture;
    // Same output state as the loop (tone curve, exposure) even when the loop
    // is suspended or the flat toggle changed since the last frame.
    this.pushLookUniforms();
    this.trackVideoFrame?.();
    this.syncVideoOcclusion();
    this.composer.render();
  }

  /**
   * OFFSCREEN RENDER — Tur 3 fotometrik döngüsünün girişi (Emre'nin istediği
   * sözleşme). Verilen kamera pozundan `w×h` bir kare çizer ve pikselleri
   * döndürür; ekrandaki görüntüye DOKUNMAZ (poz, boyut ve pass durumu
   * çağrı sonunda birebir geri yüklenir).
   *
   * İKİ ŞART (Emre'nin koyduğu, ikisi de burada karşılanıyor):
   *
   *  1. AYNI RASTERİZASYON. Kendi mini renderer'ı kurulmaz: ekrandaki kareyi
   *     çizen `composer` zincirinin TA KENDİSİ kullanılır, yalnız son pass'in
   *     hedefi ekrandan dahili tampona çevrilir. Böylece bloom/grain/look
   *     dahil her şey ekranda ne ise offscreen'de de odur.
   *  2. YENİ KANAL AÇILMAZ. Gaussian verisi yalnız mevcut `GaussianBuffer`
   *     yolundan gelir; bu metot hiçbir texture kanalı eklemez, yalnız okur.
   *
   * `coverage` şimdilik HER ZAMAN null: kapsama (splat başına ekran alanı)
   * ayrı bir geçiş ister ve ölçülmedi — uydurulmuş bir dizi döndürmektense
   * "bu yolda hesaplanmadı" demek doğrusu. Sözleşme alanı hazır duruyor.
   */
  renderFromPose(
    pose: { position: [number, number, number]; target: [number, number, number]; fov?: number },
    w: number,
    h: number,
  ): { color: Uint8Array; coverage: Float32Array | null } {
    const eskiBoyut = new THREE.Vector2();
    this.renderer.getSize(eskiBoyut);
    const eskiDpr = this.renderer.getPixelRatio();
    const previousCurrentDpr = this.currentDpr;
    const eskiPos = this.camera.position.clone();
    const eskiHedef = this.controls.target.clone();
    const eskiFov = this.camera.fov;
    const eskiAspect = this.camera.aspect;

    try {
      // Pozu uygula. `controls.update()` ÇAĞRILMAZ: damping ile hedefe
      // yaklaşmak bu tek karelik çizimde istenmeyen kayma üretir.
      this.camera.position.set(...pose.position);
      this.controls.target.set(...pose.target);
      if (pose.fov !== undefined) this.camera.fov = pose.fov;
      this.camera.aspect = w / h;
      this.camera.lookAt(this.controls.target);
      this.camera.updateProjectionMatrix();
      this.camera.updateMatrixWorld();

      // DPR 1: istenen piksel ölçüsü tam olarak w×h olsun (ekranın DPR'si
      // çıktının boyutunu iki katına çıkarmasın).
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(w, h, false);
      // EffectComposer owns its DPR independently of the renderer. Updating
      // only the renderer leaves HiDPI targets and texel-sized effects larger.
      this.composer.setPixelRatio(1);
      this.composer.setSize(w, h);
      this.currentDpr = 1;
      this.renderer.getDrawingBufferSize(this.grainPass.uniforms.uResolution.value);
      this.renderer.getDrawingBufferSize(this.viewportPx);
      this.pushSharedUniformsAll();

      // Döngünün İLK adımı: okunan konum texture'ı her karede değişir
      // (ping-pong) ve material'a push edilmesi gerekir. Atlanınca kare boş
      // çıkıyordu (ölçüldü: en parlak piksel 0).
      const uPositions = (this.pointsMaterial as THREE.ShaderMaterial).uniforms?.['uPositions'];
      if (uPositions) uPositions.value = this.simulation.positionTexture;
      this.pushLookUniforms();
      if (this.splatObject?.mesh.visible) {
        // Döngüdeki çağrının AYNISI: alpha sırası kamera matrisine bağlı,
        // farklı parametreyle çizmek offscreen kareyi ekrandakinden ayırırdı.
        this.splatObject.update(
          this.camera,
          this.splatSortModeName,
          splatOpacityGate(this.splatMinOpacity, this.objectSeparation && !this.videoTexture, this.gaussianSource),
          new THREE.Vector2(w, h),
          this.splatObject.mesh.material as THREE.Material,
        );
      }
      this.composer.render();

      // PİKSELLERİ EKRAN TAMPONUNDAN AL. Composer'ın dahili
      // readBuffer/writeBuffer'ı ölçüldü ve İKİSİ DE BOŞTU (en parlak 0):
      // zincirin sonucu son pass'te ekrana gidiyor, ara tamponda kalmıyor.
      // `preserveDrawingBuffer` kapalı olduğu için tampon yalnız AYNI GÖREV
      // içinde geçerli — kopyalama bu yüzden hemen burada, export.ts'in PNG
      // yolundaki kuralın aynısı.
      const ara = document.createElement('canvas');
      ara.width = w;
      ara.height = h;
      const ctx = ara.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('renderFromPose: 2D bağlam açılamadı');
      ctx.drawImage(this.renderer.domElement, 0, 0, w, h);
      const color = new Uint8Array(ctx.getImageData(0, 0, w, h).data.buffer.slice(0));
      return { color, coverage: null };
    } finally {
      this.renderer.setPixelRatio(eskiDpr);
      this.renderer.setSize(eskiBoyut.x, eskiBoyut.y, false);
      this.composer.setPixelRatio(eskiDpr);
      this.composer.setSize(eskiBoyut.x, eskiBoyut.y);
      this.currentDpr = previousCurrentDpr;
      this.renderer.getDrawingBufferSize(this.grainPass.uniforms.uResolution.value);
      this.renderer.getDrawingBufferSize(this.viewportPx);
      this.pushSharedUniformsAll();
      this.camera.position.copy(eskiPos);
      this.controls.target.copy(eskiHedef);
      this.camera.fov = eskiFov;
      this.camera.aspect = eskiAspect;
      this.camera.updateProjectionMatrix();
      this.controls.update();
      this.renderer.setRenderTarget(null);
    }
  }

  /**
   * GÃ¼n A: global look kÃ¶prÃ¼sÃ¼nÃ¼ (exposure + fog) her karede iÅŸler â€” kÃ¶prÃ¼
   * tek doÄŸruluk kaynaÄŸÄ±dÄ±r; UI/preset yalnÄ±zca ona yazar. Fog Ã¼Ã§ render
   * material'Ä±nda (points/ascii/neon) aynÄ± uniform adlarÄ±nÄ± kullanÄ±r.
   */
  private pushLookUniforms() {
const exposure = this.look.uExposure.value;
    if (this.renderer.toneMappingExposure !== exposure) {
      this.renderer.toneMappingExposure = exposure;
    }
    // OutputPass applies renderer.toneMapping to the whole composed frame, so
    // the flat plane's toneMapped:false alone cannot keep ACES off the video
    // (white came out near 227/255). The curve is only for the 3D scene.
    const toneMapping = this.flatVideoActive ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
    if (this.renderer.toneMapping !== toneMapping) this.renderer.toneMapping = toneMapping;
    const fogDensity = this.look.uFogDensity.value;
    // Renk köprüde THREE.Color örneği olarak yaşar; material uniform'ları da
    // Color bekler. getHex() number döndürür ve uniform3fv onu çeviremez —
    // aynı örneği paylaşarak işlemek hem tip hem upload doğruluğu sağlar.
    const fogColor = this.look.uFogColor.value as THREE.Color;
    const targets: THREE.Material[] = [];
    for (const entry of this.renderModes.values()) targets.push(entry.material);
    targets.push(this.pointsMaterial);
    for (const material of targets) {
      const u = (material as THREE.ShaderMaterial).uniforms as Record<
        string,
        THREE.IUniform
      > | undefined;
      if (!u?.['uFogDensity']) continue;
      u['uFogDensity'].value = fogDensity;
      u['uFogColor'].value = fogColor;
    }
  }

  private tickPasses(time: number) {
    const passes = this.composer.passes as TickablePass[];
    for (const pass of passes) pass.update?.(time);
    // MATERIAL ZAMANI (Gün 1 — neon rAF kaldırıldı): `uTime` taşıyan her
    // kayıtlı material'a AYNI saati işle. Eskiden neon kendi rAF'ını
    // sürüyordu; iki ayrı zaman kaynağı sekme arka plandan dönünce ayrışıyor
    // ve mod kapalıyken bile tikliyordu. Tek kaynak: bu kanca.
    for (const entry of this.renderModes.values()) {
      const u = (entry.material as THREE.ShaderMaterial).uniforms as
        | Record<string, THREE.IUniform>
        | undefined;
      if (u?.['uTime']) u['uTime'].value = time;
    }
  }

  /**
   * Render modlarÄ± (Zeynep) kendi point cloud shader'Ä±nÄ± buraya takar.
   *
   * SAHÄ°PLÄ°K KURALI: Engine yalnÄ±zca KENDÄ° Ã¼rettiÄŸi yer tutucuyu dispose eder.
   * DÄ±ÅŸarÄ±dan gelen material'lar (App'te bir kez Ã¼retilip mod takasÄ±nda ileri
   * geri kullanÄ±lanlar) Ã§aÄŸÄ±ranÄ±n malÄ±dÄ±r. Aksi halde points â†’ ascii â†’ points
   * dizisinde her takas bir sonraki takasta gereken material'Ä± yok eder:
   * ASCII'nin dispose kancasÄ± karakter atlasÄ±nÄ± da bÄ±rakÄ±r, shader her
   * seferinde yeniden derlenir.
   */
setPointsMaterial(material: THREE.Material) {
    if (this.ownsPointsMaterial && this.pointsMaterial !== material) {
      this.pointsMaterial.dispose();
    }
    this.ownsPointsMaterial = false;
    // Registry'deki adÄ± yakala â€” ModeSelector doÄŸrudan takas edince de
    // renderMode gÃ¼ncel kalsÄ±n (toPreset bunu yazar).
    let name: string | null = null;
    for (const [n, entry] of this.renderModes) {
      if (entry.material === material) {
        name = n;
        break;
      }
    }
    if (!Engine.usesShellMesh(name) && name !== 'splat') this.lastNonSolidMaterial = material;
    if (name === 'splat') {
      // SPLAT nokta bulutunun material'ı DEĞİLDİR: kendi instanced quad
      // geometrisi var (aCorner/aSplatIndex), points geometrisinde yok.
      // Takas YAPILMAZ — yalnızca mod adı ve görünürlük güncellenir; bulut
      // arkada son sağlam material'ıyla durur (buffer boşsa ona düşülür).
      this.renderModeName = 'splat';
      if (this.gaussiansDirty) this.refreshGaussians();
      this.splatObject?.bindTextures(material);
      this.syncRenderVisibility();
      return;
    }
    // Crystal without a shell (always the case for video) draws the Gaussian
    // bridge, so refresh it before the shell fallback below returns early.
    if (name === 'crystal' && this.gaussiansDirty) this.refreshGaussians();
    if (Engine.usesShellMesh(name) && !this.solidReady) {
      // FotoÄŸraf yok â†’ kabuk yok. Solid material'Ä± nokta bulutuna takmak
      // uv/normal attribute eksikliÄŸinden kÄ±rÄ±k render eder; material takasÄ±
      // YAPILMAZ, son saÄŸlam material'da kalÄ±nÄ±r (kabuk kurulunca uygulanÄ±r).
      if (name) this.renderModeName = name;
      this.syncRenderVisibility();
      return;
    }
    this.pointsMaterial = material;
    this.points.material = material;
    // Tur 11: tek nokta bulutu, tek draw call â€” fg + bg aynÄ± uPositions
    // texture'Ä±nda (home) yaÅŸar; material takasÄ± yoktur.
    // Tur 12: yeni material'a tÃ¼m ortak render uniform'larÄ±nÄ± iÅŸle
    // (renk dokusu, nesne ayÄ±rma, renk modu).
    this.pushSharedUniforms(material);
    if (name) this.renderModeName = name;
    // GÃœN B: solid modu â†’ nokta bulutu gizlenir, kabuk mesh gÃ¶rÃ¼nÃ¼r.
    this.syncRenderVisibility();
  }

  /**
   * GÃœN B ('solid' modu): kabuk mesh geometrisini gÃ¼nceller — buildShellMesh
   * Ã§Ä±ktÄ±sÄ± (positions/uvs/indices). Veri yoksa (null) mesh boÅŸaltÄ±lÄ±r ve
   * nokta bulutu geri gelir. Normaller computeVertexNormals ile Ã¼retilir.
   */
  setShellGeometry(data: ShellMeshData | null) {
    if (!this.solidMesh) {
      this.solidMesh = new THREE.Mesh(
        new THREE.BufferGeometry(),
        this.pointsMaterial,
      );
      this.scene.add(this.solidMesh);
    }
    const old = this.solidMesh.geometry;
    const geometry = new THREE.BufferGeometry();
    if (data) {
      geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
      geometry.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
      // GÜN C: normaller ve kabuk kimliği (aShell) mesh üreticisinden gelir.
      // computeVertexNormals KULLANILMAZ: front/back/duvar köşeleri paylaşıldığı
      // için ortalama normal siluet sınırında ön yüzü duvarla karıştırıyordu.
      geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
      geometry.setAttribute('aShell', new THREE.BufferAttribute(data.shell, 1));
      geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
    }
    this.solidReady = Boolean(data && data.indices.length > 0);
    this.solidMesh.geometry = geometry;
    old.dispose();
    // GÃœN B: solid seÃ§iliyken kabuk HAZIR olunca material'Ä± uygula (bekleyen
    // fallback kapanÄ±r); kabuk bÄ±rakÄ±lÄ±nca (releasePhoto) son saÄŸlam
    // material'a geri dÃ¶n â€” solid shader nokta bulutunda kÄ±rÄ±k render eder.
    if (Engine.usesShellMesh(this.renderModeName)) {
      const solidMaterial = this.renderModes.get(this.renderModeName)?.material;
      const fallback = this.lastNonSolidMaterial ?? this.renderModes.get('points')?.material;
      if (this.solidReady && solidMaterial && this.pointsMaterial !== solidMaterial) {
        this.pointsMaterial = solidMaterial;
        this.points.material = solidMaterial;
        this.pushSharedUniforms(solidMaterial);
      } else if (!this.solidReady && fallback && this.pointsMaterial !== fallback) {
        this.pointsMaterial = fallback;
        this.points.material = fallback;
      }
    }
    this.syncRenderVisibility();
  }

  /**
   * KABUK MESH'İ KULLANAN MODLAR: 'solid' ve (Gün 2'den beri) 'crystal'.
   * İkisi de gerçek 2-manifold yüzeye + `normal`/`uv` attribute'larına ihtiyaç
   * duyar; nokta bulutu geometrisinde bunlar YOKTUR (aUv grid'i taşır).
   * Kabuk yoksa material takılmaz — graceful fallback deseni ikisinde de aynı.
   */
  private static usesShellMesh(name: string | null): boolean {
    return name === 'solid' || name === 'crystal';
  }

  /** GÃœN B: solid mod aktif + kabuk hazÄ±rsa bulut gizlenir, mesh gÃ¶rÃ¼nÃ¼r. */
  private syncRenderVisibility() {
    // CRYSTAL YÖNLENDİRMESİ (Gün 3): kabuk varsa mesh'te, yoksa splat'ta çizer.
    // Video yolunda kabuk hiç kurulmaz (fotoğraf-only) — crystal'ın "her iki
    // kaynakta çizer" ölçütü bu dala bağlı.
    const crystalOnSplat =
      this.renderModeName === 'crystal' &&
      (!this.solidReady || !!this.videoTexture) &&
      Boolean(this.crystalSplatMaterial) &&
      (this.splatObject?.ready ?? false);
    if (crystalOnSplat && this.crystalSplatMaterial) {
      this.splatObject!.setMaterial(this.crystalSplatMaterial);
    } else if (this.renderModeName === 'splat' && this.splatObject) {
      const splatMat = this.renderModes.get('splat')?.material;
      if (splatMat) this.splatObject.setMaterial(splatMat);
    }
    // DÜZ VİDEO her şeyin ÖNÜNDEDİR: açıkken 3B kollarının hepsi gizlenir
    // (bulut, splat, kabuk). Video yoksa açılmaz, eski davranış aynen sürer.
    const flatActive = this.flatVideoOn && Boolean(this.videoTexture);
    const flat = flatActive ? this.ensureFlatMesh() : this.flatMesh;
    if (flat) flat.visible = flatActive;
    if (this.photoBackdrop) {
      this.photoBackdrop.visible = BACKDROP_GORUNUR && !flatActive && !this.objectSeparation && Boolean(this.photoData);
    }
    const solidActive = Engine.usesShellMesh(this.renderModeName) && !crystalOnSplat;
    // 'splat' aktif + GaussianBuffer dolu → nokta bulutu gizlenir, splat
    // nesnesi görünür. Buffer boşsa (fotoğraf yüklenmemiş) nokta bulutunda
    // kalınır — solid modunun graceful fallback'iyle aynı desen.
    const splatActive = this.renderModeName === 'splat' && (this.splatObject?.ready ?? false);
    this.splatObject?.setVisible(!flatActive && (splatActive || crystalOnSplat));
    this.points.visible =
      !flatActive && !(solidActive && this.solidReady) && !splatActive && !crystalOnSplat;
    if (this.solidMesh) {
      this.solidMesh.visible = !flatActive && solidActive && this.solidReady;
      // Mesh ilk kurulumda o andaki material'a baÄŸlanÄ±r; fotoÄŸraf points
      // modunda yÃ¼klendiyse mesh yanlÄ±ÅŸ material'la kalÄ±r — solid aktifken
      // materiÄŸali her seferinde gÃ¼ncel material'a eÅŸitle.
      if (solidActive) this.solidMesh.material = this.pointsMaterial;
    }
  }

  /**
   * GÃœN 8: ModeSelector/ControlPanel takasÄ± artÄ±k graf'a yazÄ±lÄ±r â€” graf tek
   * doÄŸruluk kaynaÄŸÄ± kalÄ±r. Material takasÄ± yalnÄ±zca setPointsMaterial'Ä±n
   * iÅŸidir; bu Ã§aÄŸrÄ± yalnÄ±zca renderer dÃ¼ÄŸÃ¼mÃ¼nÃ¼n params.mode'unu gÃ¼nceller
   * (editÃ¶r, preset kaydÄ± ve sonraki setGraph aynÄ± deÄŸeri gÃ¶rÃ¼r). SÄ±ra:
   * Ã¶nce takas (setPointsMaterial), sonra bu Ã§aÄŸrÄ±.
   */
  selectRenderMode(mode: string) {
    const node = this.graph.nodes.find((n) => n.type === 'renderer');
    if (node) node.params = { ...node.params, mode };
  }

  /**
   * Kaynak-tÃ¼rÃ¼nden baÄŸÄ±msÄ±z ortak render uniform'larÄ±nÄ± bir material'a
   * iÅŸler: uImageTexture (fotoÄŸraf grid'i ya da video dokusu), uHasImage,
   * uObjectSeparation (nesne ayÄ±rma), uUseTextureColor (renk modu). Hepsi
   * Engine'in sahipliÄŸinde; UI/source deÄŸiÅŸimi buradan tek kapÄ±yla yayÄ±lÄ±r.
   */
  private pushLayerVisibility(material: THREE.Material) {
    if ((material as THREE.ShaderMaterial).isShaderMaterial)
      attachLayerVisibility(material as THREE.ShaderMaterial, this.layerTexture, this.layerVisible,
        this.gaussianSource !== 'authored' && !!this.layerTexture
          && (this.layerVisible.x!==1 || this.layerVisible.y!==1 || this.layerVisible.z!==1));
  }

  /**
   * Camera distance for a photo whose positions still lie on the flat image grid, else 0. Every mode places
   * them on that camera's rays, or a near subject is drawn larger than in the photo and its background smaller.
   * Calibrated photos already lie on camera rays. Video has its own projection.
   */
  private get photoRayDistance(): number {
    return this.mediaType === 'upload' && this.photoData && !this.videoTexture && !this.metricPhotoGeometry
      ? DEFAULT_CAMERA_DISTANCE : 0;
  }

  private pushSharedUniforms(material: THREE.Material) {
    this.pushLayerVisibility(material);
    const u = (material as THREE.ShaderMaterial).uniforms as Record<
      string,
      THREE.IUniform
    >;
    if (!u?.['uImageTexture']) return;
    const realtime = this.realtimeVideoPlaying() && !this.maskTrackingLost;
    const image = realtime && this.videoTexture ? this.videoTexture
      : this.imageColorTexture ?? this.videoTexture;
    u['uImageTexture'].value = image;
    // three uploads VideoTexture as linear RGBA8 and decodes it only in built-in
    // materials; custom shaders decode the raw-video path themselves (sourceColor.ts).
    if (u['uDecodeVideo']) {
      u['uDecodeVideo'].value = (image as THREE.VideoTexture | null)?.isVideoTexture
        && image?.colorSpace === THREE.SRGBColorSpace ? 1 : 0;
    }
    u['uHasImage'].value = image ? 1 : 0;
    if (u['uTextureQuality']) {
      u['uTextureQuality'].value = image && this.useTextureColor && (this.videoTexture || this.mediaType === 'upload') ? 1 : 0;
    }
    if (u['uVideoRayDistance']) {
      u['uVideoRayDistance'].value = this.videoTexture ? DEFAULT_CAMERA_DISTANCE : 0;
    }
    if (u['uPhotoRayDistance']) {
      u['uPhotoRayDistance'].value = this.photoRayDistance;
    }
    // GÜN 2 (Z2.2) — SAHNE RENGİ: crystal'ın Gün 5 kırılması için arkadaki
    // görüntü bir texture'da olmalı. Cevap: EVET, sahne EffectComposer'ın
    // renderTarget1/2 ping-pong'una yazılıyor (doğrudan ekrana değil).
    //
    // KRİTİK: crystal RenderPass sırasında ÇİZİLİYOR, yani o an composer'ın
    // WRITE buffer'ına yazıyor. Aynı buffer'ı okumak geri besleme döngüsüdür
    // (tanımsız davranış). Bu yüzden READ buffer bağlanır — içeriği BİR
    // ÖNCEKİ karenin çıktısıdır. Kırılma için bir kare gecikme görünmez;
    // ekstra sahne geçişi ya da yeni RT gerektirmez.
    if (u['uSceneColor']) {
      u['uSceneColor'].value = this.composer.readBuffer.texture;
    }
    if (u['uObjectSeparation']) {
      u['uObjectSeparation'].value = this.objectSeparation ? 1 : 0;
    }
    if (u['uCropDensity']) {
      u['uCropDensity'].value = !this.videoTexture && this.objectSeparation
        ? this.neonCropDensity : 1;
    }
    if (u['uUseTextureColor']) {
      u['uUseTextureColor'].value = this.useTextureColor ? 1 : 0;
    }
    // Live and captured frames use full-source UVs. Photos retain grid UVs.
    const window = this.videoTexture && (image === this.videoTexture || image?.userData?.fullVideoFrame)
      ? this.videoSamplingWindow : null;
    u['uSourceUvTransform'] ??= { value: new THREE.Vector4(0, 0, 1, 1) };
    u['uSourceUvTransform'].value.set(window?.x0 ?? 0, window ? 1 - window.y1 : 0,
      window ? window.x1 - window.x0 : 1, window ? window.y1 - window.y0 : 1);
    if (u['uVideoWorldStep']) {
      const fraction = this.videoSamplingWindow ? this.videoSamplingWindow.y1 - this.videoSamplingWindow.y0 : 1;
      u['uVideoWorldStep'].value = POINTS_WORLD_HEIGHT / POSITION_TEXTURE_SIZE * fraction;
    }
    // All source-based materials share one offset, including hidden modes
    // that become visible between two decoded frames.
    u.uTorn ??= { value: null };
    u.uReveal ??= { value: 0 };
    // A separated photo shell covers only the subject's crop and keeps its mask-aware colour grid.
    const detail = this.videoTexture || this.objectSeparation ? undefined : this.photoDetail;
    u.uShellDetail ??= { value: null };
    u.uShellDetailOn ??= { value: 0 };
    u.uShellDetail.value = detail ?? null;
    u.uShellDetailOn.value = detail ? 1 : 0;
    u.uLiveMask ??= { value: null };
    u.uLiveMaskOn ??= { value: 0 };
    u.uLiveMaskOffset ??= { value: null };
    const shellFallback = this.videoShellMask && !this.videoLiveMaskOn && this.objectSeparation
      && this.videoTexture && material === this.renderModes?.get('solid')?.material;
    u.uLiveMask.value = shellFallback ? this.videoShellMask : this.videoLiveMask;
    u.uLiveMaskOn.value = shellFallback || this.videoLiveMaskOn ? 1 : 0;
    u.uLiveMaskOffset.value = this.liveOffset ??= new THREE.Vector2();
    if (u.uVideoGrid) {
      u.uVideoGrid.value = this.videoTexture && this.gaussianSource === 'point-cloud'
        ? (this.videoSplatHome ? POSITION_TEXTURE_SIZE / 2 : POSITION_TEXTURE_SIZE) : 0;
    }
    if (u['uVideoFootprint']) {
      u['uVideoFootprint'].value = this.videoTexture ? 1 : 0;
      // Match the reference soft additive video appearance. This
      // intentionally gives up opaque surface occlusion when orbiting.
      if (u['uSoftness']) {
        material.blending = THREE.AdditiveBlending;
        material.depthWrite = false;
      }
    }
    if (u['uViewportHeightPx']) {
      const physicalHeight = this.viewportPx?.y ?? 0;
      // The Reference measures video sprites in CSS viewport pixels.
      // Derive from the active buffer so offscreen exports retain their size.
      u['uViewportHeightPx'].value = this.videoTexture
        ? physicalHeight / Math.max(this.currentDpr || 1, 1) : physicalHeight;
    }
    // Photo/ASCII/neon sizes are physical pixels tuned at the startup ratio.
    // Adaptive DPR ends in resize() -> here, so sprites keep their on-screen
    // size instead of growing when the ratio drops. They grow with a zoomed picture, or it thins out.
    const spriteScale = this.currentDpr / this.initialDpr * (this.camera?.zoom || 1) * (this.renderScale || 1);
    if (u['uDprScale']) {
      u['uDprScale'].value = spriteScale;
    }
    if (u['uPhotoEnergy']) {
      const videoWindow = this.videoSamplingWindow;
      u['uPhotoEnergy'].value = this.mediaType === 'upload' && !this.videoTexture && this.photoData && this.useTextureColor
        ? computePhotoEnergy(POSITION_TEXTURE_SIZE, spriteScale,
          this.viewportPx?.y ?? 0, this.camera.projectionMatrix?.elements[5] ?? 0,
          this.photoGridAspect, this.photoLinearP95)
        : this.videoTexture && this.useTextureColor ? computeVideoEnergy(this.videoAspect * (videoWindow
          ? (videoWindow.x1 - videoWindow.x0) / (videoWindow.y1 - videoWindow.y0) : 1), this.videoLinearP95) : 1;
    }

  }

  private pushSharedUniformsAll() {
    if (this.crystalSplatMaterial) this.pushSharedUniforms(this.crystalSplatMaterial);
    for (const entry of this.renderModes.values()) {
      this.pushSharedUniforms(entry.material);
    }
    this.pushSharedUniforms(this.pointsMaterial);
  }

  /**
   * Fotoğraf yüz rölyefi (yuzRolyef.ts): tam derinlik ızgarasında, bir sonraki ve sonraki
   * tüm setDepth çağrılarında (iç yeniden örneklemeler dahil) uygulanır. null = kapalı.
   * Video/kamerada hiç uygulanmaz.
   */
  private clearCheekSurface() {
    const mesh = this.cheekSurface;
    if (!mesh) return;
    mesh.removeFromParent();
    mesh.geometry.dispose();
    mesh.material.dispose();
    this.cheekSurface = undefined;
  }

  setYuzRolyefi(rolyef: YuzRolyefi | null, face?: YuzSonucu | null) {
    this.clearCheekSurface();
    if (rolyef && face) {
      this.cheekSurface = createCheekSurface(face);
      if (this.cheekSurface) this.scene.add(this.cheekSurface);
    }
    this.yuzRolyefi = rolyef;
  }


  /** Nesne ayÄ±rma (Tur 12 â€” ÅŸikayet 4): shader'lara canlÄ± iÅŸlenir. */
  setObjectSeparation(on: boolean) {
    const changed = this.objectSeparation !== on;
    this.objectSeparation = on;
    if (!on && this.videoTexture) this.setVideoLiveMask(null);
    this.pushSharedUniformsAll();
    // The splat gate reads separation on the CPU, so the draw order is stale.
    this.splatObject?.forceResort();
    // Nesne ayırma AÇIK/KAPALI arasında geçiş, örnekleme grid'inin hangi
    // bbox'ı kapladığını değiştirir (applySeparationCrop, setDepth'in
    // içinde) — fotoğraf zaten yüklüyse konum/renk/kabuk güncel
    // depth+maskeyle yeniden örneklenmeli, aksi halde toggle yalnızca
    // shader gate'i değiştirir (mevcut grid aynı kalır). Video/kamerada
    // dokunulmaz: bir sonraki doğal kare zaten kendi setDepth'ini çağırır.
    if (!this.videoTexture && this.photoData && this.currentDepthTexture) {
      const img = this.currentDepthTexture.image;
      this.setDepth(
        img.data as Float32Array,
        img.width,
        img.height,
        this.lastFgMask ?? undefined,
        img.width,
        img.height,
        undefined,
        undefined,
        this.lastColorMask ?? undefined,
      );
      // The simulation preserves the old opacity channel when only its home changes.
      if (changed) this.yenidenTohumla();
    }
  }

  /**
   * Renk modu (Tur 12 â€” ÅŸikayet 3): AÃ‡IK â†’ gÃ¶rsel dokusu; KAPALI â†’ saÄŸ
   * paneldeki Near/Far derinlik gradyanÄ±. FotoÄŸraf/video yÃ¼klÃ¼ olup olmamasÄ±
   * fark etmeksizin her iki material'a canlÄ± iÅŸlenir.
   */
  setUseTextureColor(on: boolean) {
    this.useTextureColor = on;
    this.pushSharedUniformsAll();
  }

  /**
   * VÄ°DEO KAYNAÄI (Tur 12 â€” ÅŸikayet 1): videoyu canlÄ± VideoTexture olarak
   * uImageTexture'a baÄŸlar; eski fotoÄŸraf grid'ini ve eski video dokusunu
   * dispose eder (resim hayaleti kalmaz). null â†’ video dokusu bÄ±rakÄ±lÄ±r
   * (kamera kapatÄ±ldÄ± / kaynak deÄŸiÅŸti); fotoÄŸraf grid'i varsa onunla devam
   * edilir, yoksa uHasImage = 0 â†’ shader'lar derinlik rampasÄ±na dÃ¼ÅŸer.
   */
  /** Playing reference video uses the latest source color; flow can opt into paired RGB. */
  setRealtimeVideoColor(on: boolean) {
    this.realtimeVideoColor = on;
    if (!on) this.setVideoLiveMask(null);
    this.pushSharedUniformsAll();
  }

  /** Read the same decoded picture as the VideoTexture, just before rendering. */
  followVideoMask(video: HTMLVideoElement, update: (time:number, frame:number)=>void) {
    const track = () => {
      if (video !== this.videoElement || !this.realtimeVideoPlaying() || !this.objectSeparation) return;
      const count = video.getVideoPlaybackQuality?.().totalVideoFrames;
      update(video.currentTime, count || video.currentTime);
    };
    this.trackVideoFrame = track;
    return () => {
      if (this.trackVideoFrame !== track) return;
      this.trackVideoFrame = undefined;
      this.setVideoLiveMask(null);
    };
  }

  private onPicture?: (mediaTime: number) => void;
  private heldPicture?: () => HeldPicture | null;
  private pinned: { frame: VideoFrame | null; texture: THREE.VideoTexture; video: HTMLVideoElement } | null = null;
  private pinnedTime = Number.NaN;
  private pinnedVersion = -1;

  /**
   * Uploaded video: draw one known decoded picture and report its media time first. While the page
   * is busy the element already holds a picture 1-3 frames newer than its last frame callback said,
   * so a mask looked up by that time would sit beside the subject. Null returns to the element.
   * `held`: a camera's picture from a moment ago (cameraDelay.ts) in place of the element's own.
   */
  followPicture(report: ((mediaTime: number) => void) | null, held?: () => HeldPicture | null) {
    this.onPicture = report ?? undefined;
    this.heldPicture = held;
    this.pinnedTime = Number.NaN;
  }

  private pinPicture() {
    const texture = this.videoTexture, video = this.videoElement;
    if (!this.onPicture || !texture || !video || video.paused || video.seeking || video.readyState < 2) return;
    const held = this.heldPicture?.();
    if (this.heldPicture && !held) return;
    let frame: VideoFrame | null = null;
    if (!held) try { frame = takePicture(video); } catch { return; } // no picture to take right now
    const time = held ? held.time : frame!.timestamp / 1e6;
    (texture as THREE.Texture).image = held ? held.image : frame;
    if (time !== this.pinnedTime) {
      this.pinnedTime = time;
      texture.needsUpdate = true;
      this.pinnedVersion = texture.version;
    } else texture.version = this.pinnedVersion; // the late frame callback announces a picture already uploaded
    this.pinned = { frame, texture, video };
    this.onPicture(time);
  }

  private releasePicture() {
    if (!this.pinned) return;
    const { frame, texture, video } = this.pinned;
    this.pinned = null;
    (texture as THREE.Texture).image = video;
    frame?.close();
  }

  /** Offset in source coordinates. Texture upload flips Y once. */
  setVideoLiveMask(mask: { data: Float32Array; width: number; height: number } | null,
    dx = 0, dy = 0, lost = false): boolean {
    const fallback = lost && this.objectSeparation && this.realtimeVideoPlaying() && !!this.imageColorTexture;
    const switched = this.maskTrackingLost !== fallback;
    this.maskTrackingLost = fallback;
    const on = !!mask && mask.data.length === mask.width * mask.height
      && !!this.videoTexture && this.realtimeVideoPlaying() && this.objectSeparation;
    (this.liveOffset ??= new THREE.Vector2()).set(dx,-dy);
    if (on && this.videoLiveMaskOn && this.liveMaskSource === mask.data && !switched) return true;
    this.liveMaskSource = on ? mask.data : undefined;
    if (on) {
      const texture = this.videoLiveMask;
      if (texture?.image.width === mask.width && texture.image.height === mask.height) {
        (texture.image.data as Float32Array).set(mask.data);
        texture.needsUpdate = true;
      } else {
        texture?.dispose();
        this.videoLiveMask = createDepthTexture(Float32Array.from(mask.data), mask.width, mask.height);
      }
    }
    if (on || this.videoLiveMaskOn || switched) {
      this.videoLiveMaskOn = on;
      this.pushSharedUniformsAll();
    }
    return on;
  }

  private realtimeVideoPlaying(): boolean {
    return this.realtimeVideoColor !== false && this.videoElement?.paused === false;
  }

  setVideoSource(video: HTMLVideoElement | null) {
    if (video) this.configurePhotoCamera(null);
    if (video) this.metricPhotoGeometry = null;
    if (video === this.videoElement) return;
    if (this.clip) this.clip.stale = true;
    this.trackVideoFrame = undefined;
    this.videoLiveMaskOn = false;
    this.videoSplatHome = undefined;
    this.videoShellMask?.dispose();
    this.videoShellMask = undefined;
    this.maskTrackingLost = false;
    this.liveMaskSource = undefined;
    this.videoLiveMask?.dispose();
    this.videoLiveMask = null;
    this.stopVideoColorListeners?.();
    this.stopVideoColorListeners = null;
    this.layers = null;
    this.layerInput = null;
    this.layerTexture?.dispose();
    this.layerTexture = null;
    this.layerTextureDirty = false;
    this.gaussianSource = 'point-cloud';
    this.gaussiansDirty = true;
    this.videoTexture?.dispose();
    this.videoTexture = null;
    this.videoSamplingWindow = null;
    this.videoLinearP95 = 0;
    this.videoElement = video;
    if (!video) {
      this.videoWorldHeight = POINTS_WORLD_HEIGHT;
      this.videoAspect = 1;
    }
    if (video) {
      // Yeni video geliyor â€” eski fotoÄŸraf pikselleri hayalet olarak kalmasÄ±n.
      this.releasePhoto();
      const tex = new THREE.VideoTexture(video);
      tex.colorSpace = THREE.SRGBColorSpace;
      // Match the paired RGB grid's bilinear source sampling during motion.
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      this.videoTexture = tex;
      const refreshColor = () => {
        if (this.videoElement !== video) return;
        // Pause switches the shader back to depth-timed opacity.
        if (video.paused) this.setVideoLiveMask(null);
        this.pushSharedUniformsAll();
      };
      video.addEventListener?.('play', refreshColor);
      video.addEventListener?.('pause', refreshColor);
      this.stopVideoColorListeners = () => {
        video.removeEventListener?.('play', refreshColor);
        video.removeEventListener?.('pause', refreshColor);
      };
    } else if (this.imageColorTexture) {
      this.releasePhoto();
    }
    this.pushSharedUniformsAll();
    // releasePhoto synced visibility before the new texture was bound. Flat
    // plane visibility and the tone curve (pushLookUniforms) both follow
    // flatVideoActive, so re-sync against the final source.
    this.syncRenderVisibility();
  }

  /** Resume raw video color if model depth gives up and luminance takes over. */
  clearVideoFrameColor() {
    if (!this.videoTexture || !this.imageColorTexture) return;
    this.imageColorTexture.dispose();
    this.imageColorTexture = null;
    this.pushSharedUniformsAll();
  }

  /**
   * FotoÄŸraf renk grid'ini GPU'dan TAMAMEN bÄ±rakÄ±r (Tur 12 â€” ÅŸikayet 1):
   * yeni kaynak gelmeden eski uImageTexture dispose edilir, bÃ¶ylece
   * resimâ†’video geÃ§iÅŸinde parÃ§acÄ±k renklerinde hayalet kalmaz. Video dokusu
   * varsa uHasImage yeniden 1 olur; yoksa derinlik rampasÄ±na dÃ¼ÅŸÃ¼lÃ¼r.
   */
  releasePhoto() {
    if (this.clip) this.clip.stale = true;
    this.clearCheekSurface();
    const detail = this.photoSurface?.material.uniforms.uPhotoDetail;
    if (detail) detail.value = null;
    this.photoDetail?.dispose();
    this.photoDetail = undefined;
    this.portraitDelta?.dispose();
    this.portraitDelta = undefined;
    this.layers = null;
    this.layerInput = null;
    this.layerTexture?.dispose();
    this.layerTexture = null;
    this.layerTextureDirty = false;
    this.metricPhotoGeometry = null;
    this.neonCropDensity = 1;
    this.imageColorTexture?.dispose();
    this.imageColorTexture = null;
    this.photoData = null;
    this.photoWidth = 0;
    this.photoHeight = 0;
    this.photoLinearP95 = 0;
    this.photoGridAspect = 1;
    if (this.photoBackdrop) {
      this.scene.remove(this.photoBackdrop);
      this.photoBackdrop.geometry.dispose();
      this.photoBackdrop = null;
    }
    this.photoBackdropTexture?.dispose();
    this.photoBackdropTexture = null;
    this.photoBackdropCanvas = null;
    // GÃœN B: fotoÄŸraf bÄ±rakÄ±ldÄ± â†’ kabuk mesh gÃ¼ncel deÄŸil (video/boÅŸ
    // kaynak sÃ¶zleÅŸmesinde dÃ¶kÃ¼lÃ¼r; solid kaldÄ±ysa nokta bulutu geri dÃ¶ner).
    this.setShellGeometry(null);
    this.clearHiddenSurface();
    this.pushSharedUniformsAll();
  }

  /** Render modunu graf'a kaydeder: ad â†’ material + parametre tanÄ±mlarÄ±. */
  registerRenderMode(name: string, material: THREE.Material, params: ParamDef[]) {
    this.renderModes.set(name, { material, params });
    // BAŞLANGIÇ NOKTASI ANLIK GÖRÜNTÜSÜ (sıfırlama için).
    // ParamDef.default'tan sıfırlamak YETMEZ: renk kolları (kind: 'color')
    // ParamDef'te `default: 0` taşır — sayı, renk değil. Gerçek başlangıç
    // değeri material'ın kendi uniform'undadır; kayıt anında okunur.
    this.paramDefaults.set(name, collectParams(params, (material as THREE.ShaderMaterial).uniforms as Record<string, THREE.IUniform>));
    if (this.pointsMaterial === material) this.renderModeName = name;
    // 'splat' AYRI BİR ÇİZİM NESNESİDİR (instanced quad), nokta bulutunun
    // material takası değil: points geometrisinde aCorner/aSplatIndex yoktur.
    // Nesne mod kaydedilince kurulur; GaussianBuffer o anda boştur ve ilk
    // setDepth/setPhoto onu doldurur (refreshGaussians).
    if (name === 'splat' && !this.splatObject) {
      this.splatObject = new SplatObject(material, POSITION_TEXTURE_SIZE);
      this.splatObject.bindTextures(material);
      this.scene.add(this.splatObject.mesh);
      this.refreshGaussians();
      this.syncRenderVisibility();
    }
  }

  /**
   * GaussianBuffer'ı MEVCUT nokta bulutundan tazeler (geçici köprü — Gün 7
   * füzyonu bunun yerine geçecek, sözleşme aynı kalacak). setDepth ve setPhoto
   * sonrasında çağrılır: splat modu fotoğrafla birlikte güncel kalsın.
   */
  private refreshGaussians() {
    if (!this.splatObject) return;
    // Live depth may continue while a captured scene is displayed. Rebuilding
    // the bridge here would replace that scene with a single-frame point grid.
    if (this.gaussianSource === 'authored') return;
    // Depth yoksa home texture sıfırdır: doldurulursa 147k splat orijinde
    // üst üste yığılır ve `splatAvailable` YALAN söyler (mod seçilebilir
    // görünür, ekranda tek leke çıkar). Veri gelene kadar buffer boş kalır,
    // Engine nokta bulutunda tutar (solid modunun fallback deseni).
    if (!this.currentDepthTexture) return;
    // Video uses a compact grid while playing. Sample the decoded frame in
    // the vertex shader so colour and mask advance even between depth jobs.
    const video = !!this.videoTexture;
    const grid = this.videoSplatHome ? POSITION_TEXTURE_SIZE / 2 : POSITION_TEXTURE_SIZE;
    const home = this.homeTexture.image.data as Float32Array;
    const count = fillGaussiansFromPointCloud(
      this.splatObject.textures,
      this.videoSplatHome ?? home,
      this.imageColorTexture ? (this.imageColorTexture.image.data as Uint8Array) : null,
      grid, video,
    );
    if (!this.videoTexture && this.metricPhotoGeometry
      && this.metricPhotoGeometry.width === this.currentDepthTexture.image.width
      && this.metricPhotoGeometry.height === this.currentDepthTexture.image.height) {
      updateMetricPhotoSplatGeometry(
        this.homeTexture.image.data as Float32Array,
        POSITION_TEXTURE_SIZE,
        this.splatObject.textures.b.image.data as Float32Array,
      );
    }
    if (this.photoRayDistance) {
      const { a, b } = this.splatObject.textures;
      splatlariIsinaOturt(a.image.data as Float32Array, b.image.data as Float32Array, count,
        this.photoRayDistance, this.portraitDelta?.image.data as Float32Array | undefined);
    }
    this.splatObject.syncFromTextures(count);
    if (this.renderModes) this.pushSharedUniformsAll();
    this.gaussiansDirty = false;
    this.syncRenderVisibility();
  }

  /**
   * D.1 sözleşmesinin ASIL girişi: füzyon (Gün 7) ürettiği GaussianBuffer'ı
   * buradan verir. Köprü doldurucusunun aksine normal/ölçek gerçek çok-görüntü
   * çıktısıdır; render tarafında hiçbir şey değişmez.
   */
  setGaussians(data: GaussianBufferData | null) {
    if (!this.splatObject) return;
    this.gaussianSource = data ? 'authored' : 'point-cloud';
    this.pushSharedUniformsAll();
    this.gaussiansDirty = false;
    if (!data) {
      this.splatObject.syncFromTextures(0, null);
      this.syncRenderVisibility();
      return;
    }
    uploadGaussianData(this.splatObject.textures, data);
    // D.4: keyframeIndex GPU'ya gitmez, timeline filtresi için CPU'da tutulur.
    this.splatObject.syncFromTextures(data.count, data.keyframeIndex);
    this.syncRenderVisibility();
  }

  /**
   * E1 — DIŞA AKTARIM İÇİN SPLAT ANLIK GÖRÜNTÜSÜ.
   *
   * Kopya TUTULMAZ: GaussianBuffer texture'larının CPU tarafı zaten canlı
   * veridir (`DataTexture.image.data`), doğrudan oradan okunur. `null` =
   * sahnede splat yok (fotoğraf modu, füzyon koşmamış).
   */
  gaussianSnapshot(): { a: Float32Array; b: Float32Array; c: Uint8Array; count: number } | null {
    if (this.gaussiansDirty) this.refreshGaussians();
    const obj = this.splatObject;
    if (!obj || obj.count <= 0) return null;
    const t = obj.textures;
    return {
      a: t.a.image.data as Float32Array,
      b: t.b.image.data as Float32Array,
      c: t.c.image.data as Uint8Array,
      count: obj.count,
    };
  }

  /**
   * GÜN 5 (render şeridi) — poz zincirini sahnede görünür kılar: keyframe
   * frustum'ları + yörünge çizgisi. Kayıt D.2 yönündedir (kamera→dünya);
   * overlay tersini ALMAZ. `null` → overlay boşalır ve gizlenir.
   */
  setPoseTrack(poses: PoseTrackRecord[] | null) {
    this.poseTrack = poses ?? [];
    if (!this.trajectoryOverlay) {
      if (this.poseTrack.length === 0) return;
      this.trajectoryOverlay = createTrajectoryOverlay();
      this.scene.add(this.trajectoryOverlay.group);
    }
    this.trajectoryOverlay.update(this.poseTrack, this.camera.aspect, this.selectedKeyframe);
    this.trajectoryOverlay.setVisible(this.trajectoryVisible && this.poseTrack.length > 0);
  }

  /** Poz zinciri (UI timeline'ı bunu okur). */
  get poses(): PoseTrackRecord[] {
    return this.poseTrack;
  }

  /** Yörünge/frustum overlay'ini aç-kapa. */
  setTrajectoryVisible(v: boolean) {
    this.trajectoryVisible = v;
    this.trajectoryOverlay?.setVisible(v && this.poseTrack.length > 0);
  }

  get trajectoryShown(): boolean {
    return this.trajectoryVisible;
  }

  /**
   * GÜN 5-6 — D.4 timeline filtresi: yalnızca seçili keyframe'den gelen
   * splat'lar çizilir (null = hepsi). Seçim aynı zamanda frustum vurgusudur.
   */
  setSelectedKeyframe(id: number | null) {
    this.selectedKeyframe = id;
    this.splatObject?.setKeyframeFilter(id);
    if (this.trajectoryOverlay) {
      this.trajectoryOverlay.update(this.poseTrack, this.camera.aspect, id);
    }
  }

  get selectedKeyframeId(): number | null {
    return this.selectedKeyframe;
  }

  /** Sahnedeki keyframe sayısı (timeline uzunluğu). */
  get keyframeCount(): number {
    return Math.max(this.poseTrack.length, this.splatObject?.keyframeCount ?? 0);
  }

  /**
   * Z — SPLAT TEMİZLEME (src/ui/SplatTemizleme.tsx) için İKİ KANCA.
   *
   * 1. `splatViewProjection` — seçim, splat merkezlerini ekran uzayına
   *    projekte eder. Kamera nesnesi DIŞARI VERİLMEZ (private kalır); yalnız
   *    o karenin görünüm-izdüşüm matrisinin bir KOPYASI çıkar. Böylece UI
   *    kamerayı yanlışlıkla hareket ettiremez.
   * 2. `commitSplatOpacity` — UI, `gaussianSnapshot().a` üzerinde YERİNDE
   *    opaklığı 0'a çektikten sonra çağırır. Opaklık kapısı (splatSort ·
   *    minOpacity) 0'lı splat'ı sıraya hiç almaz, yani çizim de durur.
   *
   * `null` = sahnede splat yok (fotoğraf modu); UI aracı hiç açmaz.
   */
  splatViewProjection(): Float32Array | null {
    if (!this.splatObject?.ready) return null;
    this.camera.updateMatrixWorld();
    this.camera.updateProjectionMatrix();
    const m = new THREE.Matrix4().multiplyMatrices(
      this.camera.projectionMatrix,
      this.camera.matrixWorldInverse,
    );
    return Float32Array.from(m.elements);
  }

  commitSplatOpacity() {
    this.splatObject?.refreshOpacity();
  }

  /**
   * Z — ETKİN OPAKLIK KAPISI. Temizleme aracının "görünür" tanımı çizimin
   * tanımıyla AYNI olmalı.
   *
   * ÖLÇÜLDÜ (sentetik sahne): köprü doldurucusu opaklığı İKİ SEVİYELİ yazıyor
   * — 140.523 splat 0.40 (arka plan), 6.933 splat 1.00 (ön plan). Nesne
   * ayırma AÇIKKEN kapı 0.50'ye çıkıyor, yani o 140 bin splat zaten
   * çizilmiyor. Araç sabit 0.02 eşiğiyle çalışsaydı onları "seçilebilir"
   * sayar, "sil (140.523)" yazar ve silme ekranda HİÇBİR ŞEY değiştirmezdi.
   */
  get splatOpacityThreshold(): number {
    return splatOpacityGate(this.splatMinOpacity, this.objectSeparation, this.gaussianSource);
  }

  /**
   * Z — AR/VR HIZLI ÖNİZLEME. Verilen XRSession'ı renderer'a bağlar; three.js
   * `setAnimationLoop`'u oturumun kendi kare döngüsüne geçirir, yani mevcut
   * döngü OLDUĞU GİBİ çalışmaya devam eder (ayrı bir rAF kurulmaz).
   *
   * Oturum boyunca:
   *  - post-FX BYPASS edilir (render döngüsündeki gerekçeye bak),
   *  - OrbitControls kapatılır: dokunmatik jest hem XR poziyle hem taban
   *    kamerayla oynarsa çıkışta sahne başka bir yerde bulunur.
   * Oturum bitince ikisi de geri alınır ve `resize` ekran tamponunu tazeler
   * (XR kendi çözünürlüğünü kurmuş olur).
   */
  async xrOturumuAc(session: XRSession): Promise<void> {
    this.renderer.xr.enabled = true;
    await this.renderer.xr.setSession(session);
    this.xrSunuyor = true;
    this.controls.enabled = false;
    const bitti = () => {
      this.xrSunuyor = false;
      this.renderer.xr.enabled = false;
      this.controls.enabled = true;
      this.resize();
    };
    session.addEventListener('end', bitti, { once: true });
  }

  /** XR oturumu sürüyor mu — UI düğmeyi buna göre kilitler. */
  get xrSunumda(): boolean {
    return this.xrSunuyor;
  }

  /**
   * PARÇACIKLARI HEMEN EV KONUMLARINA OTURT.
   *
   * `setDepth` yeni bir sahneyi şöyle yazıyor: oturumun İLK çağrısında
   * `seedFrom` (parçacıklar anında yerine), sonrakilerde `setHome` (yay
   * simülasyonu taşısın, yumuşak geçiş).
   *
   * Ölçüldü (2026-10-24): İKİNCİ YOL HEDEFE VARMIYOR. Örnek sahneden sonra
   * fotoğraf yüklenince ev konumları DOĞRU hesaplanıyor (bbox 0.817×1.995×1.704,
   * boş tuvalden yüklemeyle birebir aynı) ama parçacıklar sentetik sahnenin
   * kare yayılımında (1.995×1.995) kalıyor — 18 saniye sonra bile. Ekranda
   * özne yatayda ezilmiş görünüyor (Emre'nin bildirimi).
   *
   * Konsoldan `simulation.seedFrom(homeTexture)` çağırınca render ANİNDA
   * düzeliyor; doğrulama bu. Yay yolunun neden yakınsamadığı ayrı bir soru
   * (simülasyon tarafi) — bu metot semptomu kapatır, sebebi değil.
   *
   * `run()` yalnız KAYNAK DEĞİŞTİĞİNDE çağrılır (video kareleri ayrı yoldan
   * gider), yani bu çağrı canlı akışı etkilemez.
   */
  yenidenTohumla(): void {
    this.simulation.seedFrom(this.homeTexture);
    this.seeded = true;
  }

  /** Splat modu çizilebilir mi (GaussianBuffer dolu)? UI bunu söyler. */
  get splatAvailable(): boolean {
    return this.splatObject?.ready ?? false;
  }

  /** CPU sıralama yolu — renderer düğümünün params.sortMode'u sürer. */
  get splatSortMode(): SplatSortMode {
    return this.splatSortModeName;
  }

  setSplatSortMode(mode: SplatSortMode) {
    this.splatSortModeName = mode;
  }

  /** Son sıralamanın süresi (ms) + çizilen splat sayısı — ölçüm paneli okur. */
  get splatStats(): { sortMs: number; visible: number } {
    return {
      sortMs: this.splatObject?.lastSortMs ?? 0,
      visible: this.splatObject?.visibleCount ?? 0,
    };
  }

  /** Aktif render modunun adÄ± ('points' | 'ascii'). */
  get renderMode(): string {
    return this.renderModeName;
  }

  /** Solid modu gerçekten çizilebilir mi (kabuk mesh hazır)? UI bunu söyler. */
  get solidAvailable(): boolean {
    return this.solidReady;
  }


  /** Aktif modun gÃ¼ncel parametre DEÄERLERÄ° â€” preset serileÅŸtirmesi iÃ§in. */
  /** Crystal'ın splat varyantını kaydeder (App kurar; knob'lar ortaktır). */
  setCrystalSplatMaterial(material: THREE.Material | null) {
    this.crystalSplatMaterial = material;
    if (material) this.pushLayerVisibility(material);
    this.syncRenderVisibility();
  }

  /**
   * SIFIRLA — sahneyi "yeni açılmış" hâline döndürür.
   *
   * Neden gerekli: efekt kollarıyla oynadıktan sonra başlangıç noktasına
   * dönmenin yolu yoktu. Graf sıfırlaması yalnız düğüm bağlantılarını geri
   * alıyor; material ve pass uniform'ları oynanmış hâlde kalıyordu — yeni bir
   * görsele geçince de o ayarlar devam ediyor ve "neden böyle görünüyor?"
   * sorusuna cevap bulunamıyordu.
   *
   * Geri alınanlar: her kayıtlı render modunun parametreleri, post-pass
   * zinciri (grain/feedback/chromatic/bloom), global look (exposure + sis),
   * simülasyon kolları ve kamera pozu. MEDYA (fotoğraf/video/depth) ve graf
   * DOKUNULMAZ — "efektleri sıfırla" ile "her şeyi sil" ayrı işlerdir;
   * kullanıcı görselini kaybetmez.
   */
  resetRenderParams(opts: { camera?: boolean } = {}) {
    for (const [name, entry] of this.renderModes) {
      const defaults = this.paramDefaults.get(name);
      if (!defaults) continue;
      const u = (entry.material as THREE.ShaderMaterial).uniforms as Record<string, THREE.IUniform>;
      applyParams(entry.params, u, defaults);
    }
    if (this.passDefaults) {
      applyParams(GRAIN_PARAMS, this.grainUniforms, this.passDefaults.grain);
      applyParams(FEEDBACK_PARAMS, this.feedbackUniforms, this.passDefaults.feedback);
      applyParams(CHROMATIC_PARAMS, this.chromaticUniforms, this.passDefaults.chromatic);
      applyParams(BLOOM_PARAMS, this.bloomUniforms, this.passDefaults.bloom);
      applyParams(LOOK_PARAMS, this.lookUniforms, this.passDefaults.look);
      applyParams(SIM_PARAMS, this.simUniforms, this.passDefaults.sim);
    }
    // Feedback birikimi bayat kare taşır; temizlenmezse eski efektin izi
    // ekranda kalır ve "sıfırlandı" izlenimini bozar.
    this.feedbackPass.requestClear();
    if (opts.camera !== false) {
      this.viewRoll = 0;
      this.camera.position.copy(this.cameraHome.pos);
      this.controls.target.copy(this.cameraHome.target);
      this.controls.update();
      // Sway açıksa yeni (home) pozdan devam etsin — bir sonraki applySway
      // çağrısı eski taban'a sıçrayıp "sıfırla"yı görünmez kılmasın.
      // `rebaseSway` hem salınım tabanını hem geri dönüş çapasını yeni
      // (home) poza taşır — "sıfırla" sonrası kapatma da oraya döner.
      this.rebaseSway();
    }
  }

  activeRenderParams(): ParamValues {
    const entry = this.renderModes.get(this.renderModeName);
    if (!entry) return {};
    const uniforms = (entry.material as THREE.ShaderMaterial).uniforms as Record<
      string,
      THREE.IUniform
    >;
    return collectParams(entry.params, uniforms);
  }

  /**
   * GrafÄ± kurar (GÃ¼n 4). Aktiflik media'dan eriÅŸilebilirlikle belirlenir:
   * feedback dÃ¼ÄŸÃ¼mÃ¼nÃ¼n giriÅŸ kenarÄ± kesilirse post-pass zinciri (feedback â†’
   * chromatic â†’ grain/vignette) gerÃ§ekten kapanÄ±r. SÄ±ra: mod â†’ pass'ler â†’
   * parametreler.
   */
  setGraph(graph: Graph): { active: Set<string>; warnings: string[] } {
    const warnings: string[] = [];
    for (const problem of validateGraph(graph)) warnings.push(problem);
    this.graph = graph;
    const active = activeNodes(graph);
    if (active.size === 0) {
      warnings.push('graf media dÃ¼ÄŸÃ¼mÃ¼ iÃ§ermiyor â€” hiÃ§bir dÃ¼ÄŸÃ¼m aktif deÄŸil');
    }
    const order = topologicalOrder(graph);
    for (const id of order) {
      if (!active.has(id)) continue;
      const node = graph.nodes.find((n) => n.id === id);
      if (!node) continue;
      if (node.type === 'renderer') {
        const mode = String(node.params.mode ?? this.renderModeName);
        const entry = this.renderModes.get(mode);
        // AynÄ± material'Ä± TEKRAR takma: setPointsMaterial eskisini dispose
        // eder â€” ascii material atlas'Ä±nÄ± dispose kancasÄ±yla bÄ±raktÄ±ÄŸÄ± iÃ§in
        // kendi material'Ä±nÄ±n atlas'Ä± silinir, mod ekranda kaybolurdu.
if (entry && entry.material !== this.pointsMaterial) {
          this.setPointsMaterial(entry.material);
        } else if (entry) {
          this.renderModeName = mode;
          this.syncRenderVisibility();
        } else {
          warnings.push(`render modu bilinmiyor: '${mode}' (graf modu korunur)`);
        }
      }
    }
    const feedbackActive = graph.nodes.some((n) => n.type === 'feedback' && active.has(n.id));
    // GÃœN 7: feedback dÃ¼ÄŸÃ¼mÃ¼ post-pass zincirinin tamamÄ±nÄ± devreye alÄ±r/Ã§Ä±karÄ±r.
    // feedback + chromatic her zaman composer'da durur (enabled ile yÃ¶netilir);
    // grain ise insertPass/removePass ile eklenir/Ã§Ä±karÄ±lÄ±r (eski davranÄ±ÅŸ).
    // GÜN C: enabled artık pass'in kendi update kancasında hesaplanır
    // (zincir kolu VE parametrenin kimlik olmaması) — kapalı ayarda tam ekran
    // pass'leri hiç çizilmez. Engine yalnızca zincir kolunu söyler.
    this.feedbackPass.chainEnabled = feedbackActive;
    this.chromaticPass.chainEnabled = feedbackActive;
    // GÃ¼n A: FXAA + bloom da post-pass grubunun parÃ§asÄ± â€” kabloyu Ã§ekince
    // zincir bÃ¼tÃ¼nÃ¼yle kapanÄ±r (grain removePass ile, diÄŸerleri enabled ile).
    this.fxaaPass.enabled = feedbackActive;
    this.bloomPass.chainEnabled = feedbackActive;
    this.setPostPassEnabled(feedbackActive);
    for (const id of order) {
      if (!active.has(id)) continue;
      const node = graph.nodes.find((n) => n.id === id);
      if (!node) continue;
      if (node.type === 'particles') {
        applyParams(SIM_PARAMS, this.simUniforms, node.params);
      } else if (node.type === 'feedback') {
        // Post-pass zinciri: feedback â†’ chromatic â†’ bloom â†’ grain parametreleri
        // aynÄ± dÃ¼ÄŸÃ¼mde durur. applyParams bilinmeyen anahtarÄ± atlar â€” eski
        // preset'ler (yalnÄ±zca ilk Ã¼Ã§ listenin anahtarlarÄ±) olduÄŸu gibi Ã§alÄ±ÅŸÄ±r.
        applyParams(FEEDBACK_PARAMS, this.feedbackUniforms, node.params);
        applyParams(CHROMATIC_PARAMS, this.chromaticUniforms, node.params);
        applyParams(BLOOM_PARAMS, this.bloomUniforms, node.params);
        applyParams(GRAIN_PARAMS, this.grainUniforms, node.params);
} else if (node.type === 'renderer') {
        const entry = this.renderModes.get(this.renderModeName);
        // Renderer params belong to params.mode. If that mode was unknown and
        // the current one was kept above, they must not land here: modes share
        // uniform names (uPointSize, uNearColor, ...) and would leak.
        const sameMode =
          node.params.mode === undefined || String(node.params.mode) === this.renderModeName;
        if (entry && sameMode) {
          const uniforms = (entry.material as THREE.ShaderMaterial).uniforms as Record<
            string,
            THREE.IUniform
          >;
          applyParams(entry.params, uniforms, node.params);
        }
      }
    }
    // Gün A sözleşmesi: output (global look) AKTİFLİK GEREKTİRMEZ — look
    // köprüsü canlıdır. Zincir kopsa da (feedback→output kenarı kesilse de)
    // editör değişikliği ve preset round-trip uygulanır; aksi halde kopuk
    // zincirde look kolları sessizce varsayılana dönerdi.
    const outputNode = graph.nodes.find((n) => n.type === 'output');
    if (outputNode) applyParams(LOOK_PARAMS, this.lookUniforms, outputNode.params);
    return { active, warnings };
  }

  get currentGraph(): Graph {
    return this.graph;
  }

  /** Kamera duruÅŸu â€” preset'e yazÄ±lÄ±r / preset'ten geri kurulur. */
  getCameraPose(): CameraPose {
    const p = this.camera.position;
    const t = this.controls.target;
    return {
      position: [p.x, p.y, p.z],
      target: [t.x, t.y, t.z],
    };
  }

  setCameraPose(pose: CameraPose) {
    this.camera.position.set(...pose.position);
    this.controls.target.set(...pose.target);
  }

  /**
   * DÜZ VİDEO GÖSTERİMİ — kaynağı 3B'ye çevirmeden, olduğu gibi çizer.
   *
   * NEDEN VAR: tracker HUD ekrandaki kareyi izler. 3B bulut her derinlik
   * güncellemesinde (saniyede birkaç kez) yeniden yerleşir, yani izlenecek
   * KALICI özellik yoktur — ölçüldü: 74 karede 540'tan fazla ID üretilip
   * hiçbiri tutunamıyordu. Düz kare bu sorunu kaynağında keser: bina köşesi
   * saniyelerce aynı yerde durur, hem takip hem hizalama doğal olarak çalışır.
   *
   * DÜZLEM KAMERANIN ÇOCUĞUDUR: yörüngeyle (OrbitControls, sway) oynamaz,
   * ekrana sabit durur — "düz gösterim" tam olarak budur. Bu yüzden kamera
   * sahneye eklenir (three.js yalnız sahne grafiğinde gezdiği nesneleri
   * çizer; kamera varsayılan olarak sahnede DEĞİLDİR).
   *
   * Video yoksa AÇILMAZ (fotoğraf/sentetik kaynakta gösterecek kare yok) —
   * solid/splat modlarının graceful fallback deseniyle aynı.
   */
  setFlatVideo(enabled: boolean) {
    this.flatVideoOn = enabled;
    this.syncRenderVisibility();
  }

  get flatVideoActive(): boolean {
    return this.flatVideoOn && Boolean(this.videoTexture);
  }

  /** Düzlemi (gerekiyorsa) kurar ve kamera görüşüne oturtur. Boyut her
   *  çağrıda yeniden hesaplanır: fov, en-boy ve video oranı değişebilir. */
  private ensureFlatMesh(): THREE.Mesh | null {
    if (!this.videoTexture || !this.videoElement) return this.flatMesh;
    if (!this.flatMesh) {
      const material = new THREE.MeshBasicMaterial({
        map: this.videoTexture,
        // ACES ton eğrisi 3B sahne içindir; düz gösterimde kaynağın kendi
        // renkleri beklenir, eğri uygulanırsa video soluk görünür.
        // OutputPass tonemaps the composed frame after this, so the actual
        // switch lives in pushLookUniforms.
        toneMapped: false,
        depthTest: false,
        depthWrite: false,
      });
      this.flatMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
      this.flatMesh.frustumCulled = false;
      this.flatMesh.renderOrder = -1;
      this.camera.add(this.flatMesh);
    } else {
      const material = this.flatMesh.material as THREE.MeshBasicMaterial;
      if (material.map !== this.videoTexture) {
        material.map = this.videoTexture;
        material.needsUpdate = true;
      }
    }
    if (!this.cameraInScene) {
      this.scene.add(this.camera);
      this.cameraInScene = true;
    }
    // Kamera uzayında sabit uzaklık; görüş yüksekliği fov'dan, genişliği
    // en-boydan gelir. Video oranı bu dikdörtgene SIĞDIRILIR (contain) —
    // kırpmak kadrajın kenarını yutardı, esnetmek geometriyi yalan söylerdi.
    const dist = 2;
    const viewH = 2 * dist * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2) / (this.camera.zoom || 1);
    const viewW = viewH * this.camera.aspect;
    const vw = this.videoElement.videoWidth || 16;
    const vh = this.videoElement.videoHeight || 9;
    const k = Math.min(viewW / vw, viewH / vh);
    this.flatMesh.scale.set(vw * k, vh * k, 1);
    this.flatMesh.position.set(0, 0, -dist);
    return this.flatMesh;
  }

  /**
   * Her karede, çizimden HEMEN SONRA çağrılacak kanca — tracker HUD'un
   * ÇİZİLEN kareyi (motor canvas'ı) okuması için. `null` kancayı kaldırır.
   *
   * Neden kaynak video değil de çizilen kare: ekranda görünen şey videonun
   * kendisi değil, ondan türetilen 3B sahnenin projeksiyonudur. Video piksel
   * uzayında bulunan bir hedef ekranda BAŞKA bir yere düşer (boş alana bile) —
   * HUD kutuları içeriğin üstünde durmaz. Çizilen kareyi izlemek iki uzayı
   * tek uzaya indirir: kutu, kullanıcının gördüğü şeyin üstünde olur ve HUD
   * video olmayan kaynaklarda (fotoğraf, splat, sentetik) da çalışır.
   *
   * ÇAĞRI ANI SÖZLEŞMESİ: kanca `composer.render()`'dan hemen sonra, aynı
   * görevde çağrılır — `preserveDrawingBuffer` kapalı olduğu için canvas
   * yalnızca o an okunabilir (export.ts ile aynı kural).
   */
  setFrameTap(tap: ((view: HTMLCanvasElement) => void) | null) {
    this.frameTap = tap;
  }

  /**
   * `setFrameTap` ile AYNI an sözleşmesi, ama tek-sahipli yuvayı ezmez: kayıt
   * gibi geçici tüketiciler buradan ekler, dönen işlevle bırakır. Tracker'ın
   * kancası etkilenmez.
   */
  addFrameTap(tap: (view: HTMLCanvasElement) => void): () => void {
    return tapEkle(this.frameTaps, tap);
  }

  /**
   * PNG için: sahneyi AYNI kameradan w×h boyutunda YENİDEN çizer (gerçek ek
   * ayrıntı, 2B büyütme değil) ve 2B bir canvas kopyası döner. Ekran boyutu,
   * DPR ve composer boyutu `finally`'de birebir geri yüklenir.
   */
  renderAtSize(w: number, h: number): HTMLCanvasElement {
    const eskiBoyut = new THREE.Vector2();
    this.renderer.getSize(eskiBoyut);
    const eskiDpr = this.renderer.getPixelRatio();
    try {
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(w, h, false);
      this.composer.setPixelRatio(1);
      this.composer.setSize(w, h);
      // Sprite boyutları fiziksel piksel: tampon büyüdükçe orantılı büyütülür,
      // yoksa nokta bulutu ekrandakinden seyrek/soluk çıkar. currentDpr'ye
      // yazılmaz: video noktası boyunu tampon/currentDpr'den alır, orada
      // çarpan birbirini götürüyor ve nokta ekrandaki pikselinde kalıyordu.
      this.renderScale = h / Math.max(1, eskiBoyut.y * eskiDpr);
      this.renderer.getDrawingBufferSize(this.grainPass.uniforms.uResolution.value);
      this.renderer.getDrawingBufferSize(this.viewportPx);
      this.pushSharedUniformsAll();
      const uPositions = (this.pointsMaterial as THREE.ShaderMaterial).uniforms?.['uPositions'];
      if (uPositions) uPositions.value = this.simulation.positionTexture;
      this.pushLookUniforms();
      if (this.splatObject?.mesh.visible) {
        this.camera.updateMatrixWorld();
        this.splatObject.update(
          this.camera,
          this.splatSortModeName,
          splatOpacityGate(this.splatMinOpacity, this.objectSeparation && !this.videoTexture, this.gaussianSource),
          new THREE.Vector2(w, h),
          this.splatObject.mesh.material as THREE.Material,
        );
      }
      this.composer.render();
      // Tampon yalnız bu görevde geçerli: hemen kopyala.
      const ara = document.createElement('canvas');
      ara.width = w;
      ara.height = h;
      ara.getContext('2d')!.drawImage(this.renderer.domElement, 0, 0, w, h);
      return ara;
    } finally {
      this.renderer.setPixelRatio(eskiDpr);
      this.renderer.setSize(eskiBoyut.x, eskiBoyut.y);
      this.composer.setPixelRatio(eskiDpr);
      this.composer.setSize(eskiBoyut.x, eskiBoyut.y);
      this.renderScale = 1;
      this.renderer.getDrawingBufferSize(this.grainPass.uniforms.uResolution.value);
      this.renderer.getDrawingBufferSize(this.viewportPx);
      this.pushSharedUniformsAll();
      this.renderer.setRenderTarget(null);
    }
  }

  /**
   * Frame-by-frame clip: the live loop rests and the buffer keeps w×h until `end`. The picture fills the
   * frame's height in both shapes, a closer camera shows it closer. `draw(t)` takes loops of the camera
   * move, whole numbers are its start; it is synchronous and its canvas is valid only in the calling task (export.ts).
   */
  startClip(w: number, h: number, move: CameraMove | null) {
    if (this.clip) throw new Error('Bir klip zaten çekiliyor');
    const { domElement } = this.renderer, { enabled } = this.controls, { objectFit } = domElement.style;
    const mouse = this.simulation.uniforms.uMouseActive.value;
    const onScreen = this.pictureHigh * this.renderer.getDrawingBufferSize(new THREE.Vector2()).y;
    const clip = this.clip = { stale: false, centre: 0.5 };
    this.controls.enabled = false;
    // The page shows the clip being drawn; its shape is not the canvas box's.
    domElement.style.objectFit = 'contain';
    // The sway on screen never repeats exactly; a clip gets its closed version.
    this.setCameraMove(move ?? (this.swayEnabled ? 'salla' : null));
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(1);
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    this.updatePhotoCameraLens();
    this.renderScale = this.pictureHigh * h / Math.max(1, onScreen);
    this.renderer.getDrawingBufferSize(this.grainPass.uniforms.uResolution.value);
    this.renderer.getDrawingBufferSize(this.viewportPx);
    this.pushSharedUniformsAll();
    return {
      /** `seconds` is the clip's own clock, `picture` the decoded video frame of this moment, `centre` the
       *  place across the picture (0..1) that a frame narrower than the picture shows in its middle. */
      draw: (t: number, seconds: number, dt: number, picture?: HTMLCanvasElement, centre = 0.5): HTMLCanvasElement => {
        if (clip.stale) throw new Error('kaynak değişti, klip bırakıldı');
        if (centre !== clip.centre) {
          clip.centre = centre;
          this.updatePhotoCameraLens();
        }
        if (picture && this.videoTexture) {
          (this.videoTexture as THREE.Texture).image = picture;
          this.videoTexture.needsUpdate = true;
        }
        this.simulation.uniforms.uMouseActive.value = 0;
        this.swayTime = t * MOVE_SECONDS;
        // Trails fade per drawn frame and were tuned at 60 a second: draw as often as the screen would.
        const steps = this.feedbackPass.uniforms.uFeedbackAmount.value > 0.001 ? Math.max(1, Math.round(dt * 60)) : 1;
        for (let i = steps - 1; i >= 0; i--) this.drawFrame(seconds - i * dt / steps, dt / steps);
        return domElement;
      },
      end: () => {
        if (this.clip !== clip) return;
        this.clip = null;
        if (this.videoTexture && this.videoElement) {
          (this.videoTexture as THREE.Texture).image = this.videoElement;
          this.videoTexture.needsUpdate = true;
        }
        this.setCameraMove(null);
        this.controls.enabled = enabled;
        this.simulation.uniforms.uMouseActive.value = mouse;
        domElement.style.objectFit = objectFit;
        this.renderScale = 1;
        // The pause is not a slow frame: it must not lower the resolution.
        this.lastFrameTime = this.frameCount = 0;
        this.lastFpsSample = performance.now();
        this.renderer.setPixelRatio(this.currentDpr);
        this.composer.setPixelRatio(this.currentDpr);
        this.resize(); // the box may have changed meanwhile
      },
    };
  }

  /** Ready-made camera move around the pose on screen: plays one loop as a preview and rests again. null stops it. */
  setCameraMove(move: CameraMove | null) {
    const was = this.swaying;
    this.move = move;
    this.swayTime = 0;
    this.syncSway(was);
  }

  private get swaying() { return this.swayEnabled || !!this.move; }

  /**
   * "Canlı fotoğraf" paralaks sway aç/kapat. AÇILDIĞI ANDAKI kamera pozu
   * temel alınır (`rebaseSway`) — cameraHome'a atlamaz, kullanıcının
   * kadrajını korur. Kapatınca açılış anındaki poz birebir geri yüklenir.
   */
  setAutoSway(enabled: boolean, opts?: { amplitudeDeg?: number; speed?: number }) {
    if (opts?.amplitudeDeg !== undefined) this.swayAmplitudeDeg = opts.amplitudeDeg;
    if (opts?.speed !== undefined && opts.speed !== this.swaySpeed) {
      // FAZ SÜREKLİLİĞİ. Açı sin(swayTime · k · hız); hız değişince swayTime
      // ölçeklenmezse faz ANINDA sıçrar — ölçüldü (5 sn sway sonrası hız
      // 1 → 2.5): normal kare adımı 0.06°, hız değişimindeki adım 4.94°
      // (×82, kamera görünür biçimde zıplıyor). Sway ne kadar uzun açık
      // kalırsa sıçrama o kadar büyür. swayTime'ı ters oranda ölçeklemek
      // faz çarpımını (swayTime · hız) korur: sıçrama yok, tempo değişir.
      // hız = 0 bölen olamaz; o durumda hareket durur, faz olduğu yerde kalır.
      if (opts.speed > 0) this.swayTime *= this.swaySpeed / opts.speed;
      this.swaySpeed = opts.speed;
    }
    if (enabled === this.swayEnabled) return;
    const was = this.swaying;
    this.swayEnabled = enabled;
    this.syncSway(was);
  }

  /** Sway and camera move share one base pose: taken when the first starts, given back when the last stops. */
  private syncSway(was: boolean) {
    if (this.swaying === was) return;
    if (!was) {
      // Çapa ve taban aynı yerden kurulur (rebaseSway ikisini birden yazar).
      this.rebaseSway();
    } else {
      if (this.swayStartPos && this.swayStartTarget) {
        this.camera.position.copy(this.swayStartPos);
        this.controls.target.copy(this.swayStartTarget);
        this.controls.update();
      }
      this.swayStartPos = null;
      this.swayStartTarget = null;
      this.swayBasePos = null;
      this.swayBaseTarget = null;
    }
  }

  private setPostPassEnabled(enabled: boolean) {
    if (enabled === this.postPassEnabled) return;
    this.postPassEnabled = enabled;
    const index = this.composer.passes.indexOf(this.grainPass);
    if (enabled && index === -1) {
      // addPass zincirin SONUNA ekler. Zeynep'in feedback/chroma/neon pass'leri
      // geldiÄŸinde grain kapatÄ±lÄ±p aÃ§Ä±lÄ±nca sÄ±ranÄ±n sonuna dÃ¼ÅŸerdi; kapatÄ±rken
      // not edilen yere geri konuyor.
      this.composer.insertPass(this.grainPass, this.grainPassIndex);
    } else if (!enabled && index !== -1) {
      this.grainPassIndex = index;
      this.composer.removePass(this.grainPass);
    }
  }

  /** SimÃ¼lasyon uniform'larÄ± â€” UI/ayar iÃ§in (yay, sÃ¶nÃ¼m, fare kuvveti). */
  get simUniforms(): SimulationUniforms & Record<string, THREE.IUniform> {
    return this.simulation.uniforms as SimulationUniforms & Record<string, THREE.IUniform>;
  }

  /** Photo calibration survives internal resampling and mask toggles, until source replacement. */
  setMetricPhotoGeometry(geometry: MetricPhotoGeometry | null) {
    if (!geometry?.captureCamera) this.configurePhotoCamera(null);
    this.metricPhotoGeometry = this.videoTexture ? null : geometry;
  }

  /** Layer maps use full-source UVs, so an active layer edit samples the full frame. */
  private get layerEdit() {
    return this.layerGap > 0 || this.layerVisible.x !== 1 || this.layerVisible.y !== 1 || this.layerVisible.z !== 1;
  }

  /** What the particle surface of this video depth frame depends on; null for photos. */
  videoSurfaceInput(data: Float32Array, width: number, height: number,
    mask: { data: Float32Array; width: number; height: number } | null, relief: boolean,
    flowConfidence: Float32Array | null | undefined, face: YuzRolyefi | null): VideoSurfaceInput | null {
    if (!this.videoTexture) return null;
    // Cloud aspect from the source video, not from the depth grid: prepared and live depth use
    // different grids and the cloud width pumped at every change (F7).
    // The texture may hold one decoded picture (pinPicture), so the size comes from the element.
    const source = this.videoElement ?? this.videoTexture.image as HTMLVideoElement | undefined;
    const aspect = source?.videoWidth && source.videoHeight ? source.videoWidth / source.videoHeight : width / height;
    const fullScene = !this.objectSeparation;
    return {
      data, width, height, mask, relief, face, fullScene, aspect,
      flowConfidence: flowConfidence ?? null,
      fullWindow: this.layerEdit || this.trackedShell,
      depthRatio: this.videoDerinlikOrani,
      edgeCleanup: this.videoEdgeCleanupStrength,
      windowPad: this.trackVideoFrame && this.realtimeVideoPlaying() && this.objectSeparation ? 0.125 : undefined,
      // An active layer edit samples in setDepth, after its layers are known.
      grid: this.layerEdit ? 0 : this.videoGrid,
      worldHeight: POINTS_WORLD_HEIGHT, depthRange: POINTS_DEPTH_RANGE,
      curvature: VOLUME_CURVATURE, cameraDistance: DEFAULT_CAMERA_DISTANCE,
    };
  }

  /** Particle grid side of a video depth frame: playing splats use a quarter of the points, and a
   * playing solid surface has its own mesh and no particles. */
  private get videoGrid() {
    if (this.videoElement?.paused !== false) return POSITION_TEXTURE_SIZE;
    if (this.splatObject && (this.renderModeName === 'splat' || (this.renderModeName === 'crystal' && this.crystalSplatMaterial)))
      return POSITION_TEXTURE_SIZE / 2;
    return this.renderModeName === 'solid' && (this.trackedShell || !this.objectSeparation) ? 0 : POSITION_TEXTURE_SIZE;
  }

  /** The solid surface that the presented mask clips in the shader. */
  private get trackedShell() {
    return this.renderModeName === 'solid' && !!this.videoTexture
      && this.objectSeparation && !!this.trackVideoFrame && this.realtimeVideoPlaying();
  }

  get videoSurfaceState(): VideoSurfaceState {
    return { window: this.videoSamplingWindow, faceSpan: this.videoYuzSpan };
  }

  /** Depth sÃ¶zleÅŸmesi: R32F, 0=uzak/1=yakÄ±n, satÄ±r 0 = Ã¼st. Flip yalnÄ±zca burada. */
  setDepth(
    data: Float32Array,
    width: number,
    height: number,
    foregroundMask?: Float32Array,
    maskWidth?: number,
    maskHeight?: number,
    videoFrame?: { data: Uint8ClampedArray; width: number; height: number },
    videoFlowConfidence?: Float32Array,
    /** Photo only: model confidence before dilation, maskWidth x maskHeight. Follows `foregroundMask` exactly. */
    colorConfidence?: Float32Array,
    /** Video only: the surface of exactly these inputs, computed while the picture was not on screen yet. */
    prepared?: PreparedSurface | null,
  ) {
    if (this.videoTexture) this.metricPhotoGeometry = null;
    const surfaceInput = this.videoSurfaceInput(data, width, height,
      foregroundMask && maskWidth && maskHeight ? { data: foregroundMask, width: maskWidth, height: maskHeight } : null,
      !!videoFrame, videoFlowConfidence, this.yuzRolyefi);
    // Playing splats never upload a particle home texture.
    const compact = !!surfaceInput && this.videoGrid === POSITION_TEXTURE_SIZE / 2;
    const meshOnly = !!surfaceInput && this.videoGrid === 0;
    if (compact) this.videoSplatHome ??= new Float32Array(POSITION_TEXTURE_SIZE ** 2);
    else this.videoSplatHome = undefined;
    const surfaceTarget = this.videoSplatHome ?? this.homeTexture.image.data as Float32Array;
    const ready = surfaceInput && prepared && sameSurfaceInput(prepared.input, surfaceInput);
    const surface = ready ? prepared.surface : surfaceInput && computeVideoSurface(surfaceInput,
      { window: this.videoSamplingWindow, faceSpan: this.videoYuzSpan }, surfaceTarget);
    if (surfaceInput) videoStats[ready ? 'surfacesReady' : 'surfacesInline']++;
    // Nesne maskesi (segmentation.ts) depth ile aynÄ± boyutta deÄŸilse (letterbox
    // yuvarlama farklarÄ±) depth boyutuna yeniden Ã¶rneklenir â€” siluet AND koÅŸulu
    // piksel-piksel hizalÄ± yÃ¼rÃ¼sÃ¼n.
    let mask = surface?.mask;
    if (!surface && foregroundMask && maskWidth && maskHeight) {
      mask =
        maskWidth === width && maskHeight === height
          ? foregroundMask
          : resampleBilinear(foregroundMask, maskWidth, maskHeight, width, height);
      // GÃœN E (bulgu 2): Ä°KÄ°NCÄ° DÄ°LASYON KALDIRILDI.
      //
      // Maske burada bir kez daha dilate ediliyordu: yarÄ±Ã§ap
      // round(MASK_DILATE_RADIUS Ã— maskWidth/width) = round(4 Ã— 1024/518) = 8 px
      // (depth uzayÄ±nda). Ama segmentation.ts maskeyi KENDÄ° Ã§Ã¶zÃ¼nÃ¼rlÃ¼ÄŸÃ¼nde
      // (1024Â²) zaten 4 px dilate + tÃ¼y uygulayarak dÃ¶ndÃ¼rÃ¼yor
      // (segmentation.ts, dilateAndFeatherMask Ã§aÄŸrÄ±sÄ±) â€” iki aÅŸama birbirinden
      // habersizdi ve etkileri Ã‡ARPIÅžIYORDU.
      //
      // ÃœstÃ¼ne, Ã¶lÃ§ek Ã§arpanÄ± TERS yÃ¶ndeydi: 1024 â†’ 518 kÃ¼Ã§Ã¼ltmenin yumuÅŸattÄ±ÄŸÄ±
      // bandÄ± telafi etmek iÃ§in yarÄ±Ã§apÄ±n Ã–LÃ‡EÄžE BÃ–LÃœNMESÄ° gerekirdi (4/1.98 â‰ˆ 2),
      // Ã‡ARPILMASI deÄŸil (4Ã—1.98 = 8).
      //
      // Ã–lÃ§Ã¼m (2026-08-14, gerÃ§ek fonksiyonlar, kolâ€“gÃ¶vde boÅŸluklu sentetik Ã¶zne):
      // ham alana gÃ¶re Ã§ift dilasyon +%23.9, yalnÄ±z bu ikinci geÃ§iÅŸ +%19.7,
      // yalnÄ±z segmentation'daki geÃ§iÅŸ +%6.2. 14 px'lik kolâ€“gÃ¶vde boÅŸluÄŸu Ã§ift
      // dilasyonda tamamen doluyordu (topaklaÅŸma).
      //
      // Bilinear kÃ¼Ã§Ã¼ltme 0.5 izÃ§izgisini yarÄ±m hedef pikselden fazla kaydÄ±rmaz;
      // segmentation'daki 4 px (â‰ˆ 2 px depth uzayÄ±nda) bunu zaten fazlasÄ±yla
      // karÅŸÄ±lar. AyrÄ±ca scripts/verify-curtain.mjs (tek gerÃ§ek fotoÄŸraf testi)
      // bu ikinci geÃ§iÅŸi HÄ°Ã‡ Ã§alÄ±ÅŸtÄ±rmÄ±yordu â€” Ã¼retim yolu ile test edilen yol
      // ayrÄ±ÅŸmÄ±ÅŸtÄ±; kaldÄ±rÄ±nca ikisi birebir aynÄ± hesabÄ± yapÄ±yor.
    }
    // GÃ¼n B: renk grid'inin remap'i konum grid'ininkiyle birebir aynÄ± olmalÄ±
    // (mask-aware); setPhoto sonradan gelirse buraya yazÄ±lan maske kullanÄ±lÄ±r.
    this.lastFgMask = mask ?? null;
    // Colour confidence: same resample as the mask; kept even while separation is off so a later
    // toggle can use it, but only applied for photo + separation + mask (see crop / setPhoto).
    const colorMask = !this.videoTexture && mask && colorConfidence && maskWidth && maskHeight
      && colorConfidence.length === maskWidth * maskHeight
      ? (maskWidth === width && maskHeight === height
        ? colorConfidence : resampleBilinear(colorConfidence, maskWidth, maskHeight, width, height))
      : undefined;
    this.lastColorMask = colorMask ?? null;
    if (!this.videoTexture && this.photoData) this.updatePhotoBackdrop(data, width, height, mask);
    const current = this.currentDepthTexture;
    // CanlÄ± kamera saniyede ~10 kez Ã§aÄŸÄ±rÄ±r; boyut aynÄ±ysa texture'Ä± yeniden
    // ayÄ±rmak yerine yerinde gÃ¼ncelle (GPU tahsisi/dispose Ã§Ã¶pÃ¼ olmasÄ±n).
    if (current && current.image.width === width && current.image.height === height) {
      (current.image.data as Float32Array).set(data);
      current.needsUpdate = true;
    } else {
      current?.dispose();
      this.currentDepthTexture = createDepthTexture(data, width, height);
    }
    // Home'u depth'ten doldur. Tohumlama YALNIZCA ilk seferde: canlÄ± kamera
    // saniyede ~10 kez setDepth Ã§aÄŸÄ±rÄ±r, her seferinde tohumlanÄ±rsa konumlar
    // sÄ±fÄ±rlanÄ±r ve fareyle yapÄ±lan deformasyon sÃ¼rekli silinir.
    // GÃœN 6 (madde 4): video/kamera kaynaÄŸÄ±nda (dynamicHome) home %80 yeni
    // %20 eski ile yazÄ±lÄ±r â€” parÃ§acÄ±k ataleti korunur, titreme sÃ¶ner.
    // Bulut en-boyu KAYNAK videodan: hazır derinlik 266x154 (1.727), canlı V2
    // başka bir ızgara; derinlik boyutundan alınınca bulut genişliği her
    // geçişte "pompalıyordu" (inceleme F7).
    const sourceAspect = surfaceInput?.aspect ?? width / height;
    const videoWorldHeight = this.videoTexture ? POINTS_WORLD_HEIGHT : undefined;
    const fullVideoScene = !!this.videoTexture && !this.objectSeparation;
    // Keep the previous depth frame's silhouette out of the moving mesh. The
    // fragment shader clips a complete surface against the presented mask.
    const trackedShell = this.trackedShell;
    if (trackedShell && mask) {
      if (this.videoShellMask?.image.width !== width || this.videoShellMask.image.height !== height) {
        this.videoShellMask?.dispose();
        this.videoShellMask = createDepthTexture(mask.slice(), width, height);
      } else {
        (this.videoShellMask.image.data as Float32Array).set(mask);
        this.videoShellMask.needsUpdate = true;
      }
    } else if (this.videoShellMask) {
      this.videoShellMask.dispose();
      this.videoShellMask = undefined;
    }
    if (this.videoTexture) {
      this.videoSamplingWindow = surface!.state.window;
      this.videoYuzSpan = surface!.state.faceSpan;
      this.videoWorldHeight = POINTS_WORLD_HEIGHT;
      this.videoAspect = sourceAspect;
      if (this.pictureFill) this.updatePhotoCameraLens();
      if (videoFrame) this.measureVideoEnergy(videoFrame.data);
      if (this.renderModes) this.pushSharedUniformsAll();
    }
    // NESNE AYIRMA (yoğunluk): grid bütçesi (384×384, sabit) AÇIKKEN bile
    // tüm kareyi kaplıyordu — özne kare alanının küçük bir kısmıysa (ör.
    // büst ~%19) bütçenin çoğu, çizilmeyen (splatOpacityGate/shader ile
    // atılan) arka plana gidiyordu. applySeparationCrop girdiyi özne
    // bbox'ına (+ pay) kırpar; sampleVolumePositions/sampleImageGrid/
    // sampleAoGrid'e HİÇ dokunmaz (importanceSampling hâlâ kapalı — bkz.
    // aşağıdaki not), yalnızca hangi piksel bölgesini örnekledikleri
    // küçülür. Video/kamerada uygulanmaz (pahalı bileşen analizini 10
    // fps'te tekrarlamamak için) — yalnızca fotoğraf, `!this.videoTexture`.
    const fullPhotoScene = !this.videoTexture && !!this.photoData && !this.objectSeparation;
    // Ayırma kapalı: tüm kare sabit ölçekle çizilir, gerilmiş özne öne fırlardı → germesiz derinlik.
    const sahne = fullPhotoScene && this.sahneDerinligi?.length === data.length ? this.sahneDerinligi : null;
    // The separated subject ends at the mask: pixels blurred along its outline belong to it, not behind it.
    const yuz = this.yuzRolyefi?.agirlik.length === data.length ? yuzAgirligi(this.yuzRolyefi) : undefined;
    const ozneDerinligi = this.photoData && !this.videoTexture && this.objectSeparation && !this.metricPhotoGeometry && mask && colorMask
      ? settleContour(data, mask, width, height, MASK_DILATE_RADIUS, yuz) : data;
    const crop = applySeparationCrop(
      {
        depth: sahne ?? ozneDerinligi,
        depthWidth: width,
        depthHeight: height,
        mask: fullPhotoScene || fullVideoScene ? undefined : mask,
        colorMask: this.objectSeparation ? colorMask : undefined,
        rgb: this.photoData ?? undefined,
        rgbWidth: this.photoData ? this.photoWidth : undefined,
        rgbHeight: this.photoData ? this.photoHeight : undefined,
      },
      !this.videoTexture && this.objectSeparation,
    );
    // Metrik yolda yüz rölyefi metrik derinliğe işlenir (aşağıdaki görüntü-derinliği yolu yerine).
    const metric = this.metricPhotoGeometry && this.yuzRolyefi && this.metricPhotoGeometry.width === width
      && this.metricPhotoGeometry.height === height
      ? yuzler(this.yuzRolyefi).reduce(metrikYuzRolyefi, this.metricPhotoGeometry) : this.metricPhotoGeometry;
    const metricCropRect = metric && (crop.depthWidth !== width || crop.depthHeight !== height) && mask
      ? computeMaskCropRect(mask, width, height) : null;
    const metricProjection = metric && metric.width === width && metric.height === height
      ? createMetricPhotoProjection(metricCropRect ? cropMetricPhotoGeometry(metric, metricCropRect) : metric, crop.depth, crop.mask, fullPhotoScene)
      : null;
    this.configurePhotoCamera(metricProjection && metric?.captureCamera && !this.videoTexture
      ? { projection: metricProjection, geometry: metricCropRect ? cropMetricPhotoGeometry(metric, metricCropRect) : metric } : null);
    // Keep the cached source intact for toggles and calibrated camera paths.
    const fullScene = fullVideoScene || (fullPhotoScene && !metricProjection);
    if (surface) crop.depth = surface.depth;
    else if (fullScene) {
      crop.depth = sceneRelief(crop.depth);
      // Before the face relief, which keeps its own proportions at the depth found here.
      if (fullPhotoScene && mask) crop.depth = bodyProportions(crop.depth, width, height, colorMask ?? mask, this.yuzRolyefi);
    }
    // Separated photo: the thickness the same person has in the whole scene, where the silhouette guesses too little.
    let ozneKalinligi: number | undefined;
    if (this.photoData && !this.videoTexture && this.objectSeparation && !metricProjection && mask && crop.mask
      && this.yuzRolyefi?.eksen && this.sahneDerinligi?.length === data.length) {
      const subject = colorMask ?? mask;
      const tahmin = subjectZSpan(crop.depth, crop.depthWidth, crop.depthHeight, crop.mask, POINTS_WORLD_HEIGHT / 2, POINTS_DEPTH_RANGE);
      const olculen = separatedSpan(tahmin, ozneDerinligi,
        bodyProportions(sceneRelief(this.sahneDerinligi), width, height, subject, this.yuzRolyefi),
        height, crop.depthHeight, subject, this.yuzRolyefi);
      if (olculen > tahmin) ozneKalinligi = olculen;
    }
    // YÜZ RÖLYEFİ (yalnız fotoğraf): kırpmadan SONRA, örneklemeden ÖNCE derinliğe işlenir —
    // konum, renk ve kabuk aynı derinliği görür. Ölçek motorun kendi dünya eşlemesinden:
    // 1 derinlik birimi = zSpan dünya = zSpan·kırpımYüksekliği/(2·halfH) piksel.
    const rolyefler = (this.yuzRolyefi ? yuzler(this.yuzRolyefi) : []).filter((r) => r.rel.length === width * height);
    // Yüz rölyefi fiziksel şekli verir; kenar dökümü orada ikinci kez geriye bükmesin (sampler.ts).
    let yuzKorumasi = surface?.fillGuard;
    this.portraitDelta?.dispose();
    this.portraitDelta = undefined;
    if (!surface && rolyefler.length && !metricProjection) {
      const rect = crop.depthWidth !== width || crop.depthHeight !== height
        ? (mask ? computeMaskCropRect(mask, width, height) : null) : null;
      const kes = (a: Float32Array) => (rect ? cropChannels(a, width, height, 1, rect).data : a);
      const halfH = POINTS_WORLD_HEIGHT / 2;
      const guard = kes(yuzAgirligi(this.yuzRolyefi!));
      if (guard.length === crop.depthWidth * crop.depthHeight) yuzKorumasi = guard;
      let portrait: Float32Array | null = null;
      for (const r0 of rolyefler) {
        const rol: YuzRolyefi = {
          otomatikGuc: r0.otomatikGuc, sacPayi: r0.sacPayi,
          rel: kes(r0.rel), agirlik: kes(r0.agirlik),
          ...(r0.ust && r0.ustAgirlik ? { ust: kes(r0.ust), ustAgirlik: kes(r0.ustAgirlik) } : {}),
          ...(r0.duzlem ? { duzlem: kes(r0.duzlem) } : {}),
        };
        if (rol.rel.length !== crop.depthWidth * crop.depthHeight) continue;
        const zSpan = fullScene ? POINTS_DEPTH_RANGE
          : ozneKalinligi ?? subjectZSpan(crop.depth, crop.depthWidth, crop.depthHeight, crop.mask ?? null, halfH, POINTS_DEPTH_RANGE);
        crop.depth = yuzRolyefiUygula(crop.depth, crop.depthWidth, crop.depthHeight, rol, (zSpan * crop.depthHeight) / (2 * halfH));
        if (fullPhotoScene && rol.otomatikGuc !== undefined) {
          // The subject's contact with the floor is measured once, from the main face.
          const delta = portraitCorrection(crop.depth,crop.depthWidth,crop.depthHeight,rol,DEFAULT_CAMERA_DISTANCE,portrait ? null : mask);
          if (portrait && delta) for (let i = 0; i < delta.length; i++) portrait[i] = portrait[i] * (1 - rol.agirlik[i]) + delta[i];
          else portrait ??= delta;
        }
      }
      if (portrait) {
        const n = POSITION_TEXTURE_SIZE;
        this.portraitDelta = createDepthTexture(resampleBilinear(portrait,crop.depthWidth,crop.depthHeight,n,n),n,n);
      }
    }
    this.layerInput = { depth: crop.depth, width: crop.depthWidth, height: crop.depthHeight, mask: crop.mask };
    // Canlı videoda varsayılan yola katman hesabı eklenmez.
    if (!this.videoTexture || this.layerGap > 0 || this.layerVisible.x!==1 || this.layerVisible.y!==1 || this.layerVisible.z!==1)
      this.updateLayers();
    const cropDensity = (width * height) / (crop.depthWidth * crop.depthHeight);
    if (cropDensity !== this.neonCropDensity) {
      this.neonCropDensity = cropDensity;
      if (this.renderModes) this.pushSharedUniformsAll();
    }
    const photoProjection = metricProjection ?? (fullPhotoScene
      ? createFullPhotoProjection(crop.depth, crop.depthWidth, crop.depthHeight, POINTS_WORLD_HEIGHT, POINTS_DEPTH_RANGE,
        undefined, undefined, true)
      : null);
    if (surface?.positions) {
      if (surface.positions !== surfaceTarget) surfaceTarget.set(surface.positions);
      if (!compact) this.homeTexture.needsUpdate = true;
    } else if (!meshOnly) fillPositionsFromDepth(this.homeTexture, crop.depth, crop.depthWidth, crop.depthHeight, {
      videoSplatTarget: this.videoSplatHome,
      layers: this.layers ?? undefined,
      layerGap: this.layerGap,
      metricProjection: photoProjection,
      // Bypass the portrait silhouette, edge roll and background dimming.
      // The point shader performs perspective correction exactly once.
      fullFrame: fullVideoScene
        ? { cameraDistance: DEFAULT_CAMERA_DISTANCE, aspect: sourceAspect, projectInShader: true }
        : undefined,
      foregroundMask: crop.mask,
      blend: photoProjection || this.videoTexture ? 1 : this.dynamicHome ? 0.8 : 1,
      // No importance remap for photos either: it bends only the sampling
      // coordinate while world xy stays on the grid, which magnified the
      // subject in x/y but not z (flat, wide bust). Photo color fills and
      // the shell mesh below use the same off default, so they stay aligned.
      importanceSampling: false,
      referenceVideo: this.videoTexture ? { aspect: sourceAspect, depthRatio: this.videoDerinlikOrani } : undefined,
      samplingWindow: this.videoTexture ? this.videoSamplingWindow : undefined,
      videoEdgeCleanup: this.videoTexture ? this.videoEdgeCleanupStrength : 0,
      videoFlowConfidence: this.videoTexture ? videoFlowConfidence : undefined,
      videoGuideMask: this.videoTexture && !fullVideoScene && foregroundMask && maskWidth && maskHeight
        ? { data: foregroundMask, width: maskWidth, height: maskHeight } : undefined,
      worldHeight: videoWorldHeight,
      photoEdgeCull: !this.videoTexture,
      edgeFillGuard: yuzKorumasi,
      localEdgeFill: true,
      zSpan: ozneKalinligi,
    });
    // TUR 11: fotoÄŸraf yÃ¼klÃ¼yse parÃ§acÄ±k renklerini de aynÄ± grid/remap ile
    // doldur (setPhoto'dan Ã¶nce setDepth gelirse texture boÅŸ kalÄ±r â€” renkler
    // sonraki setDepth'te yazÄ±lÄ±r).
if (this.photoData) {
      fillImageColorTexture(
        this.imageColorTexture!,
        crop.rgb ?? this.photoData,
        crop.rgbWidth ?? this.photoWidth,
        crop.rgbHeight ?? this.photoHeight,
        crop.depth,
        crop.depthWidth,
        crop.depthHeight,
        { foregroundMask: crop.mask, foregroundColorMask: crop.colorMask },
      );
      this.measurePhotoEnergy(crop.depthWidth / crop.depthHeight);
      if (this.renderModes) this.pushSharedUniformsAll();
      // GÜN B ('solid' modu, fotoğraf-only): depth değiştiğinde kabuk mesh'i
      // yeniden kur — aynı siluet + remap + z formülleri (parçacık yüzeyi
      // hizası). Video/kamera yolu setPhoto çağırmaz → bu blok yalnızca
      // fotoğrafta çalışır, video yolunda mesh güncellenmez (ucuz kalır).
      // Aynı kırpma (crop) burada da uygulanır — mesh, parçacık bulutuyla
      // aynı bbox'ı görmezse 'solid' modunda yüzey hizası kayar.
      const shellProjection = fullScene
        ? createFullPhotoProjection(crop.depth, crop.depthWidth, crop.depthHeight, POINTS_WORLD_HEIGHT,
          POINTS_DEPTH_RANGE, sourceAspect, DEFAULT_CAMERA_DISTANCE, fullPhotoScene)
        : photoProjection;
      // Same rule as video: a cell across a depth step continues the surface behind it instead of leaving a hole.
      const shellData = shellProjection ? buildMetricPhotoShell(shellProjection, fullScene ? PHOTO_SHELL_GRID : undefined,
        fullScene ? { cameraDistance: DEFAULT_CAMERA_DISTANCE, near: false, steepOnly: true } : undefined) : buildShellMesh(crop.depth, crop.depthWidth, crop.depthHeight, {
          // Ayırma KAPALIYKEN kabuk maskeyle kesilmez ("tüm sahne"); toggle setDepth'i yeniden çağırır.
          foregroundMask: kabukMaskesi(crop.mask, this.objectSeparation),
          edgeFillGuard: yuzKorumasi,
          localEdgeFill: true,
          splitSteps: true,
          zSpan: ozneKalinligi,
          layers: this.layers ?? undefined,
          layerGap: this.layerGap,
        });
      if (!shellProjection && shellData && this.photoRayDistance) {
        const p = shellData.positions;
        for (let i = 0; i < p.length; i += 3) {
          const ray = 1 - p[i + 2] / this.photoRayDistance;
          p[i] *= ray;
          p[i + 1] *= ray;
        }
      }
      if (photoProjection && shellData && this.layers && this.layerGap) {
        applyShellLayerGap(shellData.positions, shellData.uvs, this.layers, this.layerGap);
        shellData.indices = layerShellIndices(shellData.indices, shellData.uvs, this.layers);
      }
      this.setShellGeometry(shellData);
      this.clearHiddenSurface();
      if (fullPhotoScene && !metricProjection && !this.layerGap) this.hiddenInput = {
        depth: crop.depth, width: crop.depthWidth, height: crop.depthHeight, mask,
        rgb: this.photoData, rgbWidth: this.photoWidth, rgbHeight: this.photoHeight,
        worldHeight: POINTS_WORLD_HEIGHT, depthRange: POINTS_DEPTH_RANGE, aspect: sourceAspect,
        cameraDistance: DEFAULT_CAMERA_DISTANCE,
      };
    }
    // Keep captured RGBA at its native resolution. Both live and paired
    // sources use identical source UVs, with bilinear filtering on the GPU.
    if (this.videoTexture && videoFrame) {
      const { width: w, height: h, data: rgba } = videoFrame;
      const cached = this.imageColorTexture;
      if (!cached?.userData.fullVideoFrame || cached.image.width !== w || cached.image.height !== h) {
        cached?.dispose();
        const texture = new THREE.DataTexture(new Uint8Array(w*h*4), w, h);
        texture.flipY = true;
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.minFilter = texture.magFilter = THREE.LinearFilter;
        texture.userData.fullVideoFrame = true;
        this.imageColorTexture = texture;
        this.pushSharedUniformsAll();
      }
      (this.imageColorTexture!.image.data as Uint8Array).set(rgba);
      this.imageColorTexture!.needsUpdate = true;
    }
    if (this.videoTexture && Engine.usesShellMesh(this.renderModeName)
      && !(this.renderModeName === 'crystal' && this.splatObject?.ready)) {
      const shell = fullVideoScene || trackedShell
        ? buildMetricPhotoShell(createFullPhotoProjection(trackedShell && mask ? subjectDepth(crop.depth, mask) : crop.depth, width, height, POINTS_WORLD_HEIGHT,
          POINTS_DEPTH_RANGE, sourceAspect, DEFAULT_CAMERA_DISTANCE), 96,
          // The mask cuts the tracked subject in the shader, so there the cell continues the subject.
          { cameraDistance: DEFAULT_CAMERA_DISTANCE, near: trackedShell && !!mask })
        : buildShellMesh(data, width, height, {
        gridSize: 96, depthScale: 1, importanceSampling: false,
        foregroundMask: kabukMaskesi(mask, this.objectSeparation), referenceVideo: { aspect: sourceAspect, depthRatio: this.videoDerinlikOrani },
        samplingWindow: this.videoSamplingWindow, localEdgeFill: true,
        layers: this.layers ?? undefined, layerGap: this.layerGap,
      });
      if (shell && (fullVideoScene || trackedShell) && this.layers && this.layerGap) {
        applyShellLayerGap(shell.positions, shell.uvs, this.layers, this.layerGap);
        shell.indices = layerShellIndices(shell.indices, shell.uvs, this.layers);
      }
      this.setShellGeometry(shell);
    }
    // Compact video splats feed the bridge directly. Mode changes resample
    // the accepted frame before rendering particles again.
    if (!compact && !meshOnly) {
      if (!this.videoTexture && this.seeded) this.simulation.setHome(this.homeTexture);
      else {
        this.simulation.seedFrom(this.homeTexture);
        this.seeded = true;
      }
    }
    if (this.layerTexture) this.pushSharedUniformsAll();
    // SPLAT köprüsü: GaussianBuffer home + renk grid'inden türer, ikisi de
    // yukarıda tazelendi. Splat modu kayıtlı değilse (splatObject null) bu
    // çağrı bedavadır.
    if (this.videoTexture && this.renderModeName !== 'splat' && this.renderModeName !== 'crystal') {
      this.gaussiansDirty = true;
    } else {
      this.refreshGaussians();
    }
  }

/** Renderers read the normalized R32F depth map through this contract. */
  get depthTexture(): THREE.DataTexture | null {
    return this.currentDepthTexture;
  }

  /** Subject of a photo in picture space; null for video, without a mask, and while separation fits the grid to it. */
  get photoSubjectMask(): { data: Float32Array; width: number; height: number } | null {
    const image = this.currentDepthTexture?.image, data = this.lastFgMask;
    return image && data && this.photoData && !this.videoTexture && !this.objectSeparation ? { data, width: image.width, height: image.height } : null;
  }

  /** Last object mask in depth space (resampled + dilated) - diagnostic overlay. */
  get foregroundMask(): Float32Array | null {
    return this.lastFgMask;
  }

  /**
   * FotoÄŸrafÄ± (orijinal RGB) parÃ§acÄ±k renklerine baÄŸlar (Tur 11 â€” gÃ¶rev 1).
   * `setDepth`'ten Ã–NCE Ã§aÄŸrÄ±lÄ±r: pikseller CPU'da saklanÄ±r (renk grid'i
   * depth gelince aynÄ± remap ile doldurulur), RGBA8 grid texture'Ä±
   * uImageTexture olarak tÃ¼m kayÄ±tlÄ± render material'larÄ±na iÅŸlenir.
   * Tur 12 (ÅŸikayet 1): eski fotoÄŸraf grid'i Ã¶nce dispose edilir â€” yeni
   * gÃ¶rsel yÃ¼klendiÄŸinde GPU'da eski renk Ã¶nbelleÄŸi kalmaz.
   * Kamera/video yolu setPhoto Ã§aÄŸÄ±rmaz â†’ video dokusu yoksa uHasImage = 0,
   * shader'lar varsayÄ±lan derinlik rampasÄ±na dÃ¼ÅŸer.
   */
  /** Bir sonraki setDepth'ten önce verilir; boyutu derinlikle uyuşmazsa yok sayılır. setPhoto temizler. */
  /** Video: gövde baskın kare için daha derin oran (App kategoriye göre verir); undefined = referans. */
  setVideoDerinlikOrani(oran: number | undefined) {
    if (this.videoDerinlikOrani === oran) return;
    this.videoDerinlikOrani = oran;
  }

  setSahneDerinligi(data: Float32Array | null) {
    this.sahneDerinligi = data;
  }

  setPhoto(source: HTMLCanvasElement | HTMLImageElement) {
    this.gaussianSource = 'point-cloud';
    this.sahneDerinligi = null;
    // Tur 12: eski renk Ã¶nbelleÄŸi tamamen temizlenir (hayalet yok).
    this.releasePhoto();
    const fullWidth = source instanceof HTMLCanvasElement ? source.width : source.naturalWidth;
    const fullHeight = source instanceof HTMLCanvasElement ? source.height : source.naturalHeight;
    const fit = Math.min(1, PHOTO_DATA_EDGE / Math.max(fullWidth, fullHeight));
    const width = Math.max(1, Math.round(fullWidth * fit));
    const height = Math.max(1, Math.round(fullHeight * fit));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    drawReduced(ctx, source, fullWidth, fullHeight, width, height);
    const px = ctx.getImageData(0, 0, width, height).data;
    const rgb = new Float32Array(width * height * 3);
    for (let i = 0, k = 0; i < px.length; i += 4, k += 3) {
      rgb[k] = px[i] / 255;
      rgb[k + 1] = px[i + 1] / 255;
      rgb[k + 2] = px[i + 2] / 255;
    }
    this.photoData = rgb;
    // Full-scene UVs are source UVs. Keep one bounded, mipmapped colour surface for the
    // photo shell and for tilted views, independent of the 512² geometry grid.
    if (Math.max(width, height) > 512 && width * height > 0) {
      const scale = Math.min(1, PHOTO_DETAIL_EDGE / Math.max(width, height));
      if (scale < 1) {
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        drawReduced(ctx, source, fullWidth, fullHeight, canvas.width, canvas.height);
      }
      this.photoDetail = new THREE.CanvasTexture(canvas);
      this.photoDetail.colorSpace = THREE.SRGBColorSpace;
      this.photoDetail.anisotropy = 4;
    }
    this.photoWidth = width;
    this.photoHeight = height;
    this.imageColorTexture = createImageColorTexture();
    // FotoÄŸraf daha Ã¶nce depth'le geldiyse (setDepth â†’ setPhoto sÄ±rasÄ±) renk
    // grid'ini hemen doldur; yoksa bir sonraki setDepth Ã¼stlenir.
    if (this.currentDepthTexture) {
      const depth = this.currentDepthTexture.image.data as Float32Array;
      fillImageColorTexture(
        this.imageColorTexture,
        rgb,
        width,
        height,
depth,
        this.currentDepthTexture.image.width,
        this.currentDepthTexture.image.height,
        { foregroundMask: this.objectSeparation ? this.lastFgMask ?? undefined : undefined,
          foregroundColorMask: this.objectSeparation && this.lastFgMask ? this.lastColorMask ?? undefined : undefined },
      );
      this.measurePhotoEnergy(this.currentDepthTexture.image.width / this.currentDepthTexture.image.height);
      this.updatePhotoBackdrop(
        depth,
        this.currentDepthTexture.image.width,
        this.currentDepthTexture.image.height,
        this.lastFgMask ?? undefined,
      );
    }
    // Ortak uniform'larÄ± tÃ¼m render modlarÄ±na iÅŸle (gelecekte takÄ±lacak
    // material'lar iÃ§in setPointsMaterial aynÄ± ÅŸeyi yapar).
    this.pushSharedUniformsAll();
    // Splat köprüsü: renk grid'i (gSplatC kaynağı) az önce doldu.
    this.refreshGaussians();
  }

  /** Read the actual sampled foreground once, never on the render/video loop. */
  /** Exposure of the additive video points, from one picture of the video. */
  measureVideoEnergy(rgba: ArrayLike<number>) {
    const p95 = linearP95(rgba);
    this.videoLinearP95 += (p95 - this.videoLinearP95) * (this.videoLinearP95 ? 0.25 : 1);
  }

  private measurePhotoEnergy(aspect: number) {
    const colors = this.imageColorTexture!.image.data as Uint8Array;
    const positions = this.homeTexture.image.data as Float32Array;
    const foreground = new Uint32Array(256);
    const all = new Uint32Array(256);
    let count = 0;
    for (let i = 0; i < colors.length; i += 4) {
      const bin = Math.max(colors[i], colors[i + 1], colors[i + 2]);
      all[bin]++;
      if (positions[i + 3] >= 0.5) {
        foreground[bin]++;
        count++;
      }
    }
    const histogram = count >= 64 ? foreground : all;
    const target = Math.ceil(0.95 * (count >= 64 ? count : colors.length / 4));
    let cumulative = 0;
    let bin = 0;
    while (bin < 255 && cumulative + histogram[bin] < target) cumulative += histogram[bin++];
    const srgb = bin / 255;
    this.photoLinearP95 = srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
    this.photoGridAspect = aspect;
    if (this.pictureFill) this.updatePhotoCameraLens();
  }

  /** Keep an inpainted, silhouette-only image behind the photo point cloud. */
  private updatePhotoBackdrop(
    depth: Float32Array,
    depthWidth: number,
    depthHeight: number,
    foregroundMask?: Float32Array,
  ) {
    // The disabled backdrop must not allocate a canvas, texture or mesh on every upload.
    if (!BACKDROP_GORUNUR || typeof document === 'undefined' || !this.photoData || !this.photoWidth || !this.photoHeight) return;
    const scale = Math.min(1, 1024 / Math.max(this.photoWidth, this.photoHeight));
    const width = Math.max(1, Math.round(this.photoWidth * scale));
    const height = Math.max(1, Math.round(this.photoHeight * scale));
    const mask = foregroundMask
      ? resampleBilinear(foregroundMask, depthWidth, depthHeight, width, height)
      : resampleBilinear(
        buildSilhouette(depth, depthWidth, depthHeight).alpha,
        depthWidth,
        depthHeight,
        width,
        height,
      );
    const rgb = new Float32Array(width * height * 3);
    for (let y = 0; y < height; y++) {
      const sy = Math.min(this.photoHeight - 1, Math.floor((y + 0.5) / scale));
      for (let x = 0; x < width; x++) {
        const sx = Math.min(this.photoWidth - 1, Math.floor((x + 0.5) / scale));
        const from = (sy * this.photoWidth + sx) * 3;
        const to = (y * width + x) * 3;
        rgb[to] = this.photoData[from];
        rgb[to + 1] = this.photoData[from + 1];
        rgb[to + 2] = this.photoData[from + 2];
      }
    }
    // Ayırma KAPALIYKEN maske kullanıcıya bir şey söylemiyor; ama maskeyle
    // kesilen (bulanık dolgulu) arka plan her fotoğrafta maske şeklinde delik
    // olarak görünüyordu, yanlış maskede (manzara) çok daha belirgin. Kapalıyken
    // fotoğrafın kesilmemiş hali kullanılır; eski davranış için BACKDROP_INPAINT.
    const filled = BACKDROP_INPAINT ? inpaintMaskedPhoto(rgb, width, height, mask) : rgb;
    if (!this.photoBackdropCanvas) this.photoBackdropCanvas = document.createElement('canvas');
    const canvas = this.photoBackdropCanvas;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      this.photoBackdropTexture?.dispose();
      this.photoBackdropTexture = null;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const image = ctx.createImageData(width, height);
    for (let i = 0; i < width * height; i++) {
      const m = BACKDROP_INPAINT ? THREE.MathUtils.clamp((mask[i] - 0.15) / 0.7, 0, 1) : 1;
      image.data[i * 4] = Math.round(filled[i * 3] * 255);
      image.data[i * 4 + 1] = Math.round(filled[i * 3 + 1] * 255);
      image.data[i * 4 + 2] = Math.round(filled[i * 3 + 2] * 255);
      // A faint full-frame base bridges small shifts; the inpainted subject
      // region is fully opaque so large disocclusion holes are actually filled.
      image.data[i * 4 + 3] = Math.round((0.28 + 0.72 * m) * 255);
    }
    ctx.putImageData(image, 0, 0);
    if (!this.photoBackdropTexture) {
      this.photoBackdropTexture = new THREE.CanvasTexture(canvas);
      this.photoBackdropTexture.colorSpace = THREE.SRGBColorSpace;
      this.photoBackdropTexture.minFilter = THREE.LinearFilter;
      this.photoBackdropTexture.magFilter = THREE.LinearFilter;
      this.photoBackdropTexture.generateMipmaps = false;
    } else {
      this.photoBackdropTexture.needsUpdate = true;
    }
    if (!this.photoBackdrop) {
      const material = new THREE.MeshBasicMaterial({
        map: this.photoBackdropTexture,
        transparent: true,
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false,
        toneMapped: true,
      });
      this.photoBackdrop = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
      this.photoBackdrop.position.z = -2.25;
      this.photoBackdrop.renderOrder = -1;
      this.photoBackdrop.frustumCulled = false;
      this.scene.add(this.photoBackdrop);
    } else {
      (this.photoBackdrop.material as THREE.MeshBasicMaterial).map = this.photoBackdropTexture;
      (this.photoBackdrop.material as THREE.MeshBasicMaterial).needsUpdate = true;
    }
    this.photoBackdrop.scale.set((width / height) * 2, 2, 1);
    this.photoBackdrop.visible = BACKDROP_GORUNUR && !this.objectSeparation && !this.flatVideoActive;
  }

  /** Konum texture'Ä± â€” artÄ±k simÃ¼lasyonun ping-pong RT texture'Ä±. */
  get positionTexture(): THREE.Texture {
    return this.simulation.positionTexture;
  }

  /** UI grain/vignette uniform'larÄ±na buradan yazar; render dÃ¶ngÃ¼sÃ¼ne dokunmaz. */
  get grainUniforms(): GrainPassUniforms & Record<string, THREE.IUniform> {
    return this.grainPass.uniforms as GrainPassUniforms & Record<string, THREE.IUniform>;
  }

  /** UI feedback uniform'larÄ±na buradan yazar; render dÃ¶ngÃ¼sÃ¼ne dokunmaz. */
  get feedbackUniforms(): FeedbackPassUniforms & Record<string, THREE.IUniform> {
    return this.feedbackPass.uniforms as FeedbackPassUniforms & Record<string, THREE.IUniform>;
  }

  /** UI chromatic uniform'larÄ±na buradan yazar; render dÃ¶ngÃ¼sÃ¼ne dokunmaz. */
  get chromaticUniforms(): ChromaticPassUniforms & Record<string, THREE.IUniform> {
    return this.chromaticPass.uniforms as ChromaticPassUniforms & Record<string, THREE.IUniform>;
  }

  /** UI bloom uniform'larÄ±na buradan yazar; kancasÄ± iÃ§ parametrelere senkronlar. */
  get bloomUniforms(): BloomPassUniforms & Record<string, THREE.IUniform> {
    return this.bloomPass.uniforms as BloomPassUniforms & Record<string, THREE.IUniform>;
  }

/** Global look kÃ¶prÃ¼sÃ¼ (exposure + fog) â€” output dÃ¼ÄŸÃ¼mÃ¼nÃ¼n kollarÄ±. */
  get lookUniforms(): LookUniforms & Record<string, THREE.IUniform> {
    return this.look as LookUniforms & Record<string, THREE.IUniform>;
  }

  get positionCount() {
    return POSITION_TEXTURE_SIZE * POSITION_TEXTURE_SIZE;
  }

  private setupMouse() {
    const dom = this.renderer.domElement;
    const sim = this.simulation;
    // Shift + left drag rolls the view around the canvas centre. Capture phase + stopImmediatePropagation
    // keeps OrbitControls (which would pan on Shift) out of this gesture.
    let rollPointer = -1, rollAngle = 0;
    const angleAt = (e: PointerEvent) => {
      const r = dom.getBoundingClientRect();
      return Math.atan2(r.top + r.height / 2 - e.clientY, e.clientX - (r.left + r.width / 2));
    };
    dom.addEventListener('pointerdown', (e) => {
      if (!e.shiftKey || e.button !== 0 || !this.controls.enabled) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      rollPointer = e.pointerId;
      rollAngle = angleAt(e);
      this.userInteracting = true;
      dom.setPointerCapture(e.pointerId);
    }, { capture: true });
    dom.addEventListener('pointermove', (e) => {
      if (e.pointerId !== rollPointer) return;
      const a = angleAt(e);
      // Rolling the camera one way turns the picture the other way: subtract so the scene follows the cursor.
      this.viewRoll -= Math.atan2(Math.sin(a - rollAngle), Math.cos(a - rollAngle));
      rollAngle = a;
    });
    const endRoll = (e: PointerEvent) => {
      if (e.pointerId !== rollPointer) return;
      rollPointer = -1;
      this.viewRoll = snapRoll(this.viewRoll);
      this.userInteracting = false;
      this.rebaseSway();
    };
    dom.addEventListener('pointerup', endRoll);
    dom.addEventListener('pointercancel', endRoll);
    dom.addEventListener('pointerenter', () => {
      sim.uniforms.uMouseActive.value = 1;
    });
    dom.addEventListener('pointerleave', () => {
      sim.uniforms.uMouseActive.value = 0; // canvas dÄ±ÅŸÄ± â†’ kuvvet yok
    });
    dom.addEventListener('pointermove', (e) => {
      // Ä°mleÃ§ sayfa yÃ¼klendiÄŸinde zaten canvas Ã¼zerindeyse pointerenter gelmez.
      sim.uniforms.uMouseActive.value = 1;
      const rect = dom.getBoundingClientRect();
      this.ndc.set(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1,
      );
      this.raycaster.setFromCamera(this.ndc, this.camera);
      if (this.raycaster.ray.intersectPlane(this.mousePlane, this.mouseWorld)) {
        sim.uniforms.uMouseWorld.value.set(this.mouseWorld.x, this.mouseWorld.y);
      }
    });
  }

  private countFps() {
    this.frameCount++;
    const now = performance.now();
    if (now - this.lastFpsSample >= 1000) {
      this.fps = Math.round((this.frameCount * 1000) / (now - this.lastFpsSample));
      this.frameCount = 0;
      this.lastFpsSample = now;
      // GÃœN 6 (opt): otomatik Ã§Ã¶zÃ¼nÃ¼rlÃ¼k uyarlamasÄ± â€” histerezisli geÃ§it.
      this.adaptResolution();
    }
  }

  /**
   * FPS'ye gÃ¶re pixel ratio'yu dÃ¼ÅŸÃ¼r/yÃ¼kselt. Histerezis: 30 altÄ± 1 sn Ã¼st
   * Ã¼ste gÃ¶rÃ¼lÃ¼rse dÃ¼ÅŸÃ¼r (384â†’256 = 2.25x daha az piksel); 45 Ã¼stÃ¼ 2 sn
   * sÃ¼rerse geri yÃ¼kselt. SalÄ±nÄ±mÄ± Ã¶nler, dÃ¼ÅŸÃ¼k + yÃ¼ksek DPR cihazlarda
   * video yolunu akÄ±cÄ± tutar.
   */
  private adaptResolution() {
    if (!this.adaptiveDpr) return;
    const maxDpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    if (this.fps > 0 && this.fps < 30) {
      this.lowFpsCount++;
      this.highFpsCount = 0;
      // Taban 1.0: altına inmek CSS pikselinin altında örneklemek demektir
      // (görünür bulanıklık). "Kaliteden ödün vermeden FPS" kuralı gereği
      // uyarlama yalnızca DPR > 1 fazlalığını geri alır.
      if (this.currentDpr > 1) {
        this.currentDpr = Math.max(1, this.currentDpr * 0.75);
        this.renderer.setPixelRatio(this.currentDpr);
        this.composer.setPixelRatio(this.currentDpr);
        this.resize(); // drawing buffer + composer + grain uResolution
        this.lowFpsCount = 0;
        console.log(`[engine] DPR ${this.renderer.getPixelRatio().toFixed(2)} â€” dÃ¼ÅŸÃ¼k FPS (${this.fps})`);
      }
    } else if (this.fps >= 45) {
      this.highFpsCount++;
      this.lowFpsCount = 0;
      if (this.highFpsCount >= 2 && this.currentDpr < maxDpr) {
        this.currentDpr = Math.min(maxDpr, this.currentDpr / 0.75);
        this.renderer.setPixelRatio(this.currentDpr);
        this.composer.setPixelRatio(this.currentDpr);
        this.resize();
        this.highFpsCount = 0;
        console.log(`[engine] DPR ${this.renderer.getPixelRatio().toFixed(2)} â€” toparlandÄ± (${this.fps})`);
      }
    }
    // Orta bölge (30..45): sayaçlar olduğu gibi kalır — salınım bastırılır.
  }

  /** Sway'in temel pozunu ŞİMDİKİ kamera pozuna çeker (enable anında ve
   *  manuel sürüklemenin BİTİMİNDE çağrılır) — sway her zaman "kullanıcının
   *  son bıraktığı yer"den devam eder, cameraHome'dan değil. */
  private rebaseSway() {
    if (!this.swaying) return;
    this.swayBasePos = this.camera.position.clone();
    this.swayBaseTarget = this.controls.target.clone();
    // GERİ DÖNÜŞ ÇAPASI DA TAZELENİR. Kapatınca kamera "sway açılmadan
    // önceki" poza döner; ama kullanıcı sway açıkken kadrajı elle
    // değiştirdiyse (sürükleme, sıfırla) dönülecek yer ARTIK ORASIDIR.
    // Çapa tazelenmezse kapatma, kullanıcının kendi çevirdiği kadrajı
    // sessizce atıp dakikalar önceki poza ışınlardı.
    this.swayStartPos = this.swayBasePos.clone();
    this.swayStartTarget = this.swayBaseTarget.clone();
    this.swayTime = 0;
  }

  /** `swayBasePos` etrafında küçük açılı yörünge (yaw + hafif pitch),
   *  hedefe göre küresel koordinatta — kamera her karede TABAN'dan yeniden
   *  hesaplanır (birikimli sürüklenme yok). dt saniye; kare hızından
   *  bağımsız (SIM_PARAMS'taki uDtScale felsefesiyle aynı). */
  private applySway(dt: number) {
    if (!this.swaying || (this.userInteracting && !this.clip) || !this.swayBasePos || !this.swayBaseTarget) return;
    if (!this.clip) {
      this.swayTime += dt;
      if (this.move && this.swayTime >= MOVE_SECONDS) { this.setCameraMove(null); return; }
    }
    const amp = THREE.MathUtils.degToRad(this.swayAmplitudeDeg);
    const { yaw, pitch, distance } = this.move
      ? cameraMove(this.move, this.swayTime / MOVE_SECONDS, this.swayAmplitudeDeg)
      : { yaw: Math.sin(this.swayTime * 0.6 * this.swaySpeed) * amp,
        pitch: Math.sin(this.swayTime * 0.37 * this.swaySpeed) * amp * 0.6, distance: 1 };
    const offset = this.swayBasePos.clone().sub(this.swayBaseTarget);
    const spherical = new THREE.Spherical().setFromVector3(offset);
    spherical.theta += yaw;
    spherical.phi = THREE.MathUtils.clamp(spherical.phi + pitch, 0.05, Math.PI - 0.05);
    spherical.radius *= distance;
    this.camera.position.copy(this.swayBaseTarget).add(new THREE.Vector3().setFromSpherical(spherical));
    this.controls.target.copy(this.swayBaseTarget);
  }

  private configurePhotoCamera(capture: Engine['photoCapture']) {
    if (!capture && !this.photoCapture) return;
    this.photoCapture = capture;
    this.camera.clearViewOffset();
    this.camera.fov = 60;
    this.camera.near = capture ? .001 : .1;
    this.cameraHome.pos.set(0,0,DEFAULT_CAMERA_DISTANCE);
    this.cameraHome.target.set(0,0,0);
    if (capture) {
      const cfg = photoReferenceCamera(capture.projection,capture.geometry,this.camera.aspect);
      this.cameraHome.pos.set(...cfg.position);
      this.cameraHome.target.set(...cfg.target);
    }
    this.camera.position.copy(this.cameraHome.pos);
    this.controls.target.copy(this.cameraHome.target);
    const distanceRatio = capture ? this.cameraHome.pos.distanceTo(this.cameraHome.target)/DEFAULT_CAMERA_DISTANCE : 1;
    this.controls.minDistance = distanceRatio;
    this.controls.maxDistance = 15*distanceRatio;
    this.camera.lookAt(this.controls.target);
    this.updatePhotoCameraLens();
    this.rebaseSway();
  }

  /** Full screen: the picture, about half the view high because the panels need room, fills the view.
   *  Zoom keeps the pose and the relief; a closer camera would exaggerate the perspective. */
  setPictureFill(on: boolean) {
    this.pictureFill = on ? this.camera.position.distanceTo(this.controls.target)
      / this.cameraHome.pos.distanceTo(this.cameraHome.target) : 0;
    this.resize();
  }

  private updatePhotoCameraLens() {
    const cfg = this.photoCapture && photoReferenceCamera(this.photoCapture.projection,this.photoCapture.geometry,this.camera.aspect);
    // Share of the view that the picture takes without zoom.
    const high = cfg ? cfg.frameHeight : POINTS_WORLD_HEIGHT / (2 * DEFAULT_CAMERA_DISTANCE * Math.tan(Math.PI / 6));
    const wide = cfg ? cfg.frameWidth : high * (this.videoTexture ? this.videoAspect : this.photoGridAspect) / this.camera.aspect;
    this.pictureHigh = high;
    // A clip always fills its height: a wide picture loses its sides in 9:16, a tall one gets black
    // sides in 16:9. A little more than the frame, so a move does not show the picture's edge.
    const zoom = this.camera.zoom = this.clip ? CLIP_FILL / high : this.pictureFill ? Math.max(1, 0.95 * this.pictureFill / Math.max(high, wide)) : 1;
    // The lens slides to the clip's subject, the camera stays: the relief looks the same. Never past the picture's edge.
    // Flat video shows the whole picture in the frame: nothing to follow.
    const room = Math.max(0, (wide * zoom * (1 - 2 * CLIP_EDGE) - 1) / 2);
    const slide = this.clip && !this.flatVideoOn ? THREE.MathUtils.clamp((this.clip.centre - 0.5) * wide * zoom, -room, room) : 0;
    if (cfg) this.camera.fov = cfg.fov;
    if (cfg || slide) {
      // The offset is a share of the zoomed view: scaled along, or the picture leaves the middle.
      this.camera.setViewOffset(this.camera.aspect*1000,1000,((cfg?.offsetX ?? 0)*zoom+slide)*this.camera.aspect*1000,(cfg?.offsetY ?? 0)*zoom*1000,this.camera.aspect*1000,1000);
    } else if (this.camera.view) this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
  }

  private resize() {
    if (this.clip) return; // `end` reads the box again
    const width = this.renderer.domElement.parentElement?.clientWidth || 1;
    const height = this.renderer.domElement.parentElement?.clientHeight || 1;
    this.camera.aspect = width / height;
    this.updatePhotoCameraLens();
    // updateStyle aÃ§Ä±k: DPR > 1'de canvas'Ä±n CSS boyutu yazÄ±lmazsa Ã§izim tamponu
    // kadar (Ã¶r. 1280Ã—840) yer kaplar ve konteynerden taÅŸar.
    this.renderer.setSize(width, height);
    this.composer.setSize(width, height);
    // Grain piksel Ã¶lÃ§eÄŸi drawing buffer'Ä± izler (DPR dahil).
    this.renderer.getDrawingBufferSize(this.grainPass.uniforms.uResolution.value);
    // Splat Jacobian'ı da DRAWING BUFFER ölçeğinde çalışır: CSS pikseli
    // verilirse DPR > 1'de elipsler yarı boyutta çizilir (yüzey delinir).
    this.renderer.getDrawingBufferSize(this.viewportPx);
    this.pushSharedUniformsAll();
  }

  dispose() {
    if (this.clip) this.clip.stale = true;
    this.stopVideoColorListeners?.();
    this.stopVideoColorListeners = null;
    this.layerTexture?.dispose();
    this.renderer.setAnimationLoop(null);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    // Düz video düzlemi Engine'in malı (geometri + material burada üretildi).
    if (this.flatMesh) {
      this.camera.remove(this.flatMesh);
      this.flatMesh.geometry.dispose();
      (this.flatMesh.material as THREE.Material).dispose();
      this.flatMesh = null;
    }
    // Post-pass devre dÄ±ÅŸÄ±yken composer'da deÄŸildir; composer.dispose() onu
    // gÃ¶rmez, GPU kaynaÄŸÄ± bÄ±rakÄ±lmaz. Tek seferlik kurum gereÄŸi iki yol da.
    // GRAIN DISPOSE (düzeltildi): koşul TERSTİ — grain yalnızca composer'da
    // DEĞİLKEN dispose ediliyordu, yani normal durumda (zincirde) hiç
    // bırakılmıyordu. `EffectComposer.dispose()` yalnızca renderTarget1/2 ve
    // copyPass'i bırakır, PASS'LERE DOKUNMAZ (three.js kaynağı) — dolayısıyla
    // "composer onu görür" varsayımı yanlıştı ve her remount'ta grain'in
    // render target'ı sızıyordu. Grain Engine'in malıdır: koşulsuz bırakılır.
    this.grainPass.dispose();
    this.composer.dispose(); // composer'ın KENDİ RT'leri (pass'ler dahil değil)
    // Feedback kendi ping-pong RT'lerini + quad'larÄ±nÄ± taÅŸÄ±r (composer'Ä±n
    // iki RT'si bunlar deÄŸildir) â€” elle bÄ±rakÄ±lÄ±r. Chromatic de ShaderPass
    // material'Ä±nÄ± kendine Ã¶zel dispose eder.
    this.feedbackPass.dispose();
    this.chromaticPass.dispose();
    // GÃ¼n A: bloom kendi mip RT zincirini taÅŸÄ±r â€” elle bÄ±rakÄ±lÄ±r. FXAA ve
    // OutputPass ShaderPass tÃ¼rÃ¼dÃ¼r, material'larÄ±nÄ± composer dispose ya da
    // kendi dispose'larÄ± bÄ±rakÄ±r (iki kez Ã§aÄŸÄ±rmak gÃ¼venli).
    this.bloomPass.dispose();
    this.fxaaPass.dispose();
    this.outputPass.dispose();
    this.currentDepthTexture?.dispose();
    this.homeTexture.dispose();
    this.imageColorTexture?.dispose();
    this.videoLiveMask?.dispose();
    this.photoBackdrop?.geometry.dispose();
    (this.photoBackdrop?.material as THREE.Material | undefined)?.dispose();
    this.photoBackdropTexture?.dispose();
    this.videoTexture?.dispose();
this.simulation.dispose();
    this.points.geometry.dispose();
    (this.occlusion?.points.material as THREE.Material | undefined)?.dispose();
    this.revealSurface?.geometry.dispose();
    this.revealSurface?.material.dispose();
    this.videoShellMask?.dispose();
    this.photoSurface?.geometry.dispose();
    this.clearCheekSurface();
    this.clearHiddenSurface();
    this.diskLook?.dispose();
    this.photoDetail?.dispose();
    this.photoSurface?.material.dispose();
    this.portraitDelta?.dispose();
    this.splatObject?.dispose();
    this.trajectoryOverlay?.dispose();
    this.solidMesh?.geometry.dispose();
    if (this.solidMesh) this.scene.remove(this.solidMesh);
    // KayÄ±tlÄ± material'lar Ã§aÄŸÄ±ranÄ±n malÄ± (App useMemo ile Ã¼retir ve bÄ±rakÄ±r);
    // burada dispose edilirse React StrictMode'un Ã§ift mount'unda ikinci
    // engine Ã¶lÃ¼ material'la aÃ§Ä±lÄ±r.
    if (this.ownsPointsMaterial) this.pointsMaterial.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

