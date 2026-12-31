import { motionLuma, type Plane } from './betweenDepth.ts';
import { DepthCarrier } from './carryDepth.ts';

type Picture = { time: number; image: { data: Uint8ClampedArray; width: number; height: number }; mask: Plane | null };
/** `scene`: another number starts over. `key`: a depth map the worker has not seen yet, with its picture. */
export interface CarryRequest { scene: number; picture: Picture; key: (Picture & { depth: Plane }) | null }

const carrier = new DepthCarrier();
let scene = NaN;

self.onmessage = ({ data }: MessageEvent<CarryRequest>) => {
  if (data.scene !== scene) { scene = data.scene; carrier.reset(); }
  const read = ({ time, image, mask }: Picture) => ({ time, mask, luma: motionLuma(image) });
  const depth = carrier.next(read(data.picture), data.key && { ...read(data.key), depth: data.key.depth });
  self.postMessage(depth, { transfer: depth ? [depth.buffer as ArrayBuffer] : [] });
};
