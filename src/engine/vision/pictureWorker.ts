// Small copies of video pictures, read back from the GPU without making the page wait for it.
import { readPicture } from './videoPicture.ts';

export interface PictureRequest { frame: VideoFrame; width: number; height: number }

self.onmessage = ({ data: { frame, width, height } }: MessageEvent<PictureRequest>) => {
  let image: ImageData | null = null;
  try { image = readPicture(frame, width, height); } catch { /* this picture is skipped */ }
  self.postMessage(image);
};
