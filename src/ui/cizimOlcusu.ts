/** Drawing size of the 3DGS canvas: the panel's own pixels at rest, fewer while moving if the GPU needs it. */

/** The renderer's buffers hold 2560×1440, either way up (splat.js `maxViewW` / `maxViewH`). */
const UZUN = 2560, KISA = 1440;
/** One picture may take this long while walking; slower GPUs get fewer pixels until the camera rests. */
const HEDEF_MS = 20;
/** Never fewer than this along the long side while moving. */
const EN_AZ = 640;

/** `kadraj` keeps that picture shape inside the panel; null fills the panel. `oran` 1 = every screen pixel. */
export function cizimBoyutu(
  en: number, boy: number, dpr: number, kadraj: { w: number; h: number } | null, oran = 1,
): { w: number; h: number } {
  const k = kadraj ? Math.min(en / kadraj.w, boy / kadraj.h) : 1;
  const w = (kadraj ? kadraj.w * k : en) * dpr, h = (kadraj ? kadraj.h * k : boy) * dpr;
  const s = Math.min(1, UZUN / Math.max(w, h), KISA / Math.min(w, h)) * oran;
  return { w: Math.max(16, Math.round(w * s)), h: Math.max(16, Math.round(h * s)) };
}

/** Share of the resting size to draw at while moving, from the time one resting picture took. */
export function hareketOrani(ms: number, uzunKenar: number): number {
  if (!(ms > HEDEF_MS)) return 1;
  // Cost follows the pixel count, so the side shrinks with the square root. A few percent are not worth a size change.
  const o = Math.max(Math.min(1, EN_AZ / uzunKenar), Math.sqrt(HEDEF_MS / ms));
  return o > 0.9 ? 1 : o;
}
