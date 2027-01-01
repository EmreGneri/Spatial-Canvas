import { cropChannels, type CropRect } from './crop.ts';
import { buildSilhouette } from './silhouette.ts';
import { BACKDROP_OPACITY, PHOTO_STEEP, sampleBilinear, sampleSurface } from './sampler.ts';
import type { ShellMeshData } from './mesh.ts';
import { YARICAP_BUYUME_MAKS } from '../splatGeometri.ts';
import { yuzRolyefiUygula, type YuzRolyefi } from './yuzRolyef.ts';

/**
 * Arka planın öznenin arkasında alabileceği en büyük derinlik payı, sığdırılmış dünya
 * biriminde. Metrik arka plan metrelerce geride kalır; öznenin [-1,1] sığdırmasıyla
 * çarpılınca onlarca birim uzağa gidip perspektifle dev, bulanık splatlara dönüşüyordu
 * (kullanıcı görsel geri bildirimi, 2026-10-24). Sıkıştırma ışın boyunca yapılır: sıra ve
 * izdüşüm korunur, yalnız uzaklık yumuşakça tavanlanır.
 */
export const ARKA_PLAN_PAYI = 1;

/** MoGe arayüzünün derinlik-kenarı eşiği (utils3d depth_edge rtol). */
export const KENAR_RTOL = 0.04;

/** Camera Z in metres; row-major K uses normalized image coordinates. */
export interface MetricPhotoGeometry {
  /** Göreli fotoğraf deneyinde başlangıç kamerası da kalibre edilir; eski MoGe görünüşü değişmez. */
  captureCamera?: boolean;
  depth: Float32Array;
  width: number;
  height: number;
  intrinsics: Float64Array;
  validMask: Uint8Array;
}

export function cropMetricPhotoGeometry(g: MetricPhotoGeometry, rect: CropRect): MetricPhotoGeometry {
  const d = cropChannels(g.depth, g.width, g.height, 1, rect);
  const validity = cropChannels(Float32Array.from(g.validMask), g.width, g.height, 1, rect);
  const k = g.intrinsics.slice();
  for (let i = 0; i < 3; i++) {
    k[i] *= g.width / d.width;
    k[i + 3] *= g.height / d.height;
  }
  k[2] -= rect.x0 / d.width;
  k[5] -= rect.y0 / d.height;
  return { ...g, depth: d.data, width: d.width, height: d.height, intrinsics: k, validMask: Uint8Array.from(validity.data) };
}

/**
 * YÜZ RÖLYEFİ metrik geometride (kullanıcı isteği, 2026-10-24: MoGe modunda yüz yassı
 * kalıyordu). yuzRolyefiUygula "büyük = yakın" doğrusal bir derinlik bekler; metrik Z'nin
 * negatifi tam budur. Birim: yüz derinliğinde 1 metre = fx_px / z_yüz piksel (yüz ağının
 * z'si x ile aynı ölçekte, pikselde). Çapa, eğim ve kafa elipsoidi mantığı aynen geçerli.
 */
export function metrikYuzRolyefi(g: MetricPhotoGeometry, rolyef: YuzRolyefi): MetricPhotoGeometry {
  const n = g.width * g.height;
  if (rolyef.rel.length !== n) return g;
  const gecerli = (i: number) => g.validMask[i] !== 0 && Number.isFinite(g.depth[i]) && g.depth[i] > 0;
  const yuz: number[] = [];
  for (let i = 0; i < n; i++) if (rolyef.agirlik[i] >= .999 && gecerli(i)) yuz.push(g.depth[i]);
  if (!yuz.length) return g;
  yuz.sort((a, b) => a - b);
  const zYuz = yuz[yuz.length >> 1];
  // yuzRolyefiUygula görüntü derinliği sözleşmesinde çalışır (0..1, büyük = yakın, kırpılır):
  // metrik Z doğrusal olarak [0,1]'e eşlenir; yakın tarafta rölyef için pay bırakılır.
  let zMin = Infinity, zMax = -Infinity;
  for (let i = 0; i < n; i++) if (gecerli(i)) { if (g.depth[i] < zMin) zMin = g.depth[i]; if (g.depth[i] > zMax) zMax = g.depth[i]; }
  const yakin = Math.max(1e-6, zMin - .5 * (zMax - zMin + zYuz * .2)), uzak = zMax;
  const S = uzak - yakin;
  if (!(S > 0)) return g;
  const birim = (S * g.intrinsics[0] * g.width) / zYuz;
  const d = new Float32Array(n);
  for (let i = 0; i < n; i++) d[i] = ((gecerli(i) ? g.depth[i] : zYuz) - uzak) / -S;
  const out = yuzRolyefiUygula(d, g.width, g.height, rolyef, birim);
  const depth = Float32Array.from(g.depth);
  for (let i = 0; i < n; i++) if (gecerli(i)) depth[i] = uzak - out[i] * S;
  return { ...g, depth };
}

export interface MetricPhotoProjection {
  scale: number;
  center: readonly [number, number, number];
  /** u/v both increase from the image's upper left. Invalid points are finite and transparent. */
  project(u: number, v: number, output: Float32Array, offset: number): void;
}

/**
 * Sample the photographed surface without the isolated subject's backing or opacity.
 * `photo`: keep the two sides of a depth step apart. Video depth is blurred there and has its own cleanup.
 */
export function createFullPhotoProjection(
  depth: Float32Array, width: number, height: number, worldHeight: number, depthRange: number,
  aspect = width / height, cameraDistance?: number, photo = false,
): MetricPhotoProjection {
  // Without `photo` the last argument is not read.
  const sample: typeof sampleSurface = photo ? sampleSurface : sampleBilinear;
  const worldWidth = worldHeight * aspect;
  return {
    center: [0, 0, 0],
    scale: 1,
    project(u, v, output, offset) {
      const d = sample(depth, width, height, u * width - .5, v * height - .5, height);
      const z = Math.max(-1, Math.min(1, (d - .5) * depthRange));
      // Shell materials have no point shader to apply the reference ray.
      const ray = cameraDistance ? 1 - z / cameraDistance : 1;
      output[offset] = (u - .5) * worldWidth * ray;
      output[offset + 1] = (.5 - v) * worldHeight * ray;
      output[offset + 2] = z;
      output[offset + 3] = 1;
    },
  };
}

/** One similarity transform preserves focal length and relative metric depth. */
export function createMetricPhotoProjection(
  g: MetricPhotoGeometry,
  displayDepth: Float32Array,
  mask?: Float32Array,
  fullScene = false,
): MetricPhotoProjection {
  const { width: w, height: h, depth, intrinsics: k, validMask } = g;
  if (w < 1 || h < 1 || depth.length !== w * h || validMask.length !== depth.length || displayDepth.length !== depth.length
    || k.length !== 9 || !Array.from(k).every(Number.isFinite) || k[0] <= 0 || k[4] <= 0
    || k[3] !== 0 || k[6] !== 0 || k[7] !== 0 || k[8] !== 1) {
    throw new RangeError('Invalid calibrated photo dimensions or normalized camera intrinsics');
  }
  const alpha = fullScene ? null : buildSilhouette(displayDepth, w, h, mask ?? null).alpha;
  const olcumlu = (i: number) => validMask[i] !== 0 && Number.isFinite(depth[i]) && depth[i] > 0;
  // DERİNLİK KENARI (MoGe'nin kendi `depth_edge` ayıklaması): 3×3 komşulukta en uzak/en yakın
  // oranı 1+KENAR_RTOL'u aşan piksel, iki yüzey arasında enterpole edilmiş "uçan" piksel
  // sayılır ve atılır. Bunlar maske içinde de olabilir; kamera ışını boyunca geriye uzanıp
  // yandan bakınca dev, bulanık splat şeritleri veriyordu (gerçek fotoğrafta ölçüldü: bu
  // pikseller medyan yarıçapın 75–190 katı).
  const kenar = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!olcumlu(i)) continue;
    let mn = depth[i], mx = depth[i];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const yy = y + dy, xx = x + dx;
      if (yy < 0 || yy >= h || xx < 0 || xx >= w) continue;
      const j = yy * w + xx;
      if (!olcumlu(j)) continue;
      if (depth[j] < mn) mn = depth[j]; else if (depth[j] > mx) mx = depth[j];
    }
    if (mx > mn * (1 + KENAR_RTOL)) kenar[i] = 1;
  }
  const valid = (i: number) => olcumlu(i) && !kenar[i];
  const point = (u: number, v: number, z: number): [number, number, number] => {
    const y = (v - k[5]) / k[4];
    return [((u - k[2] - k[1] * y) / k[0]) * z, -y * z, -z];
  };
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  // The foreground controls framing; background retains its measured position.
  // Mask-edge pixels can carry background depth (metres behind the subject); a Tukey
  // far fence on foreground Z keeps them from shrinking the subject (seen on DAVIS frames).
  const fg: number[] = [];
  for (let i = 0; i < w * h; i++) if (valid(i) && alpha && alpha[i] >= .5) fg.push(depth[i]);
  fg.sort((a, b) => a - b);
  const q1 = fg[Math.floor((fg.length - 1) * .25)] ?? 0, q3 = fg[Math.ceil((fg.length - 1) * .75)] ?? 0;
  const zLo = q1 - 3 * (q3 - q1), zHi = q3 + 3 * (q3 - q1);
  let count = 0;
  for (let pass = 0; pass < 2 && !count; pass++) {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!valid(i) || (alpha && pass === 0 && (alpha[i] < .5 || depth[i] < zLo || depth[i] > zHi))) continue;
      const p = point((x + .5) / w, (y + .5) / h, depth[i]);
      for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], p[a]); hi[a] = Math.max(hi[a], p[a]); }
      count++;
    }
  }
  const center: [number, number, number] = count ? lo.map((n, i) => n / 2 + hi[i] / 2) as [number, number, number] : [0, 0, 0];
  const limits = [2 * w / h, 2, 2];
  let scale = Infinity;
  if (count) for (let a = 0; a < 3; a++) if (hi[a] > lo[a]) scale = Math.min(scale, limits[a] / (hi[a] - lo[a]));
  if (!Number.isFinite(scale)) scale = 1;
  // Öznenin en uzak yüzü (metrik Z; kamera −Z'ye bakar, uzak = daha negatif).
  const zFg = count ? lo[2] : 0, pay = ARKA_PLAN_PAYI / scale;
  return {
    center, scale,
    project(u, v, output, offset) {
      output.fill(0, offset, offset + 4);
      const x = Math.max(0, Math.min(w - 1, u * w - .5)), y = Math.max(0, Math.min(h - 1, v * h - .5));
      const x0 = Math.floor(x), y0 = Math.floor(y), tx = x - x0, ty = y - y0;
      let z = 0, a = 0;
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        const weight = (dx ? tx : 1 - tx) * (dy ? ty : 1 - ty);
        if (weight <= 1e-12) continue;
        const i = Math.min(h - 1, y0 + dy) * w + Math.min(w - 1, x0 + dx);
        // Never interpolate across an unknown or non-positive metric sample.
        if (!valid(i)) return;
        z += depth[i] * weight;
        a += (alpha?.[i] ?? 1) * weight;
      }
      // Border texels repeat their measured ray as well as their Z; extending
      // only the ray would bend a tilted plane at the image boundary.
      const p = point((x + .5) / w, (y + .5) / h, z);
      // Arka plan: öznenin arkasındaki mesafe `pay`a yumuşakça tavanlanır (ışın boyunca).
      const geri = zFg - p[2];
      if (alpha && a < .5 && geri > 0 && p[2] < 0) {
        const hedef = zFg - pay * (1 - Math.exp(-geri / pay));
        const k = hedef / p[2];
        for (let axis = 0; axis < 3; axis++) p[axis] *= k;
      }
      for (let axis = 0; axis < 3; axis++) output[offset + axis] = (p[axis] - center[axis]) * scale;
      if (!output.subarray(offset, offset + 3).every(Number.isFinite)) { output.fill(0, offset, offset + 4); return; }
      output[offset + 3] = !alpha || a >= .5 ? 1 : BACKDROP_OPACITY;
    },
  };
}

export function sampleMetricPhotoPositions(projection: MetricPhotoProjection, gridSize: number): Float32Array {
  const out = new Float32Array(gridSize * gridSize * 4);
  for (let y = 0; y < gridSize; y++) for (let x = 0; x < gridSize; x++) {
    projection.project((x + .5) / gridSize, (y + .5) / gridSize, out, (y * gridSize + x) * 4);
  }
  return out;
}

/** Perspective rays create a nonuniform XYZ grid; constant XY derivatives are incorrect here. */
export function updateMetricPhotoSplatGeometry(home: Float32Array, grid: number, normalScale: Float32Array) {
  for (let y = 0; y < grid; y++) for (let x = 0; x < grid; x++) {
    const i = y * grid + x, o = i * 4;
    normalScale.set([0, 0, 1, 0], o);
    if (!home[o + 3]) continue;
    const neighbor = (nx: number, ny: number) => {
      if (nx < 0 || nx >= grid || ny < 0 || ny >= grid) return i;
      const j = ny * grid + nx, p = j * 4;
      if (!home[p + 3] || (home[p + 3] >= .5) !== (home[o + 3] >= .5)) return i;
      const xy = Math.hypot(home[p] - home[o], home[p + 1] - home[o + 1]);
      // A depth discontinuity is not a tangent connecting two surfaces.
      return Math.abs(home[p + 2] - home[o + 2]) <= 6 * xy ? j : i;
    };
    const left = neighbor(x - 1, y), right = neighbor(x + 1, y), top = neighbor(x, y - 1), bottom = neighbor(x, y + 1);
    const dx = [0,1,2].map(k => home[right * 4 + k] - home[left * 4 + k]);
    const dy = [0,1,2].map(k => home[bottom * 4 + k] - home[top * 4 + k]);
    const n = [dy[1]*dx[2]-dy[2]*dx[1],dy[2]*dx[0]-dy[0]*dx[2],dy[0]*dx[1]-dy[1]*dx[0]];
    const length = Math.hypot(...n);
    if (length) for (let k=0;k<3;k++) normalScale[o+k]=n[k]/length;
    // Yarıçap: komşuya yarı mesafe, ama ekran düzlemindeki ayak izinin en fazla
    // YARICAP_BUYUME_MAKS katı (splatGeometri ile aynı tavan) — dik yüzeyde dev diskler olmasın.
    let radius = 0, iz = 0;
    for (const j of [left,right,top,bottom]) if (j !== i) {
      radius = Math.max(radius, .5 * Math.hypot(home[j*4]-home[o],home[j*4+1]-home[o+1],home[j*4+2]-home[o+2]));
      iz = Math.max(iz, .5 * Math.hypot(home[j*4]-home[o],home[j*4+1]-home[o+1]));
    }
    normalScale[o+3] = iz > 0 ? Math.min(radius, iz * YARICAP_BUYUME_MAKS) : radius;
  }
}

/** Cells of the live shell grid, and the width of a depth step on it. */
const SHELL_GRID = 192, STEP_CELLS = 3;
/** A photo's shell: near the resolution of its depth map, so a contour is not a staircase from the side. */
export const PHOTO_SHELL_GRID = 384;
/** World depth of a photo's step up to which its two sides stay joined. */
const LOW_STEP = 0.2;

/**
 * Depth (1 = near) of a separated subject for a surface that the mask cuts later: the background, which is
 * not drawn, comes up to the back of the subject. The rim where the mask is wider than the subject's depth
 * otherwise stays metres behind as loose scraps from the side.
 */
export function subjectDepth(depth: Float32Array, mask: Float32Array): Float32Array {
  const inside = depth.filter((_, i) => mask[i] >= .5).sort();
  // The rim itself is part of the mask: its share of the pixels must not set the level.
  const back = inside[Math.floor(inside.length * .2)] ?? 0;
  return depth.map(d => Math.max(d, back));
}

/**
 * The observed metric surface receives a thin backing, never an invented body volume.
 * `fill`: a cell across a depth step is drawn on one of its two surfaces, moved along the rays of a camera
 * at (0, 0, cameraDistance): no hole from the front, no curtain from the side. Left out: the cell is dropped.
 * `steepOnly`: a photo's grid is twice as fine, where the side of a nose looks like a blurred step: only the
 * cells that would be dropped are filled.
 * `only`: nothing but what splats, which draw the surfaces themselves, leave open from the side: depth steps and
 * the slopes on which they lie apart. Not for the front view: a cell there has the colour behind the step, so that
 * no outline of the subject stays on the background.
 */
export function buildMetricPhotoShell(projection: MetricPhotoProjection, gridSize = 192,
  fill?: { cameraDistance: number; near: boolean; steepOnly?: boolean; only?: boolean }): ShellMeshData | null {
  // The same widths of the picture on every grid.
  const fine = Math.max(1, Math.round(gridSize / SHELL_GRID)), stepCells = STEP_CELLS * fine;
  const side = gridSize + 1, count = side * side, all = count * (fill ? 3 : 2);
  const samples = new Float32Array(count * 4);
  const positions = new Float32Array(all * 3), uvs = new Float32Array(all * 2);
  const normals = new Float32Array(all * 3), shell = new Float32Array(all);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const i = y * side + x, u = x / gridSize, v = y / gridSize;
    projection.project(u, v, samples, i * 4);
    for (let back = 0; back < 2; back++) {
      const j = i + back * count;
      positions.set(samples.subarray(i * 4, i * 4 + 3), j * 3);
      positions[j * 3 + 2] -= back * .005;
      uvs.set([u, 1 - v], j * 2);
      shell[j] = 1 - back;
    }
  }
  // A grid edge belongs to its first vertex: right, down-left or down. At most two triangles share it.
  const indices = new Uint32Array(gridSize * gridSize * 12 + side * side * 18);
  const uses = new Uint8Array(count * 3), first = new Uint32Array(count * 6);
  let filled = 0, listed = 0;
  /**
   * Distance across the picture. Along the camera rays a depth step also moves sideways, more so away from the
   * centre: compared with that, no step out there was ever steep. A photo compares with the grid itself.
   */
  const across = (u: number, v: number) => {
    const ru = fill?.steepOnly ? 1 - samples[u * 4 + 2] / fill.cameraDistance : 1;
    const rv = fill?.steepOnly ? 1 - samples[v * 4 + 2] / fill.cameraDistance : 1;
    const dx = samples[u * 4] / ru - samples[v * 4] / rv, dy = samples[u * 4 + 1] / ru - samples[v * 4 + 1] / rv;
    return Math.sqrt(dx * dx + dy * dy);
  };
  const leans = (u: number, v: number) => Math.abs(samples[v * 4 + 2] - samples[u * 4 + 2]) > across(u, v);
  /** A depth jump does not join two surfaces (same rule as the splat neighbours): no stretched curtain from the side. */
  const torn = (u: number, v: number) => {
    const dz = samples[v * 4 + 2] - samples[u * 4 + 2], run = across(u, v);
    if (fill?.steepOnly) {
      if (Math.abs(dz) <= PHOTO_STEEP * run) return false;
      // A mirror or a wall seen along its length is as steep, but goes on: 1 % of the picture further each way.
      const step = v - u;
      let from = u, to = v, cells = 1;
      const next = (at: number, by: number) => {
        const j = at + by;
        if (j < 0 || j >= count || Math.abs(j % side - at % side) > 1) return at;
        cells++;
        return j;
      };
      let height = Math.abs(dz), low = u, high = v;
      for (let k = 0; k < 2 * fine; k++) {
        from = next(from, -step); to = next(to, step);
        if (k < fine) {
          height = Math.max(height, Math.abs(samples[to * 4 + 2] - samples[from * 4 + 2]));
          low = from; high = to;
        }
      }
      // Near the foot or the top of such a slope only one side goes on, without the landing of a second step.
      const goesOn = (a: number, b: number) => (samples[b * 4 + 2] - samples[a * 4 + 2]) / dz > 0.5 * fine;
      if (goesOn(v, high) && goesOn(high, to) || goesOn(low, u) && goesOn(from, low)) return false;
      // No layer is drawn behind a low step (hiddenSurface.ts): torn, the view would go through it.
      return height > LOW_STEP && (samples[to * 4 + 2] - samples[from * 4 + 2]) / dz < 0.7 * cells;
    }
    if (Math.abs(dz) > 6 * run) return true;
    // Not on a separated subject: its background is already close behind it, and a nose or cheek is as steep.
    if (!fill || fill.near || Math.abs(dz) < 2.5 * run) return false;
    // A silhouette step blurred over two or three cells is as steep as street-level ground, but it ends:
    // the ground goes on at the same slope two cells further each way.
    const step = v - u, from = u - 2 * step, to = v + 2 * step;
    if (from < 0 || to < 0 || from >= count || to >= count || Math.abs(from % side - to % side) > 5) return false;
    return (samples[to * 4 + 2] - samples[from * 4 + 2]) / dz < 3.5;
  };
  const edge = (u: number, v: number) => {
    const low = Math.min(u, v), step = Math.abs(u - v), key = low * 3 + (step === 1 ? 0 : step === side ? 2 : 1);
    if (!uses[key]++) { first[listed++] = u; first[listed++] = v; }
  };
  // Third vertex block: every sample moved to the farthest (nearest) surface around it. Depth steps are
  // two or three cells wide, so the cell's own corners would leave slats between the surfaces.
  let copied: Uint32Array | null = null;
  /** Corners of their own, four numbers each: the samples that give the camera ray, the depth, the colour and the normal. */
  const extra: number[] = [];
  if (fill) {
    copied = new Uint32Array(count);
    const rows = new Uint32Array(count);
    const better = (a: number, b: number) => samples[a * 4 + 2] !== samples[b * 4 + 2]
      && (samples[a * 4 + 2] > samples[b * 4 + 2]) === fill.near;
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
      let best = y * side + x;
      for (let q = Math.max(0, x - stepCells); q <= Math.min(gridSize, x + stepCells); q++) if (better(y * side + q, best)) best = y * side + q;
      rows[y * side + x] = best;
    }
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
      const v = y * side + x, j = v + 2 * count;
      let best = rows[v];
      for (let q = Math.max(0, y - stepCells); q <= Math.min(gridSize, y + stepCells); q++) if (better(rows[q * side + x], best)) best = rows[q * side + x];
      const z = samples[best * 4 + 2], ray = (1 - z / fill.cameraDistance) / (1 - samples[v * 4 + 2] / fill.cameraDistance);
      positions[j * 3] = samples[v * 4] * ray; positions[j * 3 + 1] = samples[v * 4 + 1] * ray; positions[j * 3 + 2] = z;
      uvs.set(uvs.subarray(v * 2, v * 2 + 2), j * 2);
      shell[j] = 1;
      copied[v] = best;
    }
  }
  const triangle = (a: number, b: number, c: number) => {
    if (samples[a * 4 + 3] < .5 || samples[b * 4 + 3] < .5 || samples[c * 4 + 3] < .5) return;
    if (torn(a, b) || torn(b, c) || torn(c, a)) {
      if (!fill) return;
      if (fill.only) { for (const v of [a, b, c]) extra.push(v, copied![v], copied![v], copied![v]); return; }
      const far = (v: number) => samples[copied![v] * 4 + 2];
      const last = far(a) <= far(b) && far(a) <= far(c) ? a : far(b) <= far(c) ? b : c;
      // Joined, far sides that lie apart (hair before an arm before a wall) would be a curtain between them.
      if (fill.steepOnly && Math.max(far(a), far(b), far(c)) - far(last) > .03) for (const v of [a, b, c]) extra.push(v, copied![last], v, copied![last]);
      else for (const v of [a, b, c]) indices[filled++] = v + 2 * count;
      return;
    }
    const slope = (fill?.only || fill?.steepOnly) && (leans(a, b) || leans(b, c) || leans(c, a));
    if (!fill?.only || slope) {
      indices[filled++] = a; indices[filled++] = b; indices[filled++] = c;
    }
    // Beyond 45 degrees a photo's surface is soon seen from behind, where the backing would stand before the scene
    // as a dark slab: the wall of a room, the far side of an arm. Left out, the view goes through.
    if (!fill?.only && !(fill?.steepOnly && slope)) {
      indices[filled++] = c + count; indices[filled++] = b + count; indices[filled++] = a + count;
    }
    // The walls between both sides close a cut-out figure. Around every part of a whole photo they are a dotted dark line.
    if (!fill?.steepOnly) { edge(a, b); edge(b, c); edge(c, a); }
    // Front normals use only the observed surface; backing and walls cannot soften its contour.
    const x = positions[a * 3], y = positions[a * 3 + 1], z = positions[a * 3 + 2];
    const bx = positions[b * 3] - x, by = positions[b * 3 + 1] - y, bz = positions[b * 3 + 2] - z;
    const cx = positions[c * 3] - x, cy = positions[c * 3 + 1] - y, cz = positions[c * 3 + 2] - z;
    const nx = by * cz - bz * cy, ny = bz * cx - bx * cz, nz = bx * cy - by * cx;
    normals[a * 3] += nx; normals[a * 3 + 1] += ny; normals[a * 3 + 2] += nz;
    normals[b * 3] += nx; normals[b * 3 + 1] += ny; normals[b * 3 + 2] += nz;
    normals[c * 3] += nx; normals[c * 3 + 1] += ny; normals[c * 3 + 2] += nz;
  };
  for (let y = 0; y < gridSize; y++) for (let x = 0; x < gridSize; x++) {
    const a = y * side + x, b = a + 1, c = a + side, d = c + 1;
    triangle(a,c,b); triangle(b,c,d);
  }
  if (!filled && !extra.length) return null;
  for (let i=0;i<count;i++) {
    const x = normals[i*3], y = normals[i*3+1], z = normals[i*3+2], length = Math.sqrt(x*x+y*y+z*z);
    for(let k=0;k<3;k++) { normals[i*3+k] = length ? normals[i*3+k]/length : Number(k===2); normals[(i+count)*3+k]=-normals[i*3+k]; }
  }
  if (copied) for (let v = 0; v < count; v++) normals.set(normals.subarray(copied[v] * 3, copied[v] * 3 + 3), (v + 2 * count) * 3);
  /** The nearest sample on the surface behind `v`, and one farther out on it. */
  const beside = (v: number) => {
    const level = samples[copied![v] * 4 + 2] + .1, x = v % side, y = (v - x) / side;
    let best = copied![v], distance = Infinity;
    for (let q = Math.max(0, y - stepCells); q <= Math.min(gridSize, y + stepCells); q++)
      for (let p = Math.max(0, x - stepCells); p <= Math.min(gridSize, x + stepCells); p++) {
        const d = (p - x) ** 2 + (q - y) ** 2;
        if (d < distance && samples[(q * side + p) * 4 + 2] < level) { best = q * side + p; distance = d; }
      }
    const dx = best % side - x, dy = (best - best % side) / side - y, px = x + dx * 4, py = y + dy * 4, out = py * side + px;
    return [best, px >= 0 && py >= 0 && px <= gridSize && py <= gridSize && samples[out * 4 + 2] < level ? out : best];
  };
  const drop = (v: number) => samples[v * 4 + 2] - samples[copied![v] * 4 + 2];
  for (let i = 0; i < listed; i += 2) {
    const a = first[i], b = first[i + 1], low = Math.min(a, b), step = Math.abs(a - b);
    if (uses[low * 3 + (step === 1 ? 0 : step === side ? 2 : 1)] !== 1) continue;
    // A video has no layer behind its steps (hiddenSurface.ts): the colour of the surface behind goes from the edge
    // down to that surface, along the camera rays. Nothing from the front, no black hole from the side.
    if (fill && !fill.near && !fill.steepOnly && Math.min(drop(a), drop(b)) > .06) {
      const [ca, oa] = beside(a), [cb, ob] = beside(b);
      const A = [a, a, oa, ca], B = [b, b, ob, cb], a1 = [a, copied![a], ca, ca], b1 = [b, copied![b], cb, cb];
      extra.push(...B, ...A, ...a1, ...B, ...a1, ...b1);
    } else if (!fill?.only) for (const v of [b, a, a + count, b, a + count, b + count]) indices[filled++] = v;
  }
  if (!extra.length) return { positions,uvs,normals,shell,indices:indices.slice(0,filled) };
  const more = extra.length / 4, longer = (a: Float32Array, size: number) => { const out = new Float32Array(a.length + more * size); out.set(a); return out; };
  const p = longer(positions, 3), t = longer(uvs, 2), m = longer(normals, 3), s = longer(shell, 1);
  const list = new Uint32Array(filled + more);
  list.set(indices.subarray(0, filled));
  for (let k = 0; k < more; k++) {
    const v = extra[k * 4], colour = extra[k * 4 + 2], from = extra[k * 4 + 3], j = all + k, z = samples[extra[k * 4 + 1] * 4 + 2];
    const ray = (1 - z / fill!.cameraDistance) / (1 - samples[v * 4 + 2] / fill!.cameraDistance);
    p.set([samples[v * 4] * ray, samples[v * 4 + 1] * ray, z], j * 3);
    t.set(uvs.subarray(colour * 2, colour * 2 + 2), j * 2);
    m.set(normals.subarray(from * 3, from * 3 + 3), j * 3);
    s[j] = 1;
    list[filled + k] = j;
  }
  return { positions: p, uvs: t, normals: m, shell: s, indices: list };
}
