import type { YuzSonucu } from '../engine/vision/yuzTespit.ts';

export interface CategoryFrame { data: Uint8ClampedArray; width: number; height: number }
export type CategoryEdges = ReturnType<typeof measureCategoryEdges>;
export interface CategoryInput {
  frame?: CategoryFrame;
  /** Precomputed `measureCategoryEdges(frame)`; wins over `frame`. */
  edges?: CategoryEdges | null;
  faceDetected?: boolean;
  /** Face landmark extent (forehead to chin), as a fraction of the image height. */
  faceHeight?: number;
  /** Accepted subject mask extent (mask ≥ 0.5 bounding box), as a fraction of the image height. */
  subjectHeight?: number;
  maskCoverage?: number;
  maskMainComponent?: number;
  maskAccepted?: boolean;
}
export type Kategori = 'portre/selfie' | 'vücut' | 'doğa/sahne' | 'mimari' | 'bilinmiyor';

/** Sabit en çok 128² ızgara: video sınıflandırması model/GPU işi eklemez. */
export function measureCategoryEdges(frame: CategoryFrame) {
  const { width, height, data } = frame;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || data.length !== width * height * 4) {
    throw new Error('Invalid category frame dimensions');
  }
  const scale = Math.min(1, 128 / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
  const gray = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = 4 * (Math.min(height - 1, Math.floor(y / scale)) * width + Math.min(width - 1, Math.floor(x / scale)));
    gray[y * w + x] = (data[p] * 0.299 + data[p + 1] * 0.587 + data[p + 2] * 0.114) / 255;
  }
  let count = 0, horizontal = 0, vertical = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const p = y * w + x;
    const gx = -gray[p-w-1]+gray[p-w+1]-2*gray[p-1]+2*gray[p+1]-gray[p+w-1]+gray[p+w+1];
    const gy = -gray[p-w-1]-2*gray[p-w]-gray[p-w+1]+gray[p+w-1]+2*gray[p+w]+gray[p+w+1];
    if (Math.hypot(gx, gy) < 0.25) continue;
    count++;
    if (Math.abs(gy) <= Math.abs(gx) * 0.268) vertical++;
    if (Math.abs(gx) <= Math.abs(gy) * 0.268) horizontal++;
  }
  return { density: count / Math.max(1, (w - 2) * (h - 2)), axisRatio: count ? (horizontal + vertical) / count : 0,
    horizontalRatio: count ? horizontal / count : 0, verticalRatio: count ? vertical / count : 0 };
}

/** Mask ≥ 0.5 bounding-box height as a fraction of the grid height (the mask spans the whole image). */
export function maskHeightFraction(mask: Float32Array, width: number, height: number): number {
  let top = height, bottom = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) if (mask[row + x] >= 0.5) { if (y < top) top = y; bottom = y; break; }
  }
  return bottom < 0 ? 0 : (bottom - top + 1) / height;
}

/** Landmark y extent (normalised 0..1, so already a fraction of the image height). */
export function faceHeightFraction(points: readonly { y: number }[]): number {
  let lo = Infinity, hi = -Infinity;
  for (const p of points) { if (p.y < lo) lo = p.y; if (p.y > hi) hi = p.y; }
  return points.length ? Math.max(0, hi - lo) : 0;
}

/**
 * Face height from a face-relief weight map (yuzRolyef.ts: 1 inside the face oval): rows with
 * weight ≥ 0.5, as a fraction of the grid height. Video gets no landmarks from its face Worker,
 * only this map; the oval spans the same forehead-to-chin extent as the landmarks.
 */
export function faceHeightFromWeight(weight: Float32Array, width: number, height: number): number {
  return maskHeightFraction(weight, width, height);
}

type Source = HTMLCanvasElement | HTMLImageElement;
type CategoryMask = { data: Float32Array; width: number; height: number };
const sourceSize = (s: Source) => s instanceof HTMLImageElement
  ? { w: s.naturalWidth, h: s.naturalHeight } : { w: s.width, h: s.height };

/**
 * Square around the likely head of the subject, in normalised image units: top band of the
 * mask (≥ 0.5), side = 40 % of the mask height. Null when the mask is empty or too short.
 * The face model's detector is short-range: a full-length figure's face is too small to
 * find in the whole frame but large enough inside this crop.
 */
export function headCropRect(mask: CategoryMask, imageAspect: number) {
  const { data, width, height } = mask;
  let top = height, bottom = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (data[y * width + x] >= 0.5) {
    if (y < top) top = y;
    bottom = y;
    break;
  }
  if (bottom < 0) return null;
  const boxH = (bottom - top + 1) / height;
  const band = Math.max(1, Math.round((bottom - top + 1) * 0.15));
  let sx = 0, n = 0;
  for (let y = top; y < Math.min(height, top + band); y++) for (let x = 0; x < width; x++) if (data[y * width + x] >= 0.5) { sx += x; n++; }
  const side = 0.4 * boxH; // in image heights
  if (side < 0.05) return null;
  const cx = (sx / n + 0.5) / width;
  const w = Math.min(1, side / imageAspect); // same side in image widths
  const h = Math.min(1, side);
  return {
    x: Math.min(1 - w, Math.max(0, cx - w / 2)),
    y: Math.min(1 - h, Math.max(0, top / height - 0.05 * h)),
    w, h,
  };
}

/**
 * Second face attempt on the head crop (only when the whole-frame detection found nothing).
 * Returns the face with its landmarks in the whole image, or null.
 */
export async function headCropFace(
  source: Source, mask: CategoryMask, detect: (c: HTMLCanvasElement) => Promise<YuzSonucu | null>,
): Promise<YuzSonucu | null> {
  const { w: sw, h: sh } = sourceSize(source);
  const r = headCropRect(mask, sw / sh);
  if (!r) return null;
  const canvas = document.createElement('canvas');
  const pw = Math.max(1, Math.round(r.w * sw)), ph = Math.max(1, Math.round(r.h * sh));
  const scale = Math.min(1, 512 / Math.max(pw, ph));
  canvas.width = Math.max(1, Math.round(pw * scale));
  canvas.height = Math.max(1, Math.round(ph * scale));
  canvas.getContext('2d')?.drawImage(source, r.x * sw, r.y * sh, pw, ph, 0, 0, canvas.width, canvas.height);
  const face = await detect(canvas);
  if (!face) return null;
  // z has the scale of x. Another face in the crop is small and half cut off: left out.
  return { ...face, genislik: sw, yukseklik: sh, digerleri: undefined,
    noktalar: face.noktalar.map(({ x, y, z }) => ({ x: r.x + x * r.w, y: r.y + y * r.h, z: z * r.w })) };
}

/** Collects every classifier input from what the photo path already computed (no extra model call). */
export function categorySignals(source: Source, s: {
  mask?: CategoryMask | null;
  maskCoverage?: number; maskMainComponent?: number; maskAccepted?: boolean;
  /** undefined = face detection did not run; null = ran (whole frame and head crop) and found none. */
  faceHeight?: number | null;
}): CategoryInput {
  const { w: sw, h: sh } = sourceSize(source);
  const scale = Math.min(1, 128 / Math.max(sw, sh));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(sw * scale));
  canvas.height = Math.max(1, Math.round(sh * scale));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context?.drawImage(source, 0, 0, canvas.width, canvas.height);
  const frame = context?.getImageData(0, 0, canvas.width, canvas.height);
  return {
    edges: frame ? measureCategoryEdges(frame) : null,
    faceDetected: s.faceHeight === undefined ? undefined : s.faceHeight !== null,
    ...(typeof s.faceHeight === 'number' ? { faceHeight: s.faceHeight } : {}),
    ...(s.mask && s.maskAccepted ? { subjectHeight: maskHeightFraction(s.mask.data, s.mask.width, s.mask.height) } : {}),
    maskCoverage: s.maskCoverage, maskMainComponent: s.maskMainComponent, maskAccepted: s.maskAccepted,
  };
}

/**
 * Yüz yüksekliği / özne yüksekliği bu oranın altındaysa kadrajda gövde baskın ('vücut').
 * Ölçüm: scripts/olc-kategori.mjs (etiketli set, eşik orada seçildi).
 */
export const VUCUT_ORANI = 0.27;
/** Maske yoksa yüzün kare yüksekliğindeki payı bu değerin altındaysa 'vücut'. */
export const VUCUT_YUZ_PAYI = 0.22;

/** guven kalibre olasılık değildir. */
export function classifyCategory(input: CategoryInput) {
  const edges = input.edges !== undefined ? input.edges : input.frame ? measureCategoryEdges(input.frame) : null;
  let kategori: Kategori = 'bilinmiyor';
  let guven = 0;
  if (input.faceDetected === true) {
    const face = input.faceHeight;
    const govde = face !== undefined && (input.subjectHeight
      ? face / input.subjectHeight < VUCUT_ORANI
      : face < VUCUT_YUZ_PAYI);
    if (govde) { kategori = 'vücut'; guven = input.subjectHeight ? 0.7 : 0.5; }
    else { kategori = 'portre/selfie'; guven = 0.85; }
  } else if (edges && edges.density >= 0.4 && edges.horizontalRatio >= 0.22 && edges.verticalRatio >= 0.13) {
    // Cephe: yoğun kenar, hem yatay (kat/pencere sırası) hem dikey (sütun/pencere kenarı) pay.
    kategori = 'mimari'; guven = 0.55;
  } else if (input.faceDetected === false && edges && edges.density > 0.02
    && edges.horizontalRatio >= 0.2 && edges.verticalRatio < 0.125) {
    // Ufuk baskın: yatay kenar var, dikey kenar neredeyse yok (dağ, deniz, tarla).
    kategori = 'doğa/sahne'; guven = 0.4;
  }
  return { kategori, guven, sinyaller: { ...input, frame: undefined, edges, guvenTuru: 'heuristic-not-calibrated' as const } };
}
