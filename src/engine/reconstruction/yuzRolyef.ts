// YÜZ RÖLYEFİ — MediaPipe yüz ağının (478 nokta, göreli z) 3B şeklini derinlik
// haritasına işlemek için saf (DOM'suz) yardımcılar.
//
// Neden: tek görüntü derinlik modelleri yüzü ya neredeyse düz (V2) ya da gövdeden
// kopuk bir raf gibi (DA3 + germe) veriyor; yandan bakınca burun/yanak/alın şekli
// kayboluyor. Yüz ağının z'si x ile AYNI ölçekte (görüntü genişliğine normalize)
// geldiği için yüzün gerçek göreli şeklini taşır. Model derinliğinin YERİ korunur
// (yüzün medyan derinliği), yalnız yüz içindeki ŞEKİL ağdan gelir.
//
// İki adım:
//  1. `yuzRolyefHaritasi`: tam derinlik ızgarasında (w×h) piksel cinsinden rölyef
//     (kameraya doğru +, yüz medyanına göre) ve yumuşak kenarlı ağırlık.
//  2. `yuzRolyefiUygula`: motorun dünya eşlemesiyle piksel → derinlik birimine çevirip
//     derinliğe harmanlar (Engine.setDepth, kırpmadan sonra).

import { resampleBilinear } from './silhouette.ts';

export interface YuzNoktasi {
  x: number;
  y: number;
  z: number;
}

export interface YuzRolyefi {
  /** Video: the grid of the maps when it is not the depth grid (yuzRolyefiBoyutla). */
  izgara?: { genislik: number; yukseklik: number };
  /** Yalnız otomatik ayarda ek kazanç fotoğrafın yüz derinliğine göre sınırlanır. */
  otomatikGuc?: number;
  /** Kafa sınırı ölçeklenirken fiziksel saç payı sabit kalır. */
  sacPayi?: number;
  /** Rölyef, derinlik ızgarası PİKSELİ cinsinden; + = kameraya doğru, yüz medyanı 0. */
  rel: Float32Array;
  /** 0..1 harman ağırlığı: yüz ovali içinde 1, kenarda yumuşak sönüm, dışında 0. */
  agirlik: Float32Array;
  /**
   * KAFA ELİPSOİDİ üst sınırı (rel ile aynı birim): oval DIŞINDAKİ alın + saç, kafatası
   * yüzeyinin (saç kalınlığı payıyla) önüne geçemez. Yalnız önde olanı geri iter.
   */
  ust?: Float32Array;
  /** 0..1 üst sınır ağırlığı (oval dışı, elipsoid içi, kenarda sönümlü). */
  ustAgirlik?: Float32Array;
  /**
   * YÜZ DÜZLEMİ (baş eğimi), rel ile aynı birim; sıfırı alın noktalarında. Güç ve otomatik
   * kazanç yalnız `rel − duzlem` kabartmasına uygulanır, eğim ağın ×1 değerinde kalır:
   * tümü çarpılınca dönük/eğik başta poz da büyüyüp yüzü öne uzatıyordu (HUUpP_VbYAAz2nU.jpg,
   * ölçüldü 2026-11-11: yüz derinliği ağın 1,27 katı; ×1'de 0,97). Sıfırın alında olması
   * `ust`un `(ust − pay)·ölçek + pay` ölçeklemesini aynen geçerli tutar.
   */
  duzlem?: Float32Array;
  /** Forehead x, y, chin x, y and the true length between them, in units of the grid height. */
  eksen?: readonly [number, number, number, number, number];
  /** Other faces of the same picture, each with its own anchor (yuzleriBirlestir). */
  digerleri?: YuzRolyefi[];
}

/** Every face of the picture, the main one first. */
export const yuzler = (r: YuzRolyefi): YuzRolyefi[] => [r, ...(r.digerleri ?? [])];

/**
 * Faces of one picture as one relief; the first is the main one. Where two touch, a point belongs to the face
 * with the larger weight: the soft rim and the skull limit of one face must not reshape its neighbour.
 */
export function yuzleriBirlestir(rolyefler: readonly YuzRolyefi[]): YuzRolyefi | null {
  if (rolyefler.length < 2) return rolyefler[0] ?? null;
  const agirliklar = rolyefler.map((r) => Float32Array.from(r.agirlik));
  rolyefler.forEach((r, k) => {
    for (let i = 0; i < r.agirlik.length; i++) {
      let baska = 0, sahibi = true;
      for (let j = 0; j < agirliklar.length; j++) {
        const a = agirliklar[j][i];
        if (j === k || !(a > 0)) continue;
        baska = Math.max(baska, a);
        if (a > agirliklar[k][i] || (a === agirliklar[k][i] && j < k)) sahibi = false;
      }
      if (!baska) continue;
      if (!sahibi) r.agirlik[i] *= 1 - baska;
      if (r.ustAgirlik) r.ustAgirlik[i] *= 1 - baska;
    }
  });
  return { ...rolyefler[0], digerleri: rolyefler.slice(1) };
}

/** Weight of all faces together: where the edge roll must not bend a face again. */
export function yuzAgirligi(r: YuzRolyefi): Float32Array {
  if (!r.digerleri?.length) return r.agirlik;
  const out = Float32Array.from(r.agirlik);
  for (const d of r.digerleri) for (let i = 0; i < out.length; i++) if (d.agirlik[i] > out[i]) out[i] = d.agirlik[i];
  return out;
}

/** MediaPipe FACE_LANDMARKS_FACE_OVAL uçları (yuzReferansi.ts ile aynı liste). */
export const YUZ_OVAL: readonly number[] = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377,
  152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
];

/** Oval DIŞINDAKİ yumuşak geçiş genişliği (ağ → model), yüz genişliğinin oranı. */
export const KENAR_SONUM_ORANI = 0.2;
/** Gauss çekirdeği σ, yüz genişliğinin oranı. */
export const CEKIRDEK_ORANI = 0.04;
/** Üçgen yüzeyinden çekirdek değerine dönüş bandı (oval kenarından içeri), yüz genişliğinin oranı. */
export const UCGEN_KENAR_ORANI = 0.1;

// Kafa elipsoidi (anatomik ortalama oranlar; yüz noktalarından ölçeklenir):
/** Kafa yarı genişliği / yanaklar arası yarı genişlik. */
export const KAFA_GENISLIK_ORANI = 1.1;
/** Saç tepesi: alın noktasının (10) yüz yüksekliğinin bu oranı kadar üstü. */
export const SAC_PAYI = 0.35;
/** Kafa yarı derinliği / yarı genişlik (baş boyu ~19 cm, eni ~15 cm → ~1.25). */
export const KAFA_DERINLIK_ORANI = 1.25;
/** Saçın kafatasından önde durabileceği kalınlık, yüz genişliğinin oranı. */
export const SAC_KALINLIK_ORANI = 0.06;
/** Ağın alına oturan noktaları: elipsoidin ön yüzü bunlara hizalanır. */
const ALIN_NOKTALARI = [10, 109, 67, 338, 297, 151, 108, 337];

/** En küçük kareler düzlemi z ≈ a·x + b·y + c; dejenere dağılımda sabit (ortalama). */
function duzlemOturt(xs: ArrayLike<number>, ys: ArrayLike<number>, zs: ArrayLike<number>): [number, number, number] {
  const n = zs.length;
  let mx = 0, my = 0, mz = 0;
  for (let i = 0; i < n; i++) { mx += xs[i]; my += ys[i]; mz += zs[i]; }
  if (!n) return [0, 0, 0];
  mx /= n; my /= n; mz /= n;
  let sxx = 0, sxy = 0, syy = 0, sxz = 0, syz = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx, dy = ys[i] - my, dz = zs[i] - mz;
    sxx += dx * dx; sxy += dx * dy; syy += dy * dy; sxz += dx * dz; syz += dy * dz;
  }
  const det = sxx * syy - sxy * sxy;
  if (!(det > 1e-9 * sxx * syy) || !Number.isFinite(det)) return [0, 0, mz];
  const a = (sxz * syy - syz * sxy) / det, b = (syz * sxx - sxz * sxy) / det;
  return [a, b, mz - a * mx - b * my];
}

/**
 * Ağın kameraya EN YAKIN yüzeyi (z-tamponlu üçgen çizimi; z küçük = yakın). Kapsanmayan piksel
 * Infinity. Dönük başta burnun arkada kalan yüzü ile uzak yanak, burun sırtıyla aynı piksellere
 * düşer; nokta ortalaması bunları karıştırıp sırtı geri çekiyordu.
 */
function onYuzey(pts: readonly YuzNoktasi[], ucgenler: ArrayLike<number>, w: number, h: number): Float32Array {
  const z = new Float32Array(w * h).fill(Infinity);
  for (let t = 0; t + 2 < ucgenler.length; t += 3) {
    const A = pts[ucgenler[t]], B = pts[ucgenler[t + 1]], C = pts[ucgenler[t + 2]];
    if (!A || !B || !C) continue;
    const alan = (B.x - A.x) * (C.y - A.y) - (B.y - A.y) * (C.x - A.x);
    if (!(Math.abs(alan) > 1e-9)) continue;
    const x0 = Math.max(0, Math.floor(Math.min(A.x, B.x, C.x))), x1 = Math.min(w - 1, Math.ceil(Math.max(A.x, B.x, C.x)));
    const y0 = Math.max(0, Math.floor(Math.min(A.y, B.y, C.y))), y1 = Math.min(h - 1, Math.ceil(Math.max(A.y, B.y, C.y)));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const px = x + 0.5, py = y + 0.5;
      const a = ((B.x - px) * (C.y - py) - (B.y - py) * (C.x - px)) / alan;
      const b = ((C.x - px) * (A.y - py) - (C.y - py) * (A.x - px)) / alan;
      const c = 1 - a - b;
      if (a < -1e-6 || b < -1e-6 || c < -1e-6) continue;
      const v = a * A.z + b * B.z + c * C.z;
      if (v < z[y * w + x]) z[y * w + x] = v;
    }
  }
  return z;
}

/**
 * Yüz noktalarından tam derinlik ızgarasında rölyef haritası. Noktalar kaynak görüntüye
 * normalize (0..1); derinlik haritası letterbox iç kırpımı olduğu için aynı en-boy oranında
 * ve doğrudan (x·w, y·h) ile eşlenir. 468'den az nokta ya da dejenere oval → null.
 */
export function yuzRolyefHaritasi(
  noktalar: readonly YuzNoktasi[], w: number, h: number, guc = 1, otomatik = true,
  ucgenler?: ArrayLike<number> | null,
): YuzRolyefi | null {
  if (noktalar.length < 468) return null;
  // `guc`: rölyef çarpanı (1 = ağın fiziksel oranı). Yalnız yüz düzlemine göre KABARTMAYA
  // uygulanır; düzlem (baş eğimi) ×1 kalır — bkz. YuzRolyefi.duzlem.
  const ham = noktalar.slice(0, 468);
  const [da, db, dc] = duzlemOturt(ham.map((n) => n.x * w), ham.map((n) => n.y * h), ham.map((n) => n.z));
  const duz = (x: number, y: number) => da * x + db * y + dc;
  const pts = ham.map((n) => {
    const x = n.x * w, y = n.y * h, d = duz(x, y);
    return { x, y, z: d + (n.z - d) * guc };
  });
  const oval = YUZ_OVAL.map((i) => [pts[i].x, pts[i].y] as [number, number]);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of oval) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  const genislik = x1 - x0;
  if (!(genislik > 4) || !(y1 - y0 > 4)) return null;
  const zs = pts.map((p) => p.z).sort((a, b) => a - b);
  const zMed = zs[zs.length >> 1];
  // Geçiş ovalin DIŞINDA: içeride ağın şekli tam korunur (ağırlık 1), dışarıda F boyunca
  // modele devredilir. İçeride sönümleyip modelin eğimine çapalamak baş eğimini ezip alını
  // burnun önüne koyuyordu (ölçüldü 2026-10-12: alın 0,90 > burun 0,73).
  const gecis = Math.max(1, KENAR_SONUM_ORANI * genislik);
  // Yatay satır yerine yüz ekseni: eğik başta da çene-boyun sınırını izle.
  const alin = pts[10], cene = pts[152];
  const dx = cene.x - alin.x, dy = cene.y - alin.y;
  const axis2 = dx * dx + dy * dy;
  if (!(axis2 > 4)) return null;
  const eksen = [alin.x / h, alin.y / h, cene.x / h, cene.y / h, Math.sqrt(axis2 + ((cene.z - alin.z) * w) ** 2) / h] as const;
  const axisT = (x: number, y: number) => ((x - alin.x) * dx + (y - alin.y) * dy) / axis2;
  const jawStart = Math.max(0.55, Math.min(0.85,
    (axisT(pts[172].x, pts[172].y) + axisT(pts[397].x, pts[397].y)) / 2));
  const jawWeight = (x: number, y: number) => {
    const t = Math.max(0, Math.min(1, (1 - axisT(x, y)) / (1 - jawStart)));
    return t * t * (3 - 2 * t);
  };

  const rel = new Float32Array(w * h);
  const agirlik = new Float32Array(w * h);
  // Düzlem de rel ile AYNI çekirdekten geçer (çekirdek doğrusal alanı birebir üretmez);
  // ayrı hesaplanırsa `rel − duzlem` kabartmasına eğim sızar.
  const duzlem = new Float32Array(w * h);
  const ux0 = Math.max(0, Math.floor(x0 - gecis)), ux1 = Math.min(w - 1, Math.ceil(x1 + gecis));
  const uy0 = Math.max(0, Math.floor(y0 - gecis)), uy1 = Math.min(h - 1, Math.ceil(y1 + gecis));
  // Gauss çekirdekli Nadaraya–Watson: en yakın-k ağırlıklandırması gözde/alında Voronoi
  // lekeleri bırakıyordu (ölçüldü, 2026-10-11). σ ağ aralığı mertebesinde (~%4 yüz genişliği).
  // Üçgenler verilirse oval içi ağın GÖRÜNÜR yüzeyinden gelir (bkz. onYuzey); çekirdek yalnız
  // oval dışındaki geçişi ve kenar bandını besler. Çekirdek tek başına burnu eziyordu
  // (ölçüldü 2026-11-11, burun ucu − kanat: ağda 0,20 yüz genişliği, haritada 0,08).
  const zOn = ucgenler ? onYuzey(pts, ucgenler, w, h) : null;
  const yumusak = Math.max(1, UCGEN_KENAR_ORANI * genislik);
  const sigma = Math.max(1, CEKIRDEK_ORANI * genislik);
  const r2max = (3 * sigma) ** 2;
  const inv2s2 = 1 / (2 * sigma * sigma);
  // Per-frame use (video): flat arrays and a per-row candidate list. A point farther than the
  // largest cutoff in y can never pass `d2 > kesme`, and the list keeps the original point order,
  // so the sums are bit-identical to the plain loop over all points.
  const np = pts.length;
  const pX = new Float64Array(np), pY = new Float64Array(np), pZ = new Float64Array(np), pD = new Float64Array(np);
  for (let k = 0; k < np; k++) { pX[k] = pts[k].x; pY[k] = pts[k].y; pZ[k] = pts[k].z; pD[k] = duz(pts[k].x, pts[k].y); }
  const enGenisKesme = Math.sqrt(r2max) + gecis;
  // Oval edges precomputed: the distance runs once per pixel of the face box (the hot path on video).
  const ne = oval.length;
  const eX = new Float64Array(ne), eY = new Float64Array(ne), eDx = new Float64Array(ne), eDy = new Float64Array(ne), eInv = new Float64Array(ne);
  for (let i = 0, j = ne - 1; i < ne; j = i++) {
    eX[i] = oval[j][0]; eY[i] = oval[j][1]; eDx[i] = oval[i][0] - oval[j][0]; eDy[i] = oval[i][1] - oval[j][1];
    eInv[i] = 1 / (eDx[i] * eDx[i] + eDy[i] * eDy[i] || 1);
  }
  const ovalUzaklik = (px: number, py: number) => {
    let en = Infinity;
    for (let i = 0; i < ne; i++) {
      const t = Math.max(0, Math.min(1, ((px - eX[i]) * eDx[i] + (py - eY[i]) * eDy[i]) * eInv[i]));
      const ex = eX[i] + t * eDx[i] - px, ey = eY[i] + t * eDy[i] - py, d2 = ex * ex + ey * ey;
      if (d2 < en) en = d2;
    }
    return Math.sqrt(en);
  };
  const ovalIcinde = (px: number, py: number) => {
    let ic = false;
    for (let i = 0; i < ne; i++) {
      const yj = eY[i], yi = yj + eDy[i];
      if ((yi > py) !== (yj > py) && px < (-eDx[i] * (py - yi)) / (yj - yi) + eX[i] + eDx[i]) ic = !ic;
    }
    return ic;
  };
  const satir = new Int32Array(np);
  for (let y = uy0; y <= uy1; y++) {
    const py = y + 0.5;
    let ns = 0;
    for (let k = 0; k < np; k++) if (Math.abs(pY[k] - py) <= enGenisKesme) satir[ns++] = k;
    for (let x = ux0; x <= ux1; x++) {
      const px = x + 0.5;
      const ic = ovalIcinde(px, py);
      const uzak = ic ? 0 : ovalUzaklik(px, py);
      if (uzak >= gecis) continue;
      // Oval dışında en yakın noktalar 3σ'dan uzak olabilir: çekirdek kesmesi genişletilir
      // (normalize ağırlık yine en yakın bölgenin değerini verir → ağın doğal devamı).
      const kesme = ic ? r2max : (Math.sqrt(r2max) + uzak) ** 2;
      let sw = 0, sz = 0, sd = 0;
      for (let q = 0; q < ns; q++) {
        const k = satir[q];
        const d2 = (pX[k] - px) ** 2 + (pY[k] - py) ** 2;
        if (d2 > kesme) continue;
        const wk = Math.exp(-d2 * inv2s2);
        sw += wk; sz += wk * pZ[k]; sd += wk * pD[k];
      }
      if (sw <= 0) continue;
      const i = y * w + x;
      let z = sz / sw, d = sd / sw;
      if (zOn && ic && zOn[i] < Infinity) {
        // Sınıra yakın iç bantta çekirdek değerine yumuşak dönüş: oval kenarında basamak olmaz.
        const s = Math.min(1, ovalUzaklik(px, py) / yumusak);
        const k = s * s * (3 - 2 * s);
        z += k * (zOn[i] - z); d += k * (duz(px, py) - d);
      }
      duzlem[i] = d;
      // z: küçük = yakın → rölyef + kameraya doğru, piksel cinsinden (z, x ile aynı ölçekte).
      rel[i] = -(z - zMed) * w;
      const t = 1 - uzak / gecis;
      agirlik[i] = t * t * (3 - 2 * t) * jawWeight(px, py);
    }
  }

  // KAFA ELİPSOİDİ: model oval dışındaki alın/saçı sık sık yüzün ÖNÜNE koyuyor (yakın plan
  // portrede saç tepesi en yakın bölge çıktı; kullanıcı: "alın çok ilerde, anatomik değil").
  const sol = pts[234], sag = pts[454];
  const yuzY = cene.y - alin.y;
  const ax = (KAFA_GENISLIK_ORANI * Math.abs(sag.x - sol.x)) / 2;
  const tepe = alin.y - SAC_PAYI * yuzY;
  const cx = (sol.x + sag.x) / 2, cy = (tepe + cene.y) / 2, by = (cene.y - tepe) / 2;
  const cz = KAFA_DERINLIK_ORANI * ax * guc;
  const q = (x: number, y: number) => 1 - ((x - cx) / ax) ** 2 - ((y - cy) / by) ** 2;
  let off = 0, alinRel = 0, alinDuz = 0, n = 0;
  for (const k of ALIN_NOKTALARI) {
    const p = pts[k], qq = q(p.x, p.y);
    if (qq <= 0) continue;
    off += -(p.z - zMed) * w - cz * Math.sqrt(qq);
    alinRel += -(p.z - zMed) * w;
    alinDuz += duz(p.x, p.y);
    n++;
  }
  const duz0 = n ? alinDuz / n : zMed;
  for (let i = 0; i < duzlem.length; i++) duzlem[i] = agirlik[i] > 0 ? -(duzlem[i] - duz0) * w : 0;
  if (!(ax > 2) || !(by > 2) || !(yuzY > 2) || n === 0) return { rel, agirlik, duzlem, eksen, otomatikGuc: otomatik ? guc : undefined };
  off /= n;
  alinRel /= n;
  // Saç payı fiziksel kalır; yüz gücü 1.5 olunca kafatası sınırı gevşemez.
  const pad = SAC_KALINLIK_ORANI * genislik;
  const ust = new Float32Array(w * h);
  const ustAgirlik = new Float32Array(w * h);
  for (let y = Math.max(0, Math.floor(cy - by)); y <= Math.min(h - 1, Math.ceil(cy + by)); y++) {
    for (let x = Math.max(0, Math.floor(cx - ax)); x <= Math.min(w - 1, Math.ceil(cx + ax)); x++) {
      const qq = q(x + 0.5, y + 0.5);
      if (qq <= 0) continue;
      const i = y * w + x;
      const t = Math.min(1, qq / 0.3); // elipsoid kenarında yumuşak sönüm
      ust[i] = Math.min(cz * Math.sqrt(qq) + off + pad, alinRel + pad);
      ustAgirlik[i] = t * t * (3 - 2 * t) * (1 - agirlik[i]) * jawWeight(x + 0.5, y + 0.5);
    }
  }
  return { rel, agirlik, ust, ustAgirlik, duzlem, eksen, otomatikGuc: otomatik ? guc : undefined, sacPayi: pad };
}

/** The maps on another grid. The size of a live depth frame changes with the crop around the subject. */
export function yuzRolyefiBoyutla(r: YuzRolyefi, w: number, h: number): YuzRolyefi {
  if (!r.izgara || (r.izgara.genislik === w && r.izgara.yukseklik === h)) return r;
  const { genislik, yukseklik } = r.izgara, k = h / yukseklik;
  const tasi = (a: Float32Array, olcek = 1) => {
    const o = resampleBilinear(a, genislik, yukseklik, w, h);
    if (olcek !== 1) for (let i = 0; i < o.length; i++) o[i] *= olcek;
    return o;
  };
  return {
    otomatikGuc: r.otomatikGuc, ...(r.sacPayi === undefined ? {} : { sacPayi: r.sacPayi * k }),
    rel: tasi(r.rel, k), agirlik: tasi(r.agirlik), ...(r.duzlem ? { duzlem: tasi(r.duzlem, k) } : {}),
    ...(r.ust && r.ustAgirlik ? { ust: tasi(r.ust, k), ustAgirlik: tasi(r.ustAgirlik) } : {}),
    ...(r.digerleri ? { digerleri: r.digerleri.map((d) => yuzRolyefiBoyutla({ ...d, izgara: r.izgara }, w, h)) } : {}),
  };
}

/**
 * Rölyefi derinliğe harmanlar (yerinde değil, yeni dizi döner).
 * `derinlikBirimiPiksel`: 1 derinlik birimi kaç ızgara pikseline karşılık gelir (motorun
 * dünya eşlemesinden: zSpan / dünya-birimi-başına-piksel). Hedef yüzey:
 *   çapa + rel/derinlikBirimiPiksel + yüksek frekans(d),  çapa = oval içi medyan(d − rel/birim)
 * Otomatik güçte yüz içi %10–90 yayılımı fazla kazancı sınırlar; fiziksel ×1 altına inilmez.
 * Yüzün UZAKLIĞI modelden, ŞEKLİ ve EĞİMİ ağdan, ince doku (göz, dudak) modelden; oval dışında
 * geçiş bandı boyunca model devralır.
 */
export function yuzRolyefiUygula(
  depth: Float32Array,
  w: number,
  h: number,
  rolyef: YuzRolyefi,
  derinlikBirimiPiksel: number,
): Float32Array {
  const out = Float32Array.from(depth);
  if (!(derinlikBirimiPiksel > 0)) return out;
  // Only the face box is touched, so only the face box is processed (per video frame the full-frame
  // pass cost 40-50 ms). The margin covers the 3 px box blur: results match the full-frame pass.
  let x0 = w, x1 = -1, y0 = h, y1 = -1;
  for (let i = 0; i < out.length; i++) {
    if (!(rolyef.agirlik[i] > 0) && !(rolyef.ustAgirlik && rolyef.ustAgirlik[i] > 0)) continue;
    const x = i % w, y = (i - x) / w;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (x1 < 0) return out;
  const PAY = 4;
  x0 = Math.max(0, x0 - PAY); y0 = Math.max(0, y0 - PAY); x1 = Math.min(w - 1, x1 + PAY); y1 = Math.min(h - 1, y1 + PAY);
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  if (bw === w && bh === h) return yuzRolyefiTamKare(depth, w, h, rolyef, derinlikBirimiPiksel);
  const kes = (a: Float32Array) => {
    const o = new Float32Array(bw * bh);
    for (let y = 0; y < bh; y++) o.set(a.subarray((y0 + y) * w + x0, (y0 + y) * w + x0 + bw), y * bw);
    return o;
  };
  const bolge = yuzRolyefiTamKare(kes(depth), bw, bh, {
    otomatikGuc: rolyef.otomatikGuc, sacPayi: rolyef.sacPayi, rel: kes(rolyef.rel), agirlik: kes(rolyef.agirlik),
    ...(rolyef.ust && rolyef.ustAgirlik ? { ust: kes(rolyef.ust), ustAgirlik: kes(rolyef.ustAgirlik) } : {}),
    ...(rolyef.duzlem ? { duzlem: kes(rolyef.duzlem) } : {}),
  }, derinlikBirimiPiksel);
  for (let y = 0; y < bh; y++) out.set(bolge.subarray(y * bw, (y + 1) * bw), (y0 + y) * w + x0);
  return out;
}

function yuzRolyefiTamKare(
  depth: Float32Array,
  w: number,
  h: number,
  rolyef: YuzRolyefi,
  derinlikBirimiPiksel: number,
): Float32Array {
  const out = Float32Array.from(depth);
  // Çapa SABİT: oval içinde medyan(d − rel/birim). Yüzün genel uzaklığı modelden, şekli ve
  // EĞİMİ (baş öne/arkaya dönüşü) ağdan. Modelin kenar eğimine düzlem oturtmak ağın eğimini
  // eziyordu (alın burnun önüne geçti, ölçüldü 2026-10-12).
  const fark: number[] = [];
  let olcek = 1;
  const D = rolyef.duzlem;
  if ((rolyef.otomatikGuc ?? 1) > 1) {
    const model: number[] = [], ag: number[] = [], xs: number[] = [], ys: number[] = [];
    for (let i=0;i<depth.length;i++) if (rolyef.agirlik[i]>=0.999) {
      model.push(depth[i]); ag.push(rolyef.rel[i]/derinlikBirimiPiksel);
      xs.push(i%w); ys.push(Math.floor(i/w));
    }
    if (D && model.length>=16) {
      // Poz kabartma değildir: iki yayılım da kendi yüz düzlemi çıkarılarak ölçülür, yoksa
      // eğik baş "güçlü rölyef" sayılıp ek kazancın tamamını alıyordu.
      for (const v of [model, ag]) {
        const [a,b,c] = duzlemOturt(xs,ys,v);
        for (let k=0;k<v.length;k++) v[k] -= a*xs[k]+b*ys[k]+c;
      }
    }
    if (model.length>=16) {
      model.sort((a,b)=>a-b); ag.sort((a,b)=>a-b);
      const lo=Math.floor(model.length*.1), hi=Math.floor(model.length*.9);
      const modelYay=model[hi]-model[lo], agYay=ag[hi]-ag[lo];
      // Ek kazanç zayıf modelle birleşince yanakları geriye çekip yüzü sivriltiyordu.
      // Ağın fiziksel ×1 şekli/eğimi korunur; yalnız üstündeki sanatsal güç kısılır.
      if (agYay>0) olcek=Math.min(1,Math.max(1/rolyef.otomatikGuc!,modelYay/agYay));
    }
  }
  // Etkin rölyef: düzlem ×1, kabartma × ölçek (düzlem yoksa eski davranış: tümü × ölçek).
  const relAt = (i: number) => (D ? D[i] + (rolyef.rel[i] - D[i]) * olcek : rolyef.rel[i] * olcek);
  for (let i = 0; i < depth.length; i++) {
    if (rolyef.agirlik[i] >= 0.999) fark.push(depth[i] - relAt(i) / derinlikBirimiPiksel);
  }
  if (fark.length < 16) return out;
  fark.sort((a, b) => a - b);
  const c0 = fark[fark.length >> 1];
  const capa = (_x: number, _y: number) => c0;
  const bulanik = kutuBulanik(depth, w, h, 3);
  for (let i = 0; i < depth.length; i++) {
    const a = rolyef.agirlik[i];
    if (!(a > 0)) continue;
    const hedef = capa((i % w) / w, Math.floor(i / w) / h) + relAt(i) / derinlikBirimiPiksel + (depth[i] - bulanik[i]);
    if (!Number.isFinite(hedef)) continue;
    out[i] = Math.min(1, Math.max(0, depth[i] + a * (hedef - depth[i])));
  }
  // Kafa elipsoidi üst sınırı: oval dışındaki alın/saç kafatası yüzeyinin önündeyse geri it.
  if (rolyef.ust && rolyef.ustAgirlik) {
    for (let i = 0; i < out.length; i++) {
      const a = rolyef.ustAgirlik[i];
      if (!(a > 0)) continue;
      const pad = rolyef.sacPayi ?? 0;
      const ust = olcek === 1 ? rolyef.ust[i] : (rolyef.ust[i]-pad)*olcek+pad;
      const sinir = capa((i % w) / w, Math.floor(i / w) / h) + ust / derinlikBirimiPiksel;
      if (out[i] > sinir) out[i] = Math.max(0, out[i] - a * (out[i] - sinir));
    }
  }
  return out;
}

function kutuBulanik(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, n = 0;
    for (let k = -r; k <= r; k++) { const xx = x + k; if (xx >= 0 && xx < w) { s += src[y * w + xx]; n++; } }
    tmp[y * w + x] = s / n;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, n = 0;
    for (let k = -r; k <= r; k++) { const yy = y + k; if (yy >= 0 && yy < h) { s += tmp[yy * w + x]; n++; } }
    out[y * w + x] = s / n;
  }
  return out;
}
