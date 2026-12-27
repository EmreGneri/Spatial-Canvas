/** Overlapping soft discs per pixel of the default video sprite (six grid steps wide) on a square cloud. */
const DISC_OVERLAP = Math.PI / 4 * 6 ** 2 * (1 + 0.3 ** 2 / 3) * 0.575;

/** Bright end (95 %) of a picture in linear light; reads every fourth pixel. */
export function linearP95(rgba: ArrayLike<number>): number {
  const histogram = new Uint32Array(256);
  let count = 0;
  for (let i = 0; i + 2 < rgba.length; i += 16, count++) histogram[Math.max(rgba[i], rgba[i + 1], rgba[i + 2])]++;
  let bin = 0;
  for (let seen = histogram[0]; bin < 255 && seen < 0.95 * count; seen += histogram[bin]) bin++;
  const srgb = bin / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

/**
 * Point Cloud adds its discs up. The video look was tuned on dark footage; a daylight picture saturated
 * to white, and the dimmed background with it. Lands the bright end on white; dark footage keeps 1.
 */
export function computeVideoEnergy(aspect: number, p95: number): number {
  return aspect > 0 && p95 > 0 ? Math.min(1, aspect / (DISC_OVERLAP * p95)) : 1;
}

let thumb: OffscreenCanvasRenderingContext2D | undefined;
/** A small copy of the current picture, enough to measure its brightness. */
export function pictureThumb(source: CanvasImageSource): Uint8ClampedArray {
  thumb ??= new OffscreenCanvas(64, 64).getContext('2d')!;
  thumb.drawImage(source, 0, 0, 64, 64);
  return thumb.getImageData(0, 0, 64, 64).data;
}
