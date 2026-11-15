// Face relief for live video, off the main thread: MediaPipe face landmarks + the relief map for the
// frame the depth model is working on. The page starts a job when the colour frame is grabbed, so the
// work overlaps depth inference (on the page it cost ~110 ms a depth frame: 4.6 -> 2.8 Hz, 2026-11-15).
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import { yuzRolyefHaritasi } from '../reconstruction/yuzRolyef.ts';
import type { VideoYuzIstek, VideoYuzYanit } from './videoYuz.ts';

let tespitci: FaceLandmarker | null = null;
let ucgenler: Uint16Array | undefined;

const yanitla = (mesaj: VideoYuzYanit, aktar: Transferable[] = []) => self.postMessage(mesaj, { transfer: aktar });

self.onmessage = async (olay: MessageEvent<VideoYuzIstek>) => {
  const m = olay.data;
  try {
    if (m.tip === 'kur') {
      const wasm = await FilesetResolver.forVisionTasks(m.wasmTabani, true);
      // CPU: no WebGL context competing with the renderer and the depth model.
      tespitci = await FaceLandmarker.createFromOptions(wasm, {
        baseOptions: { modelAssetBuffer: new Uint8Array(m.bayt), delegate: 'CPU' }, runningMode: 'IMAGE', numFaces: 1,
      });
      const out: number[] = [], k = FaceLandmarker.FACE_LANDMARKS_TESSELATION;
      for (let i = 0; i + 2 < k.length; i += 3) {
        if (k[i].end === k[i + 1].start && k[i + 1].end === k[i + 2].start && k[i + 2].end === k[i].start) out.push(k[i].start, k[i + 1].start, k[i + 2].start);
      }
      ucgenler = Uint16Array.from(out);
      yanitla({ tip: 'hazir' });
      return;
    }
    if (!tespitci) throw new Error('face detector not loaded');
    const yuz = tespitci.detect(new ImageData(new Uint8ClampedArray(m.veri), m.genislik, m.yukseklik)).faceLandmarks[0];
    const r = yuz?.length ? yuzRolyefHaritasi(yuz.map(({ x, y, z }) => ({ x, y, z })), m.izgaraG, m.izgaraY, m.guc, m.otomatik, ucgenler) : null;
    if (!r) { yanitla({ tip: 'rolyef', id: m.id, rolyef: null }); return; }
    const diziler = [r.rel, r.agirlik, r.ust, r.ustAgirlik, r.duzlem].filter((d): d is Float32Array => !!d);
    yanitla({ tip: 'rolyef', id: m.id, rolyef: r }, diziler.map((d) => d.buffer as ArrayBuffer));
  } catch (hata) {
    yanitla({ tip: 'hata', id: m.tip === 'kur' ? null : m.id, mesaj: hata instanceof Error ? hata.message : String(hata) });
  }
};
