// The live depth networks off the page. On the main thread, resizing, ORT's command encoding and its
// GPU callbacks took a third of the time and waited behind drawing; the output is the same.
import { yukleSayfaModeli } from './liveDepth.ts';
import type { FrameCut, LiveModelRequest, LiveModelResponse } from './liveModelClient.ts';

const reply = (message: LiveModelResponse, transfer: Transferable[] = []) => self.postMessage(message, { transfer });

const canvases: OffscreenCanvasRenderingContext2D[] = [];
function read(frame: VideoFrame, cut: FrameCut, i: number): ArrayBuffer {
  // One canvas per cut: changing the size of a shared one would reallocate it twice a frame.
  const ctx = canvases[i] ??= new OffscreenCanvas(cut.width, cut.height).getContext('2d', { willReadFrequently: false })!;
  if (ctx.canvas.width !== cut.width) ctx.canvas.width = cut.width;
  if (ctx.canvas.height !== cut.height) ctx.canvas.height = cut.height;
  ctx.drawImage(frame, cut.x, cut.y, cut.w, cut.h, 0, 0, cut.width, cut.height);
  return ctx.getImageData(0, 0, cut.width, cut.height).data.buffer as ArrayBuffer;
}

self.onmessage = async ({ data: request }: MessageEvent<LiveModelRequest>) => {
  try {
    if ('frame' in request) {
      try {
        const pixels = request.cuts.map((cut, i) => read(request.frame, cut, i));
        reply({ id: request.id, pixels }, pixels);
      } finally { request.frame.close(); }
      return;
    }
    const model = await yukleSayfaModeli();
    if (request.net === 'tiny') await model.loadTiny();
    if (!request.data) { reply({ id: request.id }); return; }
    const frame = new ImageData(new Uint8ClampedArray(request.data), request.width, request.height);
    const { data, dims, netMs } = await (request.net === 'tiny' ? model.tiny : model.small)(frame, request.girdi);
    reply({ id: request.id, data, dims: [...dims], netMs }, [data.buffer as ArrayBuffer]);
  } catch (error) {
    reply({ id: request.id, error: error instanceof Error ? error.message : String(error) });
  }
};
