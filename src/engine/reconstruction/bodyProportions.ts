import type { YuzRolyefi } from './yuzRolyef.ts';

/** Kept above the true thickness: from the front, exact proportions read as flat. */
const EMPHASIS = 1.25;
/** Without a face: nearest to farthest part of a subject, in units of the square root of its area. */
const PLAUSIBLE = 0.8;
/**
 * How far the face stands before the throat and upper chest below it, in face heights. In 46 measurements
 * (23 photos, both models) every value up to 0.92 was usable, and all six above 0.95 were wrong: the reference
 * had 0.3 to 0.7 there. Only those are pulled back, to NECK: half by thinning the whole subject, half by moving
 * the head. A picture without a chest has nothing to move the head over; there only the thinning, to BUST.
 */
const NECK_LIMIT = 0.95, NECK = 0.5, BUST = 0.7;
/** From this many times the silhouette's guess on, the thickness of the unseparated scene counts instead. */
const FLAT = 1.35;
/** World z ends at -1 and 1, and the sampler's bulge adds a tenth: beyond this a fingertip would be cut flat. */
const MAX_SPAN = 1.8;

/** Middle 80 % of the values once their own plane (the tilt of the head) is removed. */
function relief(values: number[], xs: number[], ys: number[]): number {
  const n = values.length, mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / n;
  const mx = mean(xs), my = mean(ys), mv = mean(values);
  let xx = 0, xy = 0, yy = 0, xv = 0, yv = 0;
  for (let i = 0; i < n; i++) {
    const x = xs[i] - mx, y = ys[i] - my, v = values[i] - mv;
    xx += x * x; xy += x * y; yy += y * y; xv += x * v; yv += y * v;
  }
  const det = xx * yy - xy * xy;
  if (!(det > 0)) return 0;
  const a = (xv * yy - yv * xy) / det, b = (yv * xx - xv * xy) / det;
  const rest = values.map((v, i) => v - a * (xs[i] - mx) - b * (ys[i] - my)).sort((p, q) => p - q);
  return rest[Math.floor(n * 0.9)] - rest[Math.floor(n * 0.1)];
}

const ease = (t: number) => { const k = Math.max(0, Math.min(1, t)); return k * k * (3 - 2 * k); };
const middle = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1];

/**
 * Finds a head that stands impossibly far before its body. Null for everyone else, so their depth stays as it is.
 * `share`: how far it stands before the throat, in face heights; `goal`: how far it should; `bust`: no chest in view.
 */
function headAhead(depth: Float32Array, w: number, h: number, body: Uint8Array, face: Pick<YuzRolyefi, 'agirlik' | 'eksen' | 'digerleri'>) {
  // Someone else's face may be right beside this one; it must not be bent.
  if (!face.eksen || face.digerleri?.length) return null;
  const [fx, fy, cx, cy, tall] = face.eksen, flat = Math.hypot(cx - fx, cy - fy);
  if (!(flat > 0) || !(tall > 0)) return null;
  const ux = (cx - fx) / flat, uy = (cy - fy) / flat;
  /** From the chin, in face heights: down along the face, and sideways. */
  const down = (i: number) => (((i % w) / h - cx) * ux + (Math.floor(i / w) / h - cy) * uy) / tall;
  const aside = (i: number) => Math.abs((Math.floor(i / w) / h - cy) * ux - ((i % w) / h - cx) * uy) / tall;
  const front: number[] = [], throat: number[] = [], collar: number[] = [], chest: number[] = [];
  for (let i = 0; i < depth.length; i++) if (body[i]) {
    if (face.agirlik[i] >= 0.999) front.push(depth[i]);
    const a = down(i);
    if (a >= 0.1 && a < 1.5 && aside(i) < 0.27) (a < 0.3 ? throat : a < 0.6 ? collar : a >= 1 ? chest : []).push(depth[i]);
  }
  if (front.length < 64 || throat.length < 30 || collar.length < 30) return null;
  const at = middle(front), back = Math.min(middle(throat), middle(collar)), share = (at - back) / tall;
  // Level with the chest, the head is where it belongs and only the hollow of the neck is too deep.
  const bust = chest.length < 30, before = bust ? 1 : ease(((at - middle(chest)) / tall - 0.25) / 0.2);
  const sure = before * ease((share - NECK_LIMIT) / 0.15);
  return sure > 0 ? { share, goal: share + sure * ((bust ? BUST : NECK) - share), bust, back, tall, down, aside } : null;
}

/**
 * World depth of the separated subject's 0..1. Its silhouette alone set that (`span`), so a person who reaches out
 * to the camera, or sits, came out at half the true thickness although the unseparated `scene` had it right. Where
 * that one is clearly thicker, it counts. Only ever makes the subject thicker, and only with a face to judge by.
 * `rows`: height of the cropped picture, which is 2 world units.
 */
export function separatedSpan(span: number, depth: Float32Array, scene: Float32Array, h: number, rows: number,
  subject: Float32Array, face?: Pick<YuzRolyefi, 'agirlik' | 'eksen'> | null): number {
  if (!face?.eksen || face.agirlik.length !== depth.length || scene.length !== depth.length) return span;
  const flat: number[] = [], full: number[] = [], front: number[] = [];
  for (let i = 0; i < depth.length; i++) if (subject[i] >= 0.5) {
    flat.push(depth[i]); full.push(scene[i]);
    if (face.agirlik[i] >= 0.999) front.push(scene[i]);
  }
  if (flat.length < 400 || front.length < 64) return span;
  const a = Float32Array.from(flat).sort(), b = Float32Array.from(full).sort();
  const at = (v: Float32Array, t: number) => v[Math.floor(t * (v.length - 1))];
  // A hand may be far before the face; a broad part a little more than a face height before it is a chest the
  // model has pushed forward. That thickness is no evidence.
  const tall = face.eksen[4], face0 = middle(front);
  if (at(b, 0.9) > face0 + tall && at(b, 0.98) < face0 + 2.2 * tall) return span;
  const times = (at(b, 0.95) - at(b, 0.05)) * h / Math.max(1e-6, (at(a, 0.95) - at(a, 0.05)) * span * rows / 2);
  return Math.max(span, Math.min(MAX_SPAN, span * (1 + (times - 1) * ease((times - FLAT) / 0.1))));
}

/**
 * A photo's depth fills 0..1 whatever its real extent is, so a person before a wall came out up to seven
 * times too thick and leaned with the floor. The face mesh has true proportions: how much the model
 * exaggerates the face is how much it exaggerates the body. Only ever makes the subject thinner.
 * One depth unit is `h` pixels, as everywhere in the unseparated scene. Returns a new map, or the input.
 */
export function bodyProportions(depth: Float32Array, w: number, h: number, subject: Float32Array,
  face?: Pick<YuzRolyefi, 'rel' | 'agirlik' | 'eksen' | 'digerleri'> | null): Float32Array {
  const inside: number[] = [];
  let bottom = 0;
  for (let i = 0; i < depth.length; i++) if (subject[i] >= 0.5) { inside.push(depth[i]); bottom = Math.floor(i / w); }
  if (inside.length < 400) return depth;
  const sorted = Float32Array.from(inside).sort(), at = (t: number) => sorted[Math.floor(t * (sorted.length - 1))];

  let keep = 0;
  if (face && face.rel.length === depth.length) {
    const model: number[] = [], mesh: number[] = [], xs: number[] = [], ys: number[] = [];
    for (let i = 0; i < depth.length; i++) if (face.agirlik[i] >= 0.999) {
      model.push(depth[i] * h); mesh.push(face.rel[i]); xs.push(i % w); ys.push(Math.floor(i / w));
    }
    if (model.length >= 64) keep = EMPHASIS * relief(mesh, xs, ys) / Math.max(1e-6, relief(model, xs, ys));
  }
  if (!(keep > 0)) keep = PLAUSIBLE * Math.sqrt(inside.length) / Math.max(1e-6, (at(0.95) - at(0.05)) * h);
  keep = Math.min(1, keep);

  // Someone standing keeps the depth of the floor under the feet; cut by the frame, the middle stays.
  let anchor = at(0.5);
  if (bottom < h - 3) {
    const feet: number[] = [];
    for (let i = depth.length - 1; i >= 0 && feet.length < inside.length * 0.02; i--) if (subject[i] >= 0.5) feet.push(depth[i]);
    anchor = feet.sort((a, b) => a - b)[feet.length >> 1];
  }
  // The mask is soft at the outline. Its pixels that lie on the subject's surface move with it, or they stay
  // behind one by one and the outline gets teeth.
  const body = Uint8Array.from(subject, v => Number(v >= 0.5));
  for (let pass = 0; pass < 2; pass++) {
    const from = body.slice();
    for (let i = 0; i < body.length; i++) {
      if (from[i] || subject[i] < 0.02) continue;
      const x = i % w, joins = (j: number) => from[j] > 0 && Math.abs(depth[j] - depth[i]) < 0.1;
      if ((x > 0 && joins(i - 1)) || (x < w - 1 && joins(i + 1)) || (i >= w && joins(i - w)) || (i + w < body.length && joins(i + w))) body[i] = 1;
    }
  }
  const thin = (share: number) => depth.map((d, i) => body[i] ? Math.max(0, Math.min(1, anchor + (d - anchor) * share)) : d);
  let out = keep < 1 ? thin(keep) : depth;
  const head = face?.agirlik.length === depth.length ? headAhead(out, w, h, body, face) : null;
  if (!head) return out;
  const { share, goal, tall, down, aside } = head, part = (goal / share) ** (head.bust ? 1 : 0.5);
  out = thin(keep * part);
  const ahead = share * part * tall, pull = ahead - goal * tall, back = anchor + (head.back - anchor) * part;
  if (pull > 1e-6) for (let i = 0; i < out.length; i++) if (body[i]) {
    // The head moves as one piece, back of a turned head included. Below the chin only what hangs in front of
    // the throat does (chin, hair), and the depth in between closes up without changing its order. A shoulder may
    // rise beside the chin, so the head starts higher there.
    const a = down(i), b = aside(i), hangs = ease((out[i] - back) / (0.9 * ahead)), top = ease((0.05 - a - b / 4) / 0.4);
    out[i] = Math.max(0, out[i] - pull * ease((0.6 - a) / 0.55) * ease((a + 1.9) / 0.5) * ease((1.7 - b) / 0.6) * (hangs + (1 - hangs) * top));
  }
  return out;
}
