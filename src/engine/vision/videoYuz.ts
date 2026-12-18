import { onceRetry } from '../../depth.ts';
import { ilerlemeliGetir } from '../../indirmeIlerleme.ts';
import type { YuzRolyefi } from '../reconstruction/yuzRolyef.ts';

export type VideoYuzIstek =
  | { tip: 'kur'; bayt: ArrayBuffer; wasmTabani: string }
  | { tip: 'bul'; id: number; genislik: number; yukseklik: number; veri: ArrayBuffer; izgaraG: number; izgaraY: number; guc: number; otomatik: boolean };
export type VideoYuzYanit =
  | { tip: 'hazir' }
  | { tip: 'rolyef'; id: number; rolyef: YuzRolyefi | null }
  | { tip: 'hata'; id: number | null; mesaj: string };

const VITE_DEV = (import.meta as { env?: { DEV?: boolean } }).env?.DEV === true;
const WASM_TABANI = VITE_DEV ? '/node_modules/@mediapipe/tasks-vision/wasm' : '/mediapipe-wasm';
/** A relief older than this is not reused for a later frame (the face has moved on). */
export const VIDEO_YUZ_OMUR_MS = 600;

/**
 * Face relief per video frame. `iste` is called when a colour frame is grabbed (before depth
 * inference); `al` when that frame's depth arrives. One job runs at a time and a frame that arrives
 * meanwhile is skipped, so the worker never queues up behind the model. If the frame's own relief is
 * not there, the last one (same grid, younger than VIDEO_YUZ_OMUR_MS) stands in: a relief that
 * blinks on and off is worse than one that trails by a frame.
 */
export class VideoYuz {
  private sira = 0;
  private kosan: { id: number; kare: ImageData } | null = null;
  private son: { kare: ImageData; rolyef: YuzRolyefi | null; an: number } | null = null;
  bozuk = false;
  private readonly isci: Worker;

  constructor(isci: Worker) {
    this.isci = isci;
    isci.onmessage = (olay: MessageEvent<VideoYuzYanit>) => {
      const m = olay.data, k = this.kosan;
      if (m.tip === 'hazir' || !k || m.id !== k.id) return;
      this.kosan = null;
      if (m.tip === 'hata') { this.kapat(); return; }
      this.son = { kare: k.kare, rolyef: m.rolyef, an: performance.now() };
    };
    isci.onerror = () => this.kapat();
  }

  iste(kare: ImageData, izgaraG: number, izgaraY: number, guc: number, otomatik: boolean) {
    if (this.bozuk || this.kosan) return;
    const id = ++this.sira, veri = kare.data.slice().buffer;
    this.kosan = { id, kare };
    const istek: VideoYuzIstek = { tip: 'bul', id, genislik: kare.width, yukseklik: kare.height, veri, izgaraG, izgaraY, guc, otomatik };
    this.isci.postMessage(istek, [veri]);
  }

  al(kare: ImageData | undefined, izgaraG: number, izgaraY: number): YuzRolyefi | null {
    const s = this.son;
    if (!s?.rolyef || s.rolyef.rel.length !== izgaraG * izgaraY) return null;
    return s.kare === kare || performance.now() - s.an < VIDEO_YUZ_OMUR_MS ? s.rolyef : null;
  }

  /**
   * Face result for this frame (or a fresh one): the relief, null = the Worker looked and found no
   * face, undefined = no fresh answer yet (unknown, not "no face").
   */
  sonuc(kare: ImageData | undefined): YuzRolyefi | null | undefined {
    const s = this.son;
    if (!s || (s.kare !== kare && performance.now() - s.an >= VIDEO_YUZ_OMUR_MS)) return undefined;
    return s.rolyef;
  }

  sifirla() { this.son = null; }

  kapat() {
    this.bozuk = true;
    this.kosan = this.son = null;
    this.isci.terminate();
  }
}

/** One worker for the page; a failed set-up is retried on the next video. */
export const videoYuzYukle = onceRetry(async () => {
  const bayt = await ilerlemeliGetir('/models/mediapipe/face_landmarker.task', 'yüz modeli');
  const isci = new Worker(new URL('./videoYuzIsci.ts', import.meta.url), { type: 'module' });
  await new Promise<void>((tamam, ret) => {
    const sure = setTimeout(() => ret(new Error('face worker set-up timed out')), 60_000);
    isci.onmessage = (olay: MessageEvent<VideoYuzYanit>) => {
      clearTimeout(sure);
      if (olay.data.tip === 'hazir') tamam(); else ret(new Error(olay.data.tip === 'hata' ? olay.data.mesaj : 'unexpected reply'));
    };
    isci.onerror = (olay) => { clearTimeout(sure); ret(new Error(olay.message || 'face worker failed')); };
    const istek: VideoYuzIstek = { tip: 'kur', bayt, wasmTabani: WASM_TABANI };
    isci.postMessage(istek, [bayt]);
  }).catch((hata) => { isci.terminate(); throw hata; });
  return new VideoYuz(isci);
});
