// The textured background behind a photo's subject takes seconds: the page must not wait for it.
import { buildHiddenSurface, type HiddenSurfaceInput } from '../reconstruction/hiddenSurface.ts';

self.onmessage = ({ data }: MessageEvent<HiddenSurfaceInput>) => {
  self.postMessage(buildHiddenSurface(data, undefined, true));
};
