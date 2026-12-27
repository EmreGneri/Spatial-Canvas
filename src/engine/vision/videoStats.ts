import type { LiveFlowField } from './liveDepthFlow.ts';

/** Ölçüm sayaçları (yalnız artırılır; DEV'de window.__videoStats ile okunur). */
export const videoStats = {
  tinyFrames: 0, tinyErrors: 0, smallFrames: 0,
  fallbacks: 0, liveInfers: 0, interpolations: 0, interpolatedApplied: 0, interpolatedLate: 0,
  /** Media time of the picture whose geometry is on screen. */
  geometryTime: Number.NaN,
  preparedFrames: 0, captures: 0, captureMs: 0,
  /** Depth frames handed to the Worker whose fast person mask was not back in time (mask kept as is). */
  fastMaskMisses: 0,
  /** Particle surfaces shown as computed ahead of their picture / computed in the page when shown. */
  surfacesReady: 0, surfacesInline: 0,
  advanceApplied: 0, advanceFallbacks: 0, advanceMs: 0, advanceCoverage: 0, advanceSteps: 0,
  advanceLast: null as { field: LiveFlowField; k: number; target: number; data: Float32Array } | null,
  /** Live video mask jobs: request -> compute done -> first render with it (null = not rendered). */
  maskLog: [] as VideoMaskJob[],
  /** Why a depth frame with a mask did NOT start a refresh (period not elapsed / job in flight). */
  maskGate: { interval: 0, busy: 0 },
};

export type VideoMaskJob = {
  reason: string; startAt: number; mediaTime: number; doneAt: number | null; appliedAt: number | null;
  coverage: number | null; separation: boolean | null; dropped: boolean;
};

/** Ring buffer: a long session must not grow the log without bound. */
export function logMaskJob(job: VideoMaskJob): VideoMaskJob {
  videoStats.maskLog.push(job);
  if (videoStats.maskLog.length > 500) videoStats.maskLog.shift();
  return job;
}
