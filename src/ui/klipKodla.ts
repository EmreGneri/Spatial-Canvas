/**
 * Kare kare klibin ortak parçası: boyut, kare sayısı, kodlayıcı seçimi ve dosya yazımı.
 * 3DGS klibi (`klipRender.ts`) ile fotoğraf/video klibi (`mp4Cek.ts`) aynı yolu kullanır.
 */
export const KLIP_FPS = 30;
/** Hedef, bit/sn. 5 saniye yaklaşık 10 MB. */
const KLIP_BITRATE = 16_000_000;

export function kareSayisi(sureSn: number, fps = KLIP_FPS): number {
  return Math.round(sureSn * fps);
}

export type KlipOrani = '16:9' | '9:16';

export function klipBoyutu(oran: KlipOrani, kisa = 1080): { w: number; h: number } {
  const uzun = Math.round((kisa * 16) / 9);
  return oran === '16:9' ? { w: uzun, h: kisa } : { w: kisa, h: uzun };
}

/** H.264/MP4 varsa o (her mecra açar), yoksa VP9/WebM. */
export async function klipKodlayici(
  kodlayabilir: (codec: 'avc' | 'vp9') => Promise<boolean>,
): Promise<{ kap: 'mp4' | 'webm'; codec: 'avc' | 'vp9' }> {
  if (await kodlayabilir('avc')) return { kap: 'mp4', codec: 'avc' };
  if (await kodlayabilir('vp9')) return { kap: 'webm', codec: 'vp9' };
  throw new Error('Bu tarayıcıda H.264 ya da VP9 video kodlayıcı yok');
}

/**
 * `uret` her kareyi `ctx`'e çizer ve `ekle(i)`'yi BEKLER; bitince dosya döner. Hata ya da iptalde yarım
 * dosya bırakılır. `oku`: üretici pikselleri geri okuyorsa (derecelendirme) tuval CPU'da tutulur.
 */
export async function klipDosyasi(
  w: number, h: number,
  uret: (ctx: CanvasRenderingContext2D, ekle: (i: number) => Promise<void>) => Promise<void>,
  oku = false,
): Promise<{ blob: Blob; kap: 'mp4' | 'webm' }> {
  const ara = document.createElement('canvas');
  ara.width = w;
  ara.height = h;
  const ctx = ara.getContext('2d', { willReadFrequently: oku });
  if (!ctx) throw new Error('2D canvas unavailable');
  // @ts-expect-error vendored JS, tip dosyası yok
  const mb = await import('../vendor/splat.js/vendor/mediabunny.min.mjs');
  const kod = await klipKodlayici((codec) => mb.canEncodeVideo(codec, { width: w, height: h }));
  const hedef = new mb.BufferTarget();
  const cikti = new mb.Output({
    format: kod.kap === 'mp4' ? new mb.Mp4OutputFormat({ fastStart: 'in-memory' }) : new mb.WebMOutputFormat(),
    target: hedef,
  });
  // Sayı verilir: QUALITY_HIGH sabit kaliteyle kodlar, noktalı resimde 5 saniye 36 MB tuttu (58 Mbit/sn).
  const kaynak = new mb.CanvasSource(ara, { codec: kod.codec, bitrate: KLIP_BITRATE });
  cikti.addVideoTrack(kaynak, { frameRate: KLIP_FPS });
  await cikti.start();
  try {
    await uret(ctx, (i) => kaynak.add(i / KLIP_FPS, 1 / KLIP_FPS));
    kaynak.close();
    await cikti.finalize();
  } catch (error) {
    await cikti.cancel().catch(() => undefined);
    throw error;
  }
  return { blob: new Blob([hedef.buffer], { type: kod.kap === 'mp4' ? 'video/mp4' : 'video/webm' }), kap: kod.kap };
}
