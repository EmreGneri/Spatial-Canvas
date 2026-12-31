import { onceRetry } from '../../depth.ts';
import { ilerlemeliGetir } from '../../indirmeIlerleme.ts';
import type { YuzRolyefi } from '../reconstruction/yuzRolyef.ts';
import { estimateMaskShift, shiftLiveMask } from './liveMask.ts';

export type VideoYuzIstek =
  | { tip: 'kur'; bayt: ArrayBuffer; wasmTabani: string }
  | { tip: 'bul'; id: number; genislik: number; yukseklik: number; veri: ArrayBuffer; guc: number; otomatik: boolean };
export type VideoYuzYanit =
  | { tip: 'hazir' }
  | { tip: 'rolyef'; id: number; rolyef: YuzRolyefi | null }
  | { tip: 'hata'; id: number | null; mesaj: string };

const VITE_DEV = (import.meta as { env?: { DEV?: boolean } }).env?.DEV === true;
const WASM_TABANI = VITE_DEV ? '/node_modules/@mediapipe/tasks-vision/wasm' : '/mediapipe-wasm';
/** A relief older than this is not reused for a later frame (the face has moved on). */
export const VIDEO_YUZ_OMUR_MS = 600;
/** Media seconds between a picture and the one its face relief was read from; the relief is moved along (kaydir). */
const VIDEO_YUZ_YAKIN = 0.4;

/** The relief read from `eski`, where that face is in `yeni`: a head turns away from its nose in 0.1 s. */
function kaydir(r: YuzRolyefi, eski: ImageData, yeni: ImageData): YuzRolyefi {
  const { width, height } = eski;
  const kayma = estimateMaskShift({ data: r.agirlik, width, height }, eski, yeni);
  const tasi = (data: Float32Array) => kayma && !kayma.lost ? shiftLiveMask({ data, width, height }, kayma) : data;
  return { ...r, rel: tasi(r.rel), agirlik: tasi(r.agirlik), ust: r.ust && tasi(r.ust), ustAgirlik: r.ustAgirlik && tasi(r.ustAgirlik),
    duzlem: r.duzlem && tasi(r.duzlem), digerleri: r.digerleri?.map((d) => kaydir(d, eski, yeni)) };
}

/**
 * Face relief per video frame. `iste` is called when a colour frame is grabbed (before depth
 * inference); `al` when that frame's depth arrives. One job runs at a time and a frame that arrives
 * meanwhile is skipped, so the worker never queues up behind the model. If the frame's own relief is
 * not there, the last one (younger than VIDEO_YUZ_OMUR_MS) stands in: a relief that
 * blinks on and off is worse than one that trails by a frame.
 */
export class VideoYuz {
  private sira = 0;
  private kosan: { id: number; kare: ImageData; zaman: number } | null = null;
  private son: { kare: ImageData; rolyef: YuzRolyefi | null; an: number } | null = null;
  private bulunan: { zaman: number; rolyef: YuzRolyefi | null; kare: ImageData }[] = [];
  bozuk = false;
  private readonly isci: Worker;

  constructor(isci: Worker) {
    this.isci = isci;
    isci.onmessage = (olay: MessageEvent<VideoYuzYanit>) => {
      const m = olay.data, k = this.kosan;
      if (m.tip === 'hazir' || !k || m.id !== k.id) return;
      this.kosan = null;
      if (m.tip === 'hata') { this.kapat(); return; }
      const rolyef = m.rolyef && { ...m.rolyef, izgara: { genislik: k.kare.width, yukseklik: k.kare.height } };
      this.son = { kare: k.kare, rolyef, an: performance.now() };
      this.bulunan = [...this.bulunan.slice(-31), { zaman: k.zaman, rolyef, kare: k.kare }];
    };
    isci.onerror = () => this.kapat();
  }

  iste(kare: ImageData, guc: number, otomatik: boolean, zaman = NaN) {
    if (this.bozuk || this.kosan) return;
    const id = ++this.sira, veri = kare.data.slice().buffer;
    this.kosan = { id, kare, zaman };
    const istek: VideoYuzIstek = { tip: 'bul', id, genislik: kare.width, yukseklik: kare.height, veri, guc, otomatik };
    this.isci.postMessage(istek, [veri]);
  }

  /** Offline clip: the relief of exactly this picture; waits for the worker instead of skipping. */
  async bul(kare: ImageData, guc: number, otomatik: boolean): Promise<YuzRolyefi | null> {
    const bosal = async () => { while (this.kosan) await new Promise((r) => setTimeout(r, 2)); };
    await bosal();
    this.iste(kare, guc, otomatik);
    await bosal();
    return this.son?.kare === kare ? this.son.rolyef : null;
  }

  al(kare: ImageData | undefined): YuzRolyefi | null {
    const s = this.son;
    if (!s?.rolyef) return null;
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

  /** The answer for the picture closest to this media time, moved to its own picture `kare`; undefined = none near. */
  yakin(zaman: number, kare?: ImageData): YuzRolyefi | null | undefined {
    let en: (typeof this.bulunan)[number] | undefined;
    for (const b of this.bulunan) if (Math.abs(b.zaman - zaman) <= VIDEO_YUZ_YAKIN && !(en && Math.abs(en.zaman - zaman) <= Math.abs(b.zaman - zaman))) en = b;
    return en?.rolyef && kare && en.kare !== kare && en.kare.width === kare.width && en.kare.height === kare.height ? kaydir(en.rolyef, en.kare, kare) : en?.rolyef;
  }

  sifirla() { this.son = null; this.bulunan = []; }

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
