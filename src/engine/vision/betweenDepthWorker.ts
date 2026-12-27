import { depthBetween, motionLuma, type BetweenKey, type Plane } from './betweenDepth.ts';

type Picture = { data: Uint8ClampedArray; width: number; height: number };
type Key = Omit<BetweenKey, 'luma'> & { image: Picture };
export interface BetweenRequest { from: Key; to: Key; fromTime: number; toTime: number; pictures: { time: number; image: Picture; mask: Plane | null }[] }

self.onmessage = ({ data }: MessageEvent<BetweenRequest>) => {
  const key = ({ image, ...rest }: Key): BetweenKey => ({ ...rest, luma: motionLuma(image) });
  const maps = depthBetween({ ...data, from: key(data.from), to: key(data.to),
    pictures: data.pictures.map(({ image, ...rest }) => ({ ...rest, luma: motionLuma(image) })) });
  self.postMessage(maps, { transfer: maps.map(map => map.buffer as ArrayBuffer) });
};
