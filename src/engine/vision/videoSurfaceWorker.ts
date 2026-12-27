import { computeVideoSurface } from '../reconstruction/videoSurface.ts';
import type { SurfaceRequest } from './videoSurfaceClient.ts';

self.onmessage = ({ data }: MessageEvent<SurfaceRequest>) => {
  const surface = computeVideoSurface(data.input, data.state);
  self.postMessage(surface, { transfer: surface.positions ? [surface.positions.buffer as ArrayBuffer] : [] });
};
