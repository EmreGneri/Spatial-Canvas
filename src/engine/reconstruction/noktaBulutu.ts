// POINT CLOUD OF A 3D SCENE — the scene as one to two million small opaque discs.
//
// A trained scene has few, large, half transparent Gaussians. One disc per Gaussian gives blobs, and smooth ground, walls
// and sky sit at wrong depths. So the scene is photographed along its own capture path, the depth model reads every
// picture, the scene's sharp parts give that depth its scale, and each pixel becomes a point. The sky has no distance:
// its colours become a backdrop that never comes nearer. What no camera saw stays empty.
import type { GsKamera } from './egitim3dgs.ts';

/** Pictures along the path, and their longer side in pixels. */
export const GORUNUM_SAYISI = 16;
export const GORUNUM_BOYU = 640;
/** The scene's own depth is only read on every 4th pixel: it sets the scale, the model supplies the detail. */
const SEYREK = 4;

/** `kamera` has the picture's size; `d` is the model's disparity on the same pixels (larger = nearer, about 0 = sky). */
export interface BulutGorunumu { kamera: GsKamera; rgba: Uint8ClampedArray; d: Float32Array }

/** `xyzr`: centre and the world size of the pixel it came from; `renk`: RGBA8; `gok`: null when no sky was filmed. */
export interface NoktaBulutu { xyzr: Float32Array; renk: Uint32Array; n: number; gok: Gokyuzu | null }

/** Sky colours by direction, RGBA8: columns once around, rows from the horizon up to straight above. */
export interface Gokyuzu {
  renk: Uint8Array;
  /** World axes as rows: column 0's direction, a quarter turn on, up. */
  eksen: number[];
}
export const GOK_EN = 128, GOK_BOY = 32;

const orta = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1];

/**
 * Depth at which the scene (stride-16 trainer rows) turns opaque, on the picture's grid divided by 4. 0 = not to be
 * trusted: still see-through, or made of a Gaussian several pixels wide (smooth areas, whose depth training never fixed).
 */
export function splatDerinligi(data: Float32Array, n: number, k: GsKamera): Float32Array {
  const W = Math.round(k.w / SEYREK), H = Math.round(k.h / SEYREK), { R, t } = k;
  const fx = k.f / SEYREK, fy = (k.fy ?? k.f) / SEYREK, cx = k.cx / SEYREK, cy = k.cy / SEYREK;
  const Z = new Float32Array(n), ornek: number[] = [];
  for (let j = 0, b = 0; j < n; j++, b += 16) {
    // Fainter than 2% never decides where a pixel turns opaque.
    Z[j] = data[b + 13] < -4 ? -1 : R[6] * data[b] + R[7] * data[b + 1] + R[8] * data[b + 2] + t[2];
    if (Z[j] > 0 && j % 16 === 0) ornek.push(Z[j]);
  }
  const yakin = 0.02 * (orta(ornek) ?? 1);
  // Front to back: counting sort into logarithmic depth bins.
  const KUTU = 4096, kutu = (z: number) => Math.min(KUTU - 1, Math.log2(z / yakin) * 256 | 0);
  const bas = new Uint32Array(KUTU + 1);
  for (let j = 0; j < n; j++) if (Z[j] > yakin) bas[kutu(Z[j]) + 1]++;
  for (let q = 0; q < KUTU; q++) bas[q + 1] += bas[q];
  const sira = new Uint32Array(bas[KUTU]);
  for (let j = 0; j < n; j++) if (Z[j] > yakin) sira[bas[kutu(Z[j])]++] = j;

  const T = new Float32Array(W * H).fill(1), D = new Float32Array(W * H);
  for (const j of sira) {
    const b = j * 16, z = Z[j];
    const X = (R[0] * data[b] + R[1] * data[b + 1] + R[2] * data[b + 2] + t[0]) / z;
    const Y = (R[3] * data[b] + R[4] * data[b + 1] + R[5] * data[b + 2] + t[1]) / z;
    const u = fx * X + cx, v = fy * Y + cy;
    if (u < -W || v < -H || u > 2 * W || v > 2 * H) continue;
    const l = Math.hypot(data[b + 6], data[b + 7], data[b + 8], data[b + 9]) || 1;
    const qw = data[b + 6] / l, qx = data[b + 7] / l, qy = data[b + 8] / l, qz = data[b + 9] / l;
    const M = [1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - qw * qz), 2 * (qx * qz + qw * qy),
      2 * (qx * qy + qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qw * qx),
      2 * (qx * qz - qw * qy), 2 * (qy * qz + qw * qx), 1 - 2 * (qx * qx + qy * qy)];
    let va = 0.1, vb = 0, vc = 0.1; // keeps Gaussians thinner than a pixel on the grid
    for (let a = 0; a < 3; a++) {
      const s = Math.exp(data[b + 3 + a]), wx = M[a] * s, wy = M[3 + a] * s, wz = M[6 + a] * s;
      const dz = R[6] * wx + R[7] * wy + R[8] * wz;
      const jx = fx * (R[0] * wx + R[1] * wy + R[2] * wz - X * dz) / z;
      const jy = fy * (R[3] * wx + R[4] * wy + R[5] * wz - Y * dz) / z;
      va += jx * jx; vb += jx * jy; vc += jy * jy;
    }
    const det = va * vc - vb * vb;
    if (!(det > 0)) continue;
    const ince = det < 1; // geometric mean width under one coarse pixel
    const hx = 3 * Math.sqrt(va), hy = 3 * Math.sqrt(vc), o = 1 / (1 + Math.exp(-data[b + 13]));
    const x1 = Math.min(W - 1, Math.floor(u + hx)), y1 = Math.min(H - 1, Math.floor(v + hy));
    for (let y = Math.max(0, Math.ceil(v - hy)); y <= y1; y++) for (let x = Math.max(0, Math.ceil(u - hx)); x <= x1; x++) {
      const p = y * W + x;
      if (T[p] < 0.02) continue;
      const dx = x - u, dy = y - v, q = (vc * dx * dx - 2 * vb * dx * dy + va * dy * dy) / det;
      if (q > 9) continue;
      const once = T[p];
      T[p] *= 1 - o * Math.exp(-q / 2);
      if (once >= 0.5 && T[p] < 0.5 && ince) D[p] = z;
    }
  }
  for (let p = 0; p < D.length; p++) if (T[p] > 0.2) D[p] = 0;
  return D;
}

/** The model's disparity as scene depth (0 = sky): one scale per picture, then a slow correction across it. */
export function derinligiOlcekle(g: BulutGorunumu, sahne: Float32Array): Float32Array | null {
  const { w, h } = g.kamera, W = Math.round(w / SEYREK), H = Math.round(h / SEYREK), d = g.d;
  const ornek: number[] = [];
  for (let i = 0; i < d.length; i += 37) ornek.push(d[i]);
  orta(ornek); // sorts
  const gok = 0.01 * ornek[Math.floor(ornek.length * 0.95)];
  const oran = new Float32Array(W * H).fill(NaN), hepsi: number[] = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = y * W + x, v = d[Math.min(h - 1, y * SEYREK + 2) * w + Math.min(w - 1, x * SEYREK + 2)];
    if (sahne[p] > 0 && v > gok) hepsi.push(oran[p] = Math.log(sahne[p] * v));
  }
  if (hepsi.length < 100) return null;
  const a = orta(hepsi);
  const gx = Math.max(2, Math.round(w / 40)), gy = Math.max(2, Math.round(h / 40));
  const hucre: number[][] = Array.from({ length: gx * gy }, () => []);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = oran[y * W + x] - a;
    if (Math.abs(v) < 0.7) hucre[Math.floor(y * gy / H) * gx + Math.floor(x * gx / W)].push(v);
  }
  const med = hucre.map((c) => (c.length > 8 ? orta(c) : null));
  const yumusak = med.map((_, q) => {
    let s = 0.15, v = 0;
    med.forEach((m, r) => {
      if (m === null) return;
      const e = Math.exp(-((r % gx - q % gx) ** 2 + (Math.floor(r / gx) - Math.floor(q / gx)) ** 2) / 2);
      s += e; v += e * m;
    });
    return v / s;
  });
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const v = Math.min(gy - 1.001, Math.max(0, (y + 0.5) * gy / h - 0.5)), j = v | 0, b = v - j;
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (!(d[p] > gok)) continue;
      const u = Math.min(gx - 1.001, Math.max(0, (x + 0.5) * gx / w - 0.5)), i = u | 0, c = u - i, q = j * gx + i;
      out[p] = Math.exp(a + (1 - b) * ((1 - c) * yumusak[q] + c * yumusak[q + 1])
        + b * ((1 - c) * yumusak[q + gx] + c * yumusak[q + gx + 1])) / d[p];
    }
  }
  return out;
}

/** Up from the ground that was walked: a street that drops ends below eye level, and its horizon with it. */
function zeminDikmesi(kameralar: readonly GsKamera[], yukari: readonly number[]): number[] {
  const C = kameralar.map(({ R, t }) => [0, 1, 2].map((i) => -(R[i] * t[0] + R[3 + i] * t[1] + R[6 + i] * t[2])));
  const arasi = (a: number[], b: number[]) => b.map((v, i) => v - a[i]);
  const l = Math.hypot(...yukari), u = yukari.map((v) => v / l), v = arasi(C[0], C[C.length - 1]);
  const boy = C.slice(1).reduce((s, c, i) => s + Math.hypot(...arasi(C[i], c)), 0);
  const h = v[0] * u[0] + v[1] * u[1] + v[2] * u[2], yatay = v.map((x, i) => x - h * u[i]), d = Math.hypot(...yatay);
  // Only a walk that gets somewhere has a slope; an orbit or a pan keeps the plain up.
  return d > 0.8 * boy ? u.map((x, i) => x - h * yatay[i] / (d * d)) : u;
}

/** The filmed sky, continued smoothly into the directions nobody filmed. `z` = 0 marks a picture's sky pixels. */
export function gokyuzuKur(
  kareler: readonly { k: GsKamera; rgb: Uint32Array; z: Float32Array }[], yukari: readonly number[],
): Gokyuzu | null {
  const l = Math.hypot(...yukari), u = yukari.map((v) => v / l), R0 = kareler[0].k.R;
  // The first camera's right is level enough to start from; made exactly perpendicular to up.
  const s = R0[0] * u[0] + R0[1] * u[1] + R0[2] * u[2], e = [R0[0] - s * u[0], R0[1] - s * u[1], R0[2] - s * u[2]];
  const m = Math.hypot(...e) || 1, a = e.map((v) => v / m);
  const eksen = [...a, u[1] * a[2] - u[2] * a[1], u[2] * a[0] - u[0] * a[2], u[0] * a[1] - u[1] * a[0], ...u];
  const N = GOK_EN * GOK_BOY, top = new Float64Array(N * 3), say = new Uint32Array(N);
  let toplam = 0, gorulen = 0;
  for (const { k, rgb, z } of kareler) {
    const { w, h, R } = k;
    // Every other pixel is plenty; 4 pixels from everything else, whose colour bleeds into the sky's edge.
    for (let y = 4; y < h - 4; y += 2) for (let x = 4; x < w - 4; x += 2) {
      toplam++;
      const i = y * w + x;
      if (z[i] || z[i - 4] || z[i + 4] || z[i - 4 * w] || z[i + 4 * w]) continue;
      const cx = (x + 0.5 - k.cx) / k.f, cy = (y + 0.5 - k.cy) / (k.fy ?? k.f);
      const d = [0, 1, 2].map((j) => R[j] * cx + R[3 + j] * cy + R[6 + j]);
      const [p, q, r] = [0, 3, 6].map((o) => eksen[o] * d[0] + eksen[o + 1] * d[1] + eksen[o + 2] * d[2]);
      const yuk = Math.atan2(r, Math.hypot(p, q)) / (Math.PI / 2);
      if (yuk < 0) continue;
      const c = Math.floor((Math.atan2(q, p) / (2 * Math.PI) + 1) * GOK_EN) % GOK_EN;
      const g = Math.min(GOK_BOY - 1, Math.floor(yuk * GOK_BOY)) * GOK_EN + c;
      for (let b = 0; b < 3; b++) top[g * 3 + b] += rgb[i] >>> (8 * b) & 255;
      say[g]++; gorulen++;
    }
  }
  if (gorulen < 0.005 * toplam) return null;
  // Unseen cells start as the mean of the nearest height that was seen, then settle between their neighbours.
  let renk = new Float64Array(N * 3);
  const sira = Array.from({ length: GOK_BOY }, (_, y) => {
    const t = [0, 0, 0, 0];
    for (let g = y * GOK_EN; g < (y + 1) * GOK_EN; g++) if (say[g]) {
      for (let b = 0; b < 3; b++) t[b] += top[g * 3 + b] / say[g];
      t[3]++;
    }
    return t[3] ? t.slice(0, 3).map((v) => v / t[3]) : null;
  });
  for (let g = 0; g < N; g++) {
    const y = Math.floor(g / GOK_EN);
    let o = 0;
    while (!sira[y - o] && !sira[y + o]) o++;
    const satir = (sira[y - o] ?? sira[y + o])!;
    for (let b = 0; b < 3; b++) renk[g * 3 + b] = say[g] ? top[g * 3 + b] / say[g] : satir[b];
  }
  for (let tur = 0; tur < 80; tur++) {
    const once = renk;
    renk = once.slice();
    for (let y = 0; y < GOK_BOY; y++) for (let x = 0; x < GOK_EN; x++) {
      const g = y * GOK_EN + x;
      if (say[g] && tur < 79) continue; // the last round also smooths the filmed part a little
      const ust = Math.min(GOK_BOY - 1, y + 1) * GOK_EN + x, alt = Math.max(0, y - 1) * GOK_EN + x;
      const sag = y * GOK_EN + (x + 1) % GOK_EN, sol = y * GOK_EN + (x + GOK_EN - 1) % GOK_EN;
      for (let b = 0; b < 3; b++) {
        renk[g * 3 + b] = (once[ust * 3 + b] + once[alt * 3 + b] + once[sag * 3 + b] + once[sol * 3 + b]) / 4;
      }
    }
  }
  const out = new Uint8Array(N * 4).fill(255);
  for (let g = 0; g < N; g++) for (let b = 0; b < 3; b++) out[g * 4 + b] = Math.round(renk[g * 3 + b]);
  return { renk: out, eksen };
}

/** Every pixel that its neighbours in the capture confirm, as a point; the camera that stood nearest keeps the place.
 *  `nefes` runs between the pictures, so the page stays alive. All pictures have the same size, in capture order. */
export async function bulutKur(
  gorunumler: readonly BulutGorunumu[], data: Float32Array, n: number, yukari: readonly number[], nefes: () => Promise<void>,
): Promise<NoktaBulutu> {
  const K: { k: GsKamera; rgb: Uint32Array; z: Float32Array; iyi: Uint8Array }[] = [];
  for (const g of gorunumler) {
    const z = derinligiOlcekle(g, splatDerinligi(data, n, g.kamera));
    if (z) K.push({ k: g.kamera, rgb: new Uint32Array(g.rgba.buffer, g.rgba.byteOffset, z.length), z, iyi: new Uint8Array(z.length) });
    await nefes();
  }
  if (K.length < 2) throw new Error('Sahnenin derinliği okunamadı; nokta bulutu kurulamadı');
  const { w, h } = K[0].k, P = [0, 0, 0];
  const nokta = (k: GsKamera, x: number, y: number, z: number) => {
    const a = (x + 0.5 - k.cx) * z / k.f - k.t[0], b = (y + 0.5 - k.cy) * z / (k.fy ?? k.f) - k.t[1], c = z - k.t[2], R = k.R;
    for (let i = 0; i < 3; i++) P[i] = R[i] * a + R[3 + i] * b + R[6 + i] * c;
  };
  let derinlik = 0;
  /** Pixel of `P` in `k` (-1 = outside), its depth there in `derinlik`. */
  const piksel = (k: GsKamera) => {
    const R = k.R;
    derinlik = R[6] * P[0] + R[7] * P[1] + R[8] * P[2] + k.t[2];
    if (!(derinlik > 0)) return -1;
    const x = Math.floor(k.f * (R[0] * P[0] + R[1] * P[1] + R[2] * P[2] + k.t[0]) / derinlik + k.cx);
    const y = Math.floor((k.fy ?? k.f) * (R[3] * P[0] + R[4] * P[1] + R[5] * P[2] + k.t[1]) / derinlik + k.cy);
    return x < 0 || y < 0 || x >= w || y >= h ? -1 : y * w + x;
  };
  // 1. No stretched skin between a near edge and the background, nothing a neighbouring camera looks straight through.
  let kalan = 0;
  for (let q = 0; q < K.length; q++) {
    const { k, z, iyi } = K[q], komsu = [q - 3, q - 1, q + 1, q + 3].filter((r) => K[r]).map((r) => K[r]);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x, v = z[i], pay = 0.06 * v;
      if (!v || Math.abs(z[i - 1] - v) > pay || Math.abs(z[i + 1] - v) > pay
        || Math.abs(z[i - w] - v) > pay || Math.abs(z[i + w] - v) > pay) continue;
      nokta(k, x, y, v);
      let oy = 0;
      for (const m of komsu) {
        const p = piksel(m.k);
        if (p < 0) continue;
        const zm = m.z[p];
        if (Math.abs(zm - derinlik) < 0.08 * derinlik) oy++; else if (!zm || zm > derinlik) oy--;
      }
      if (oy >= 0) { iyi[i] = 1; kalan++; }
    }
    await nefes();
  }
  // 2. A place that another camera saw from clearly nearer belongs to that camera.
  const xyzr = new Float32Array(kalan * 4), renk = new Uint32Array(kalan);
  let s = 0;
  for (const g of K) {
    for (let i = 0; i < g.z.length; i++) {
      if (!g.iyi[i]) continue;
      const v = g.z[i];
      nokta(g.k, i % w, Math.floor(i / w), v);
      let yakindan = false;
      for (const m of K) {
        if (m === g) continue;
        const p = piksel(m.k);
        if (p < 0 || derinlik >= 0.75 * v) continue;
        if (!m.z[p] || (m.iyi[p] && m.z[p] > 0.8 * derinlik)) { yakindan = true; break; }
      }
      if (yakindan) continue;
      xyzr[s * 4] = P[0]; xyzr[s * 4 + 1] = P[1]; xyzr[s * 4 + 2] = P[2]; xyzr[s * 4 + 3] = v / g.k.f;
      renk[s++] = g.rgb[i];
    }
    await nefes();
  }
  return { xyzr: xyzr.slice(0, s * 4), renk: renk.slice(0, s), n: s, gok: gokyuzuKur(K, zeminDikmesi(K.map((g) => g.k), yukari)) };
}

// The DOM types have the WebGPU interfaces but not these two constant objects.
declare const GPUBufferUsage: { STORAGE: number; UNIFORM: number; COPY_DST: number };
declare const GPUTextureUsage: { RENDER_ATTACHMENT: number; TEXTURE_BINDING: number; COPY_DST: number };

const SHADER = /* wgsl */`
struct U {
  r0: vec4f, r1: vec4f, r2: vec4f, // world to camera, t in w
  mercek: vec4f,                   // fx, fy, cx, cy
  boyut: vec4f,                    // width, height, disc size, near plane
  merkez: vec4f,                   // xyz, 1 / radius outside which the scene fades into the backdrop (0 = off)
  g0: vec4f, g1: vec4f, g2: vec4f, // sky axes; g0.w = 1 when there is a sky
}
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> nokta: array<vec4f>;
@group(0) @binding(2) var<storage, read> renk: array<u32>;
@group(0) @binding(3) var gokResmi: texture_2d<f32>;
@group(0) @binding(4) var ornekleyici: sampler;
const KOYU = vec3f(0.016, 0.019, 0.03);
/** Backdrop in world direction d; below the horizon the colour of the horizon. */
fn gok(d: vec3f) -> vec3f {
  let e = vec3f(dot(u.g0.xyz, d), dot(u.g1.xyz, d), dot(u.g2.xyz, d));
  // The tiny offset keeps atan2 defined straight above.
  let uv = vec2f(atan2(e.y, e.x + 1e-6) / 6.2831853, atan2(max(e.z, 0.0), length(e.xy)) / 1.5707963);
  return mix(KOYU, textureSampleLevel(gokResmi, ornekleyici, uv, 0.0).rgb, u.g0.w);
}
struct V {
  @builtin(position) yer: vec4f, @location(0) uv: vec2f,
  @location(1) @interpolate(flat) c: vec3f, @location(2) @interpolate(flat) r: f32,
}
@vertex fn vs(@builtin(vertex_index) i: u32) -> V {
  var kose = array<vec2f, 3>(vec2f(-1.7321, -1.0), vec2f(1.7321, -1.0), vec2f(0.0, 2.0)); // a triangle around the disc
  let j = i / 3u;
  let p = nokta[j];
  let w = vec4f(p.xyz, 1.0);
  let c = vec3f(dot(u.r0, w), dot(u.r1, w), dot(u.r2, w));
  var o: V;
  if (c.z < u.boyut.w) { o.yer = vec4f(2.0, 2.0, 0.0, 1.0); return o; }
  // Sizes vary a little: equal discs from a pixel grid would show the grid.
  let cesit = 0.8 + 0.4 * fract(f32(j % 8191u) * 0.618034);
  o.r = clamp(cesit * u.boyut.z * p.w * u.mercek.x / c.z, 0.8, 0.04 * u.boyut.y);
  o.uv = kose[i % 3u] * (o.r + 1.0);
  let px = u.mercek.xy * c.xy / c.z + u.mercek.zw + o.uv;
  o.yer = vec4f(2.0 * px.x / u.boyut.x - 1.0, 1.0 - 2.0 * px.y / u.boyut.y, u.boyut.w / c.z, 1.0);
  o.c = unpack4x8unorm(renk[j]).rgb;
  let uzak = max(0.0, distance(p.xyz, u.merkez.xyz) * u.merkez.w - 1.0);
  if (uzak > 0.0) { o.c = mix(gok(dunya(c)), o.c, 1.0 / (1.0 + uzak * uzak)); }
  return o;
}
/** Camera direction to world direction. */
fn dunya(c: vec3f) -> vec3f { return c.x * u.r0.xyz + c.y * u.r1.xyz + c.z * u.r2.xyz; }
@vertex fn fonVs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32(i / 2u) * 4.0 - 1.0, f32(i % 2u) * 4.0 - 1.0, 0.0, 1.0); // the far plane, behind every point
}
@fragment fn fonFs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let d = normalize(dunya(vec3f((p.xy - u.mercek.zw) / u.mercek.xy, 1.0)));
  // Dark where the ground was not filmed.
  return vec4f(mix(KOYU, gok(d), smoothstep(-0.12, 0.0, dot(d, u.g2.xyz))), 1.0);
}
@fragment fn fs(v: V) -> @location(0) vec4f {
  let d = length(v.uv);
  let a = clamp(v.r - d + 0.5, 0.0, 1.0);
  if (a <= 0.0) { discard; }
  // Large discs get a slightly darker rim, so neighbours of one colour stay separate.
  return vec4f(v.c * (1.0 - 0.25 * smoothstep(0.6, 1.0, d / v.r) * smoothstep(2.0, 6.0, v.r)), a);
}`;

/** Draws the cloud on the trainer's device. `ayar` is read at every `ciz`. */
export function noktaCizici(device: GPUDevice, format: GPUTextureFormat, bulut: NoktaBulutu) {
  const tampon = (data: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>) => {
    const b = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(b, 0, data);
    return b;
  };
  const yer = tampon(bulut.xyzr as Float32Array<ArrayBuffer>), renk = tampon(bulut.renk as Uint32Array<ArrayBuffer>);
  const uni = device.createBuffer({ size: 144, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const module = device.createShaderModule({ code: SHADER, label: 'nokta-bulutu' });
  // Depth: near = 1, far = 0. The backdrop lies at 0 and only shows where no point was drawn.
  const hatKur = (vs: string, fs: string, fon: boolean) => device.createRenderPipeline({
    label: `nokta-bulutu ${fs}`, layout: 'auto',
    vertex: { module, entryPoint: vs },
    fragment: { module, entryPoint: fs, targets: [{ format }] },
    depthStencil: { format: 'depth32float', depthWriteEnabled: !fon, depthCompare: fon ? 'equal' : 'greater' },
    multisample: { count: 4, alphaToCoverageEnabled: !fon },
  });
  const hat = hatKur('vs', 'fs', false), fonHatti = hatKur('fonVs', 'fonFs', true);
  const { gok } = bulut;
  const gokResmi = device.createTexture({
    size: [GOK_EN, GOK_BOY], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  if (gok) {
    device.queue.writeTexture({ texture: gokResmi }, gok.renk as Uint8Array<ArrayBuffer>, { bytesPerRow: GOK_EN * 4 }, [GOK_EN, GOK_BOY]);
  }
  const eksen = gok?.eksen ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const ortak = [
    { binding: 0, resource: { buffer: uni } },
    { binding: 3, resource: gokResmi.createView() },
    { binding: 4, resource: device.createSampler({ addressModeU: 'repeat', magFilter: 'linear', minFilter: 'linear' }) },
  ];
  const grup = device.createBindGroup({
    layout: hat.getBindGroupLayout(0),
    entries: [...ortak, { binding: 1, resource: { buffer: yer } }, { binding: 2, resource: { buffer: renk } }],
  });
  const fonGrubu = device.createBindGroup({ layout: fonHatti.getBindGroupLayout(0), entries: ortak });
  let ara: GPUTexture[] = [];
  const yuzey = (f: GPUTextureFormat, k: GsKamera) => device.createTexture({
    size: [k.w, k.h], format: f, sampleCount: 4, usage: GPUTextureUsage.RENDER_ATTACHMENT,
  });
  return {
    ayar: { boy: 1, yakin: 0.01, merkez: [0, 0, 0] as readonly number[], solma: Infinity },
    ciz(k: GsKamera, hedef: GPUTextureView) {
      if (ara[0]?.width !== k.w || ara[0].height !== k.h) {
        ara.forEach((t) => t.destroy());
        ara = [yuzey(format, k), yuzey('depth32float', k)];
      }
      const { R, t } = k, { boy, yakin, merkez, solma } = this.ayar;
      device.queue.writeBuffer(uni, 0, new Float32Array([
        R[0], R[1], R[2], t[0], R[3], R[4], R[5], t[1], R[6], R[7], R[8], t[2],
        k.f, k.fy ?? k.f, k.cx, k.cy, k.w, k.h, boy, yakin, merkez[0], merkez[1], merkez[2], 1 / solma,
        eksen[0], eksen[1], eksen[2], gok ? 1 : 0, eksen[3], eksen[4], eksen[5], 0, eksen[6], eksen[7], eksen[8], 0,
      ]));
      const enc = device.createCommandEncoder();
      const p = enc.beginRenderPass({
        colorAttachments: [{
          view: ara[0].createView(), resolveTarget: hedef, loadOp: 'clear', storeOp: 'discard',
        }],
        depthStencilAttachment: { view: ara[1].createView(), depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'discard' },
      });
      p.setPipeline(hat);
      p.setBindGroup(0, grup);
      p.draw(3 * bulut.n);
      p.setPipeline(fonHatti);
      p.setBindGroup(0, fonGrubu);
      p.draw(3);
      p.end();
      device.queue.submit([enc.finish()]);
    },
    /** New centres for the same points (a deform); same length as `bulut.xyzr`. */
    tasi(xyzr: Float32Array) { device.queue.writeBuffer(yer, 0, xyzr as Float32Array<ArrayBuffer>); },
    kapat() { [yer, renk, uni, gokResmi, ...ara].forEach((b) => b.destroy()); },
  };
}
