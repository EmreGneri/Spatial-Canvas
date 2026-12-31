/**
 * Ready-made camera moves for clips. One move is one closed loop: t = 0 and t = 1 are both the pose on
 * screen, so frame n of a clip equals frame 0. Angles are radians around the target; `distance` scales
 * the distance to it.
 */
export type CameraMove = 'yaklas' | 'yay' | 'salla';

/** One loop. A longer clip plays more of them: a slower camera hides the depth again. */
export const MOVE_SECONDS = 5;

const RAD = Math.PI / 180;
/** Share of the distance covered at the nearest point. */
const PUSH_IN = 0.22;
/** A relief has no back: beyond roughly this angle more filled-in surface than picture shows. */
const ARC_DEG = 10;

export function cameraMove(move: CameraMove, t: number, swayDeg = 4): { yaw: number; pitch: number; distance: number } {
  const a = 2 * Math.PI * t;
  if (move === 'yaklas') return { yaw: 0, pitch: 0, distance: 1 - PUSH_IN * (1 - Math.cos(a)) / 2 };
  if (move === 'yay') return { yaw: ARC_DEG * RAD * Math.sin(a), pitch: 0, distance: 1 };
  return { yaw: swayDeg * RAD * Math.sin(a), pitch: 0.6 * swayDeg * RAD * Math.sin(2 * a), distance: 1 };
}
