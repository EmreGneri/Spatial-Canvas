/**
 * drawImage for a strong reduction. One bilinear step reads four source pixels however many it skips, so hair
 * and fabric of a large photo alias; `imageSmoothingQuality` is only a hint that browsers treat differently.
 * Halving first lets every source pixel count, everywhere.
 */
export function drawReduced(
  ctx: CanvasRenderingContext2D, source: CanvasImageSource, sourceWidth: number, sourceHeight: number,
  width: number, height: number, x = 0, y = 0,
) {
  let from = source, w = sourceWidth, h = sourceHeight;
  while (w >= 2 * width || h >= 2 * height) {
    const canvas = document.createElement('canvas');
    canvas.width = w >= 2 * width ? Math.ceil(w / 2) : w;
    canvas.height = h >= 2 * height ? Math.ceil(h / 2) : h;
    canvas.getContext('2d', { willReadFrequently: true })!.drawImage(from, 0, 0, w, h, 0, 0, canvas.width, canvas.height);
    from = canvas; w = canvas.width; h = canvas.height;
  }
  ctx.drawImage(from, 0, 0, w, h, x, y, width, height);
}
