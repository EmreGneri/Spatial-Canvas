import { sampleVolumePositions, videoZSpan } from './sampler.ts';
import { resampleBilinear } from './silhouette.ts';
import { videoRelief } from './videoRelief.ts';
import { maskeBboxPenceresi, type OrneklemePenceresi } from './videoReferenceSampling.ts';
import { yuzAgirligi, yuzler, yuzRolyefiBoyutla, yuzRolyefiUygula, type YuzRolyefi } from './yuzRolyef.ts';

/** Everything the particle surface of one video depth frame depends on; plain data for a worker. */
export interface VideoSurfaceInput {
  data: Float32Array;
  width: number;
  height: number;
  mask: { data: Float32Array; width: number; height: number } | null;
  flowConfidence: Float32Array | null;
  face: YuzRolyefi | null;
  /** The depth frame brought its own picture. */
  relief: boolean;
  /** Separation is off: the whole picture is drawn. */
  fullScene: boolean;
  /** A layer edit or the tracked solid shell samples the full frame. */
  fullWindow: boolean;
  aspect: number;
  depthRatio: number | undefined;
  edgeCleanup: number;
  windowPad: number | undefined;
  /** Particle grid side; 0 when nothing draws the particles (solid mode, layer edit). */
  grid: number;
  worldHeight: number;
  depthRange: number;
  curvature: number;
  cameraDistance: number;
}

/** Values that carry over from one depth frame to the next. */
export interface VideoSurfaceState {
  window: OrneklemePenceresi | null;
  faceSpan: { boyut: number; kalan: number; deger: number; oran: number | undefined } | null;
}

export interface VideoSurface {
  /** The mask on the depth grid. */
  mask: Float32Array | undefined;
  depth: Float32Array;
  /** Face weight that keeps the edge roll off the face. */
  fillGuard: Float32Array | undefined;
  positions: Float32Array | null;
  state: VideoSurfaceState;
}

/** Without separation the relief is halved around the middle distance and never leaves 0..1. */
export function sceneRelief(source: Float32Array): Float32Array {
  const result = new Float32Array(source.length);
  for (let i = 0; i < source.length; i++) {
    const z = Math.max(-1, Math.min(1, 2 * source[i] - 1));
    result[i] = 0.5 + 0.5 * z * (1 + 0.3 * (1 - z * z));
  }
  return result;
}

/**
 * Depth, mask and face of one video frame to particle positions. Runs in the page (Engine.setDepth)
 * or ahead of time in videoSurfaceWorker.ts; both give the same bytes.
 */
export function computeVideoSurface(input: VideoSurfaceInput, state: VideoSurfaceState, target?: Float32Array): VideoSurface {
  const { width, height, fullScene, aspect, depthRatio } = input;
  const guide = input.mask;
  const mask = !guide ? undefined : guide.width === width && guide.height === height
    ? guide.data : resampleBilinear(guide.data, guide.width, guide.height, width, height);
  const window = fullScene || input.fullWindow ? null
    : maskeBboxPenceresi(mask, width, height, input.windowPad, undefined, state.window);
  const used = fullScene ? undefined : mask;
  let depth = fullScene ? sceneRelief(input.data) : input.data;
  if (input.relief) depth = videoRelief(depth, width, height);
  let { faceSpan } = state;
  let fillGuard: Float32Array | undefined;
  const face = input.face && yuzRolyefiBoyutla(input.face, width, height);
  if (face && face.rel.length === width * height) {
    fillGuard = yuzAgirligi(face);
    // The span follows the silhouette's width, which moves slowly; rebuilding the silhouette for it
    // on every depth frame cost ~20 ms, so it is refreshed every 8th frame.
    if (!fullScene) {
      faceSpan = faceSpan === null || faceSpan.kalan <= 0 || faceSpan.boyut !== width * height
        || faceSpan.oran !== depthRatio ? { boyut: width * height, kalan: 7, oran: depthRatio, deger: videoZSpan(depth, width, height, used ?? null,
            input.worldHeight / 2, input.depthRange, aspect, depthRatio) }
        : { ...faceSpan, kalan: faceSpan.kalan - 1 };
    }
    const zSpan = fullScene ? input.depthRange : faceSpan!.deger;
    for (const one of yuzler(face)) depth = yuzRolyefiUygula(depth, width, height, one, (zSpan * height) / input.worldHeight);
  }
  const positions = input.grid ? sampleVolumePositions(depth, width, height, {
    gridSize: input.grid,
    target,
    worldHeight: input.worldHeight,
    depthRange: input.depthRange,
    curvature: input.curvature,
    // Without separation: no portrait silhouette, edge roll or background dimming. The point shader
    // performs the perspective correction exactly once.
    fullFrame: fullScene ? { cameraDistance: input.cameraDistance, aspect, projectInShader: true } : undefined,
    foregroundMask: used,
    importanceSampling: false,
    referenceVideo: { aspect, depthRatio },
    samplingWindow: window,
    videoEdgeCleanup: input.edgeCleanup,
    videoFlowConfidence: input.flowConfidence ?? undefined,
    videoGuideMask: !fullScene && guide ? guide : undefined,
    photoEdgeCull: false,
    edgeFillGuard: fillGuard,
    localEdgeFill: true,
  }) : null;
  return { mask, depth, fillGuard, positions, state: { window, faceSpan } };
}

/** The same inputs, compared by identity: a surface prepared from other inputs must not be shown. */
export function sameSurfaceInput(a: VideoSurfaceInput, b: VideoSurfaceInput): boolean {
  if (a.mask?.data !== b.mask?.data) return false;
  for (const key of Object.keys(a) as (keyof VideoSurfaceInput)[]) if (key !== 'mask' && a[key] !== b[key]) return false;
  return true;
}
