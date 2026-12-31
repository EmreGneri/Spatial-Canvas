import { bakanKamera, kameraMerkezi, yorunge, type GsKamera } from '../engine/reconstruction/egitim3dgs.ts';
import { aciklik, erisilebilirAlan, serbestAdim, type BosAlan } from '../engine/reconstruction/bosAlan.ts';

/** Use a non-passive listener so zooming the training canvas never scrolls the page. */
export function bindWheelZoom(
  canvas: HTMLCanvasElement,
  zoom: (factor: number) => void,
): () => void {
  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    if (event.deltaY === 0) return;
    const pixels = event.deltaY * (
      event.deltaMode === 1 ? 16 :
      event.deltaMode === 2 ? canvas.clientHeight : 1
    );
    zoom(Math.exp(Math.max(-2, Math.min(2, pixels * 0.0015))));
  };
  canvas.addEventListener('wheel', onWheel, { passive: false });
  return () => canvas.removeEventListener('wheel', onWheel);
}

/** Keep the camera outside the pivot and within a navigable distance. */
export function boundedZoomFactor(distance: number, homeDistance: number, requested: number): number {
  if (!(distance > 0) || !(homeDistance > 0) || !Number.isFinite(requested)) return 1;
  const next = Math.max(homeDistance * 0.03, Math.min(homeDistance * 30, distance * requested));
  return next / distance;
}

type Vec3 = [number, number, number];
export interface FlyAxes { forward: number; right: number; vertical: number }

/** Held `KeyboardEvent.code`s -> movement axes; opposite keys cancel. Q/E avoid Space/Shift, which scroll or select. */
export function flyAxes(keys: ReadonlySet<string>): FlyAxes {
  const axis = (plus: string, minus: string) => (keys.has(plus) ? 1 : 0) - (keys.has(minus) ? 1 : 0);
  return { forward: axis('KeyW', 'KeyS'), right: axis('KeyD', 'KeyA'), vertical: axis('KeyE', 'KeyQ') };
}

/** Seconds in which the walk reaches most of a new speed; also how long it takes to stop. */
const FLY_YUMUSAMA = 0.12;

/** Next velocity from the held keys: eased, so starting and stopping do not jerk. 1 = normal speed. */
export function flyHizi(v: FlyAxes, axes: FlyAxes, boost: number, dt: number): FlyAxes {
  const o = boost / Math.max(1, Math.hypot(axes.forward, axes.right, axes.vertical));
  const k = 1 - Math.exp(-dt / FLY_YUMUSAMA);
  const yakin = (a: number, b: number) => { const n = a + (b * o - a) * k; return Math.abs(n) < 0.01 && b === 0 ? 0 : n; };
  return { forward: yakin(v.forward, axes.forward), right: yakin(v.right, axes.right), vertical: yakin(v.vertical, axes.vertical) };
}

/**
 * Free-fly bound: the training-camera volume. Outside it the splat has no
 * photographic evidence and degrades to fog and floaters (measured on the
 * lighthouse orbit: 25 deg past the arc end the subject is warped, 60 deg past
 * it is unrecognisable, while a close-up between the cameras and the subject
 * stays sharp). The volume is the fan of triangles (cam_i, cam_i+1, pivot) in
 * capture order, so the space between the cameras and what they looked at is
 * free; `pay` is the margin around it, tapering toward the pivot.
 */
export interface FlySiniri {
  ucgenler: [Vec3, Vec3, Vec3][]; pay: number; olcek: number;
  /** The margin tapers toward it; null (forward path) = no taper. */
  pivot: Vec3 | null;
  /** Walk: the margin downwards from the walked line; `pay` is then sideways and upwards. */
  dikey?: number;
}

/** Margin as a fraction of the median camera-to-pivot distance (lighthouse
 *  orbit: 0.4 of it past the arc end still reads, 0.9 does not). */
export const FLY_PAY = 0.35;
/** Forward path: margin around the walked line as a fraction of its length.
 *  A walk only sees along its line; forest walk 3679072 is smeared 15% of the
 *  path length to the side (T1 `stepL/R`). On the street walk 9834836 (CPU
 *  render of the trained scene, 2026-12-31) 12% still reads, 20% is smeared on one side. */
export const YOL_PAY = 0.12;
/** The same margin in the point cloud: what was not filmed is an empty hole there, not a smear. */
export const YOL_PAY_NOKTA = 0.3;
/** The walk goes on this far past the last camera, which filmed the way ahead (9834836: 30% reads, 60% does not). */
export const YOL_ILERI = 0.2;
/** Down from the walked line. The eye is close to the ground (9834836: 5.5% of the path length). */
const YOL_DIKEY = 0.04;
/** A path must reach this fraction of the median camera-to-pivot distance.
 *  Measured walks: forest 3679072 reaches 2.22 (path length / distance 2.24),
 *  Pixabay 29721 has path length / distance 1.06;
 *  body sway of a few cm at a subject 1-3 m away stays under 0.05. */
export const YOL_MIN = 0.2;

/** Bound for a scene whose capture is unknown: a ball around its middle. */
export function kureSiniri(pivot: Vec3, yaricap: number): FlySiniri {
  return { ucgenler: [[pivot, pivot, pivot]], pay: yaricap, olcek: yaricap / 4, pivot: null };
}

export function flySiniri(kameralar: Vec3[], pivot: Vec3, tur: CekimTuru = 'yorunge', yolPayi = YOL_PAY): FlySiniri {
  if (tur === 'yol' && kameralar.length >= 2) {
    // The pivot of a walk is a far background point; the fan to it would
    // cover the whole unseen forest. Bound = the walked line itself.
    const ucgenler = kameralar.slice(1).map((c, i): [Vec3, Vec3, Vec3] => [kameralar[i], c, c]);
    const L = ucgenler.reduce((s, [a, b]) => s + Math.hypot(...fark(b, a)), 0) || 1;
    // Onwards in the direction of the last tenth, so it keeps the slope of the street.
    const son = kameralar[kameralar.length - 1];
    const yon = fark(son, kameralar[kameralar.length - 1 - Math.max(1, Math.round(kameralar.length / 10))]);
    const k = YOL_ILERI * L / (Math.hypot(...yon) || 1);
    const uc: Vec3 = [son[0] + k * yon[0], son[1] + k * yon[1], son[2] + k * yon[2]];
    ucgenler.push([son, uc, uc]);
    return { ucgenler, pay: yolPayi * L, dikey: YOL_DIKEY * L, olcek: L / 4, pivot: null };
  }
  const d = kameralar.map((c) => Math.hypot(c[0] - pivot[0], c[1] - pivot[1], c[2] - pivot[2])).sort((a, b) => a - b);
  const olcek = d.length ? d[(d.length - 1) >> 1] : 1;
  const ucgenler: [Vec3, Vec3, Vec3][] = kameralar.length < 2
    ? kameralar.map((c) => [c, c, pivot])
    : kameralar.slice(1).map((c, i) => [kameralar[i], c, pivot]);
  return { ucgenler: ucgenler.length ? ucgenler : [[pivot, pivot, pivot]], pay: FLY_PAY * olcek, olcek, pivot };
}

// ── capture shape ─────────────────────────────────────────────────────────

export type CekimTuru = 'yorunge' | 'yol' | 'karma';
type Poz = Pick<GsKamera, 'R' | 't'>;
const bakis = (k: Poz): Vec3 => [k.R[6], k.R[7], k.R[8]];

/**
 * Orbit, forward path or mixed, from the training poses in capture order:
 * the median |cos| between where the camera moved (over ~10% of the capture,
 * so handheld bob cancels) and where it looked. An orbit moves sideways (~0),
 * a walk moves where it looks (~1). Fewer than 3 cameras, or a camera that
 * never gets farther than `YOL_MIN` × the median camera-to-pivot distance
 * from where it started (standing still, swaying, panning), keeps the orbit
 * default.
 */
export function cekimTuru(pozlar: readonly Poz[], pivot: Vec3): CekimTuru {
  const n = pozlar.length;
  if (n < 3) return 'yorunge';
  const C = pozlar.map((p) => kameraMerkezi(p as GsKamera));
  const d = C.map((c) => Math.hypot(...fark(c, pivot))).sort((a, b) => a - b);
  const kapsam = Math.max(...C.map((c) => Math.hypot(...fark(c, C[0]))));
  if (!(kapsam > YOL_MIN * d[(n - 1) >> 1])) return 'yorunge';
  const k = Math.max(1, Math.round(n / 10));
  const kos: number[] = [];
  for (let i = 0; i + k < n; i++) {
    const m = fark(C[i + k], C[i]);
    const lm = Math.hypot(...m);
    const d = bakis(pozlar[i]).map((v, j) => v + bakis(pozlar[i + k])[j]) as Vec3;
    const ld = Math.hypot(...d);
    if (lm > 0 && ld > 0) kos.push(Math.abs(ic(m, d)) / (lm * ld));
  }
  if (!kos.length) return 'yorunge';
  kos.sort((a, b) => a - b);
  const med = kos[(kos.length - 1) >> 1];
  return med > 0.8 ? 'yol' : med < 0.5 ? 'yorunge' : 'karma';
}

/**
 * Camera on the recorded path at arc-length fraction `s` (0 = first frame,
 * 1 = last): centres and view directions are averaged over ~±10% of the
 * capture so handheld bob and glances do not shake the view, and the horizon
 * is levelled. It looks where the camera looked while walking.
 */
export function yolKamerasi(pozlar: readonly GsKamera[], yukari: Vec3, s: number): GsKamera {
  const n = pozlar.length;
  const w = Math.max(1, Math.round(n / 10));
  const ort = (A: Vec3[], i: number): Vec3 => {
    const lo = Math.max(0, i - w), hi = Math.min(n - 1, i + w), m = hi - lo + 1;
    const o: Vec3 = [0, 0, 0];
    for (let j = lo; j <= hi; j++) for (let a = 0; a < 3; a++) o[a] += A[j][a] / m;
    return o;
  };
  const Craw = pozlar.map(kameraMerkezi), Fraw = pozlar.map(bakis);
  const C = Craw.map((_, i) => ort(Craw, i)), F = Fraw.map((_, i) => ort(Fraw, i));
  const L = [0];
  for (let i = 1; i < n; i++) L.push(L[i - 1] + Math.hypot(...fark(C[i], C[i - 1])));
  const hedef = Math.min(1, Math.max(0, s)) * L[n - 1];
  let j = 0;
  while (j < n - 2 && L[j + 1] < hedef) j++;
  const seg = n > 1 ? L[j + 1] - L[j] : 0;
  const u = seg > 0 ? Math.min(1, (hedef - L[j]) / seg) : 0;
  const b = Math.min(n - 1, j + 1);
  const lerp = (A: Vec3[]): Vec3 => [0, 1, 2].map((a) => A[j][a] + (A[b][a] - A[j][a]) * u) as Vec3;
  return bakanKamera(pozlar[u < 0.5 ? j : b], lerp(C), lerp(F), yukari);
}

const fark = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const ic = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const dis = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

function segmentteEnYakin(p: Vec3, a: Vec3, b: Vec3): Vec3 {
  const ab = fark(b, a);
  const L = ic(ab, ab);
  const t = L > 0 ? Math.max(0, Math.min(1, ic(fark(p, a), ab) / L)) : 0;
  return [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t];
}

function ucgendeEnYakin(p: Vec3, [a, b, c]: [Vec3, Vec3, Vec3]): Vec3 {
  const ab = fark(b, a), ac = fark(c, a);
  const n = dis(ab, ac);
  const nn = ic(n, n);
  if (nn > 1e-12 * ic(ab, ab) * ic(ac, ac) && nn > 0) {
    const k = ic(fark(p, a), n) / nn;
    const q: Vec3 = [p[0] - n[0] * k, p[1] - n[1] * k, p[2] - n[2] * k];
    if (ic(dis(ab, fark(q, a)), n) >= 0 && ic(dis(fark(c, b), fark(q, b)), n) >= 0 && ic(dis(fark(a, c), fark(q, c)), n) >= 0) return q;
  }
  let best = a, bd = Infinity;
  for (const e of [segmentteEnYakin(p, a, b), segmentteEnYakin(p, b, c), segmentteEnYakin(p, c, a)]) {
    const d = ic(fark(p, e), fark(p, e));
    if (d < bd) { bd = d; best = e; }
  }
  return best;
}

/** Nearest point of the camera volume, the distance to it and the margin
 *  there. The margin tapers toward the pivot (to 10% at it): the pivot sits on
 *  the subject, and a full margin there let Q/E sink into the lighthouse. A
 *  forward path has no subject pivot, so no taper. */
function hacmeEnYakin(p: Vec3, sinir: FlySiniri): [Vec3, number, number] {
  let best: Vec3 = p, bd = Infinity;
  for (const t of sinir.ucgenler) {
    const q = ucgendeEnYakin(p, t);
    const d = Math.hypot(...fark(p, q));
    if (d < bd) { bd = d; best = q; }
  }
  const pay = sinir.pivot
    ? sinir.pay * Math.max(0.1, Math.min(1, Math.hypot(...fark(best, sinir.pivot)) / sinir.olcek))
    : sinir.pay;
  return [best, bd, pay];
}

/**
 * Free-fly bound from the reconstructed empty-space grid (`bosAlan.ts`),
 * used instead of the camera-volume fan/segment (`FlySiniri`) once a
 * training run has one: the clearance grid (`aciklik`, an O(voxel count)
 * Euclidean distance transform) is expensive enough to compute once and
 * reuse across every `flyStep` call, not per frame.
 */
export interface BosAlanSiniri {
  alan: BosAlan;
  /** `aciklik(alan)`, precomputed once. */
  aciklik: Float32Array;
  /** Minimum clearance a step may land in (`oran` × `birim`). */
  yaricap: number;
  /** Camera-seeded reachable free space (`erisilebilirAlan`, same `yaricap`),
   *  when seeds were given: steps must also stay inside it. An extra
   *  constraint on top of the confidence gate, not a collision guarantee. */
  erisilebilir?: Uint8Array;
}

/**
 * Precomputes the clearance grid for `alan` and turns a fraction of the
 * capture's own scale into a world-unit radius: `birim` is the path length
 * for a forward walk (`FlySiniri.pay` is a fraction of it, so a comparable
 * fraction here reads the same way) or the median camera-to-pivot distance
 * for an orbit (`FlySiniri.olcek`) — the caller passes whichever matches
 * the capture, since `bosAlan.ts` carries no capture shape of its own.
 */
export function bosAlanSiniri(
  alan: BosAlan, birim: number, oran = 0.02, tohumlar?: readonly Vec3[],
): BosAlanSiniri {
  const ac = aciklik(alan), yaricap = oran * birim;
  return { alan, aciklik: ac, yaricap,
    ...(tohumlar ? { erisilebilir: erisilebilirAlan(alan, tohumlar, yaricap, ac) } : {}) };
}

/**
 * Translate without rotating: forward/right follow the camera (R rows 2 and 0,
 * COLMAP x right, z forward), vertical follows world up so rising never drifts
 * sideways on a tilted view. Without `bos`, the centre stays within `pay` of
 * the camera volume, sliding along its surface; a camera already outside
 * (orbit zooms out further) may only move closer, so entering fly mode never
 * snaps the pose. With `bos`, the bound is the reconstructed empty space
 * instead (`serbestAdim`): the centre may reach `next` only through voxels
 * that are `'bos'` with clearance ≥ `bos.yaricap`, sliding along the nearest
 * such surface otherwise (`sinir` is then unused, but still required so
 * callers do not need to special-case the switch). `gozHizasi` keeps the height: forward and right follow the
 * ground, so looking down while walking does not sink the camera. On a recorded walk that is the height over the
 * walked line, because streets slope.
 */
export function flyStep(
  k: GsKamera, axes: FlyAxes, distance: number, sinir: FlySiniri, up: Vec3, bos?: BosAlanSiniri, gozHizasi = false,
): GsKamera {
  const len = Math.hypot(axes.forward, axes.right, axes.vertical);
  if (!(len > 0) || !(distance > 0)) return k;
  const s = distance / len;
  const C = kameraMerkezi(k);
  const satir = (r: number): Vec3 => {
    const v: Vec3 = [k.R[r], k.R[r + 1], k.R[r + 2]];
    if (!gozHizasi) return v;
    const d = ic(v, up) / ic(up, up);
    const yatay: Vec3 = [v[0] - d * up[0], v[1] - d * up[1], v[2] - d * up[2]];
    const l = Math.hypot(...yatay);
    return l > 1e-3 ? [yatay[0] / l, yatay[1] / l, yatay[2] / l] : v; // straight up or down: no level direction
  };
  const ileri = satir(6), sag = satir(0);
  const next = [0, 1, 2].map((i) =>
    C[i] + s * (axes.forward * ileri[i] + axes.right * sag[i] + axes.vertical * up[i])) as Vec3;
  let C2: Vec3;
  if (bos) {
    C2 = serbestAdim(bos.alan, bos.aciklik, C, next, bos.yaricap, bos.erisilebilir);
  } else if (sinir.dikey !== undefined) {
    C2 = yolAdimi(C, next, sinir, sinir.dikey, up, gozHizasi && axes.vertical === 0);
  } else {
    // Distances in units of the local margin: > 1 is outside the bound.
    const [P, d, pay] = hacmeEnYakin(next, sinir);
    const [, dC, payC] = hacmeEnYakin(C, sinir);
    const limit = Math.max(1, dC / payC);
    C2 = (d > limit * pay ? next.map((v, i) => P[i] + (v - P[i]) * (limit * pay / d)) : next) as Vec3;
  }
  const t = [0, 1, 2].map((r) => -(k.R[r * 3] * C2[0] + k.R[r * 3 + 1] * C2[1] + k.R[r * 3 + 2] * C2[2]));
  return { ...k, t };
}

/** One step along a recorded walk: sideways and up within `pay`, down within `dikey` of the line, each on its own, so
 *  leaning on one limit never moves the camera along the other. The nearest place on the line is looked up on the map
 *  (heights ignored): it then stays put while only the height is corrected. `hizala` keeps the height over the line. */
function yolAdimi(C: Vec3, next: Vec3, sinir: FlySiniri, dikey: number, up: Vec3, hizala: boolean): Vec3 {
  const l = Math.hypot(...up);
  const u: Vec3 = [up[0] / l, up[1] / l, up[2] / l];
  const yatay = (v: Vec3): Vec3 => { const h = ic(v, u); return [v[0] - h * u[0], v[1] - h * u[1], v[2] - h * u[2]]; };
  const ayir = (p: Vec3) => {
    let en = { P: p, h: 0, yan: [0, 0, 0] as Vec3, d: Infinity };
    for (const [a, b] of sinir.ucgenler) {
      const ab = fark(b, a), duz = yatay(ab), L = ic(duz, duz);
      const t = L > 0 ? Math.max(0, Math.min(1, ic(fark(p, a), duz) / L)) : 0;
      const P: Vec3 = [a[0] + t * ab[0], a[1] + t * ab[1], a[2] + t * ab[2]];
      const v = fark(p, P), yan = yatay(v), d = Math.hypot(...yan);
      if (d < en.d) en = { P, h: ic(v, u), yan, d };
    }
    return en;
  };
  // A camera already outside (orbit, narrower bound switched on) may only move closer.
  const a = ayir(C), b = ayir(next);
  const k = b.d > 0 ? Math.min(1, Math.max(sinir.pay, a.d) / b.d) : 1;
  const h = Math.max(Math.min(-dikey, a.h), Math.min(Math.max(sinir.pay, a.h), hizala ? a.h : b.h));
  return [0, 1, 2].map((i) => b.P[i] + k * b.yan[i] + h * u[i]) as Vec3;
}

/** When the free-space grid is active it is the movement authority. Falling
 *  back to the broader camera volume after a blocked grid step would bypass
 *  unknown or occupied voxels. */
export function flyStepBirlesik(
  k: GsKamera, axes: FlyAxes, distance: number, sinir: FlySiniri, up: Vec3, bos?: BosAlanSiniri, gozHizasi = false,
): GsKamera {
  return flyStep(k, axes, distance, sinir, up, bos, gozHizasi);
}

/** FPS look: orbit around the camera's own centre; pitch that would pass `limit` or flip the view is dropped. */
export function lookAround(k: GsKamera, up: Vec3, yaw: number, pitch: number, limit = (85 * Math.PI) / 180): GsKamera {
  const C = kameraMerkezi(k);
  const next = yorunge(k, C, up, yaw, pitch);
  const n = Math.hypot(...up);
  const elevation = (m: GsKamera) => Math.asin(Math.max(-1, Math.min(1, (m.R[6] * up[0] + m.R[7] * up[1] + m.R[8] * up[2]) / n)));
  const upright = -(next.R[3] * up[0] + next.R[4] * up[1] + next.R[5] * up[2]) > 0;
  const e = Math.abs(elevation(next));
  return upright && (e <= limit || e <= Math.abs(elevation(k))) ? next : yorunge(k, C, up, yaw, 0);
}
