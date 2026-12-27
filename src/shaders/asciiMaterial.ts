import { POSITION_TEXTURE_SIZE } from '../engine/buffers';
import * as THREE from 'three';
import { SOURCE_COLOR_GLSL, LIVE_MASK_GLSL } from './sourceColor.ts';
import { PHOTO_RAY_POSITION } from '../engine/reconstruction/portraitAnatomy.ts';
import { POINTS_DEPTH_RANGE } from '../engine/buffers';
import type { ParamDef } from '../engine/params';

/**
 * ASCII MATERIAL — render katmanı, ikinci render modu. Sahiplik: Zeynep.
 *
 *   engine.setPointsMaterial(createAsciiMaterial())
 *
 * Sözleşme `pointCloudMaterial.ts` ile birebir aynı (ARCHITECTURE.md · Point
 * Cloud Sözleşmesi): konumlar `uPositions` texture'ından okunur, geometri
 * yalnızca `aUv` taşır, z orijine ortalıdır, `w` parçacık opaklığıdır (α) ve
 * `gl_PointSize` bölmesinde `max(-mv.z, 0.1)` kırpması korunur.
 *
 * Fark: her parçacık daire yerine bir ASCII karakteri çizer. Karakter,
 * parçacığın derinliğine göre seçilir — uzak seyrek, yakın yoğun. Jitter
 * tohumu aUv hash'iyle türetilir (w artık tohum taşımaz).
 */

/** Hazır karakter setleri. İlki varsayılan. Hepsi boştan doluya sıralı. */
export const CHAR_SETS: { label: string; chars: string }[] = [
  { label: 'ASCII', chars: ' .:-=+*#%@' },
  { label: 'Blok', chars: ' ░▒▓█' },
  { label: 'Nokta', chars: ' ·∙•●' },
  { label: 'Çizgi', chars: ' /\\|-_' },
];

/** Atlastaki bir karakter hücresinin piksel boyutu. */
const CELL = 64;

/** Bu eşiğin altındaki glif kapsaması karakter sayılmaz (kenar kirini temizler). */
const ALPHA_CUTOFF = 0.35;

/** Surrogate çiftlerine dayanıklı karakter listesi. */
function toChars(chars: string): string[] {
  return Array.from(chars);
}

export interface AsciiMaterialUniforms {
  /**
   * Simülasyonun ping-pong RT texture'ı. Değerini Engine her karede yazar;
   * material asla atama yapmaz. İlk kare çizilmeden önce Engine mutlaka
   * yazdığı için başlangıçtaki null hiçbir draw call'a ulaşmaz.
   */
  uPositions: { value: THREE.Texture | null };
  /** Photo on camera rays and its face correction (portraitAnatomy.ts); Engine writes all three. */
  uPhotoRayDistance: { value: number };
  uPortraitDelta: { value: THREE.Texture | null };
  uPortraitWeight: { value: number };
  /** Çalışma zamanında üretilen karakter atlası (N×1 hücre). */
  uAtlas: { value: THREE.Texture };
  /**
   * Aktif karakter setinin hücre sayısı. Uniform string tutamaz: gliflerin
   * kendisi `uAtlas`'ta, buradaki sayı hücre haritalamasını sürer.
   * `setCharSet()` ikisini birlikte günceller.
   */
  uCharSet: { value: number };
  /** Share of the cell that any glyph of the set covers (glyphSpan). */
  uGlyphSpan: { value: number };
  /** First nonblank atlas cell for the full-photo depth ramp. */
  uFirstVisibleGlyph: { value: number };
  /** 8..40 — karakterler okunabilir kalsın diye noktalardan büyük */
  uPointSize: { value: number };
  /** 0..1 — aUv hash tohumuyla boyut saçılması; 0 = hepsi eşit boyutta */
  uSizeJitter: { value: number };
  /** Renderer pixel ratio / startup ratio (Engine). Keeps glyphs steady under adaptive DPR. */
  uDprScale: { value: number };
  uVideoFootprint: { value: number };
  uVideoWorldStep: { value: number };
  uViewportHeightPx: { value: number };
  /** karakter rengi */
  uColor: { value: THREE.Color };
  /** hücre arkasındaki dolgu rengi */
  uBgColor: { value: THREE.Color };
  /** 0..1 — dolgu opaklığı; 0 = hücre arkası tamamen şeffaf */
  uBgOpacity: { value: number };
  /** −0.5..0.5 — karakter seçimini yoğun (+) ya da seyrek (−) tarafa kaydırır */
  uDepthBias: { value: number };
  /** 0..1 — 0 = saf derinlik haritası, 1 = karakterler tohuma göre karışık */
  uCharRandom: { value: number };
  /**
   * Fotoğraf renk texture'ı (Tur 11): konum grid'iyle aynı eşleme (sampler.ts
   * sampleImageGrid). Değerini Engine.setPhoto yazar; null iken uHasImage =
   * 0'dır ve uColor/uBgColor kullanılır.
   */
  uImageTexture: { value: THREE.Texture | null };
  uDecodeVideo: { value: number };
  /** 0 = fotoğraf yok (uColor/uBgColor), 1 = fotoğraf renkleri açık */
  uHasImage: { value: number };
  /**
   * Nesne ayırma (Tur 12 — şikayet 4): 1 → arka plan parçacıkları (w < 0.5)
   * tamamen atılır (beyaz kağıt/perde yok, yalnızca büst); 0 → tüm sahne
   * çizilir ve arka plan pikselleri parlayıp özneyi yutmasın diye karartılır.
   * Değerini Engine.setObjectSeparation yazar.
   */
  uObjectSeparation: { value: number };
  /**
   * Renk modu (Tur 12 — şikayet 3): 1 (varsayılan) → karakter ve dolgu
   * rengi doğrudan görselin RGB dokusundan (uImageTexture); 0 → dokular
   * yok sayılır, uColor/uBgColor kullanılır. Değerini
   * Engine.setUseTextureColor yazar.
   */
  uUseTextureColor: { value: number };
  /** Gün A (fog) — global look köprüsünden (Engine.lookUniforms) yazılır. */
  uFogDensity: { value: number };
  uFogColor: { value: THREE.Color };
}

/**
 * Parametre sözleşmesi (Gün 4): ascii modunun preset'e giren kolları.
 * uAtlas/uCharSet uniform değil API'dir (setCharSet) — burada yoklar;
 * aktif karakter seti (charSet) preset'e string olarak renderer düğümünün
 * params'ında gider, setCharSet ile geri yüklenir.
 */
export const ASCII_PARAMS: ParamDef[] = [
  { key: 'uPointSize', label: 'karakter boyutu', min: 8, max: 40, default: 16 },
  { key: 'uSizeJitter', label: 'boyut saçılması', min: 0, max: 1, default: 0 },
  { key: 'uColor', label: 'karakter rengi', min: 0, max: 1, default: 0, kind: 'color' },
  { key: 'uBgColor', label: 'dolgu rengi', min: 0, max: 1, default: 0, kind: 'color' },
  { key: 'uBgOpacity', label: 'dolgu opaklığı', min: 0, max: 1, default: 0 },
  { key: 'uDepthBias', label: 'derinlik kayması', min: -0.5, max: 0.5, default: 0 },
  { key: 'uCharRandom', label: 'karakter rastgeleliği', min: 0, max: 1, default: 0 },
];

/** ShaderMaterial, uniform'ları tipli görünsün ve atlas takası kapsansın diye. */
export type AsciiMaterial = THREE.ShaderMaterial & {
  uniforms: AsciiMaterialUniforms;
  /**
   * Aktif karakter seti. Kaynak doğruluk burada: UI unmount olup geri
   * geldiğinde seçili seti buradan okur, kendi hatırladığını varsaymaz.
   */
  charSet: string;
  /**
   * Karakter setini değiştirir: atlası yeniden üretir, eskisini bırakır ve
   * `uCharSet`'i yeni hücre sayısına eşitler. Shader'ın yeniden derlenmesi
   * gerekmez — hücre sayısı uniform, derleme zamanı sabiti değil.
   */
  setCharSet: (chars: string) => void;
};

/**
 * Karakter atlasını çalışma zamanında canvas2d ile üretir — dosya indirme yok.
 * Karakterler tek satırda, yoğunluk sırasına göre; siyah zemine beyaz monospace.
 * Beyaz kapsamayı maske olarak kullanırız (kırmızı kanal).
 */
function createAtlasTexture(chars: string[]): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = CELL * chars.length;
  canvas.height = CELL;

  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = '#fff';
  ctx.font = `${Math.round(CELL * 0.78)}px ui-monospace, "Cascadia Mono", Consolas, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < chars.length; i++) {
    ctx.fillText(chars[i], i * CELL + CELL / 2, CELL / 2);
  }

  const texture = new THREE.CanvasTexture(canvas);
  // Hücre sınırları keskin kalsın: glif bulanıklaşırsa ASCII okunmaz olur.
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  return texture;
}

/** Share of the cell, around its centre, that holds every glyph; the rest is empty for all of them. */
function glyphSpan(atlas: THREE.CanvasTexture): number {
  const { width, height } = atlas.image as HTMLCanvasElement;
  const { data } = (atlas.image as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, width, height);
  let reach = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!data[(y * width + x) * 4]) continue;
    const column = x % CELL;
    reach = Math.max(reach, CELL / 2 - column, column + 1 - CELL / 2, CELL / 2 - y, y + 1 - CELL / 2);
  }
  return reach * 2 / CELL;
}

/**
 * Playing video: do not raster the empty rim of the cell. Characters overlap hundreds of times and the
 * rim is most of their area. A cell fill needs the whole square; a still photo keeps it too, because the
 * smaller square samples the glyph edges a fraction of a texel apart. No varying: one more changes the
 * rounding of the others and with it a few photo pixels.
 */
const GLYPH_SPAN_GLSL = /* glsl */ `
  uniform float uGlyphSpan;
  float glyphSpan() { return uVideoFootprint > 0.5 && uBgOpacity <= 0.0 ? uGlyphSpan : 1.0; }
`;

const VERTEX = /* glsl */ `
  uniform sampler2D uPositions;
  ${PHOTO_RAY_POSITION}
  uniform float uPointSize;
  uniform float uSizeJitter;
  uniform float uDprScale;
  uniform float uVideoFootprint;
  uniform float uVideoWorldStep;
  uniform float uViewportHeightPx;
  uniform float uBgOpacity;
  ${GLYPH_SPAN_GLSL}
  uniform float uCharSet;
  uniform float uFirstVisibleGlyph;
  uniform float uDepthBias;
  uniform float uCharRandom;

  attribute vec2 aUv;

  varying vec2 vUv;
  varying float vDepth;
  varying float vSeed;
  varying float vOpacity;
  varying float vViewDepth;

  void main() {
    vec4 pos = texture2D(uPositions, aUv);

    // Tur 11: renk, konumla aynı texel'i örnekler (uImageTexture grid ile
    // birebir eşleşir) — karakter kendi fotoğraf pikselinin rengini alır.
    vUv = aUv;

    // z orijin etrafında ortalı (−1..+1) → karakter seçimi 0..1.
    vDepth = clamp(pos.z / ${POINTS_DEPTH_RANGE.toFixed(1)} + 0.5, 0.0, 1.0);

    // w = parçacık opaklığı (α): 1 ön plan, 0.4 arka plan (Tur 11 — tek
    // buffer). Veri katmanı yazar, simülasyon korur.
    vOpacity = clamp(pos.w, 0.0, 1.0);

    // Tohum artık aUv hash'i: parçacık başına sabit, 0..1, boyut saçılması
    // ve karakter rastgeleliği buradan gelir (karakter karede titremez).
    vSeed = fract(sin(aUv.x * 12.9898 + aUv.y * 78.233) * 43758.5453);

    vec4 mv = modelViewMatrix * vec4(photoRayPosition(aUv), 1.0);
    vViewDepth = -mv.z;

    // Tohumla boyut saçılması. 1 etrafında simetrik: ortalama boyut sabit kalır,
    // uSizeJitter = 0 iken çarpan tam 1 olur (saçılma kapanır).
    float jitter = mix(1.0 - uSizeJitter, 1.0 + uSizeJitter, vSeed);

    // max() kırpması ZORUNLU: kameranın arkasına/üstüne düşen noktalarda
    // -mv.z ~ 0 olur, bölme patlar ve dev karakterler ekranı doldurur.
    // Physical pixels: the DPR scale keeps glyphs from growing when adaptive
    // DPR lowers the pixel ratio.
    if (uVideoFootprint > 0.5) {
      gl_PointSize = uPointSize * jitter * uVideoWorldStep * projectionMatrix[1][1]
        * 0.5 * uViewportHeightPx / max(-mv.z, 0.1);
    } else {
    gl_PointSize = uPointSize * jitter * uDprScale / max(-mv.z, 0.1);
    }

    gl_PointSize *= glyphSpan();
    // Nor blank characters (the margin keeps clear of the fragment stage's own rounding).
    if (glyphSpan() < 1.0 && mix(clamp(vDepth + uDepthBias, 0.0, 1.0), vSeed, uCharRandom)
        * uCharSet < uFirstVisibleGlyph - 0.001) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      return;
    }

    gl_Position = projectionMatrix * mv;
  }
`;

const FRAGMENT = /* glsl */ `
  uniform sampler2D uAtlas;
  uniform float uCharSet;
  uniform float uFirstVisibleGlyph;
  uniform vec3 uColor;
  uniform vec3 uBgColor;
  uniform float uBgOpacity;
  uniform float uDepthBias;
  uniform float uCharRandom;
  uniform sampler2D uImageTexture;
  ${SOURCE_COLOR_GLSL}
  ${LIVE_MASK_GLSL}
  uniform float uHasImage;
  uniform float uObjectSeparation;
  uniform float uVideoFootprint;
  ${GLYPH_SPAN_GLSL}
  uniform float uUseTextureColor;
  uniform float uFogDensity;
  uniform vec3 uFogColor;

  varying vec2 vUv;
  varying float vDepth;
  varying float vSeed;
  varying float vOpacity;
  varying float vViewDepth;

  const float ALPHA_CUTOFF = ${ALPHA_CUTOFF};

  void main() {
    // Tur 12 (şikayet 4): nesne ayırma AÇIK iken arka plan parçacıkları
    // (w = BACKDROP_OPACITY < 0.5) tamamen atılır — yalnızca büst kalır.
    // VIDEO: backdrop is DIMMED, never discarded (the subject stays readable
    // against a still-visible scene). Photo keeps the discard.
    if (uVideoFootprint < 0.5 && uObjectSeparation > 0.5 && vOpacity < 0.5) discard;

    // Derinlikten gelen hücre konumu ile tohumdan gelen rastgele konumun
    // karışımı: uCharRandom = 0 → saf derinlik, 1 → parçacık başına rastgele
    // (tohum sabit olduğu için karakter karede titremez).
    float d = clamp(vDepth + uDepthBias, 0.0, 1.0);
    float mixed = mix(d * uCharSet, vSeed * uCharSet, uCharRandom);
    float index = clamp(floor(mixed), 0.0, uCharSet - 1.0);
    // A blank glyph must not erase distant surfaces in a full photo.
    if (uHasImage > 0.5 && uVideoFootprint < 0.5 && uObjectSeparation < 0.5) {
      index = max(index, uFirstVisibleGlyph);
    }

    // gl_PointCoord'u atlasın o hücresine haritala. Dikey ters çevrilir:
    // gl_PointCoord.y aşağı doğru artar, CanvasTexture ise flipY = true ile
    // yüklenir (v = 1 → canvas'ın üstü). Çevrilmezse karakterler baş aşağı çıkar.
    vec2 uv = vec2(
      (index + gl_PointCoord.x) / uCharSet,
      1.0 - gl_PointCoord.y
    );
    if (glyphSpan() < 1.0) {
      vec2 cell = 0.5 + (gl_PointCoord - 0.5) * glyphSpan();
      uv = vec2((index + cell.x) / uCharSet, 1.0 - cell.y);
    }

    // Atlas siyah zemine beyaz: kırmızı kanal glif kapsamasıdır.
    float mask = texture2D(uAtlas, uv).r;
    float glyph = mask * step(ALPHA_CUTOFF, mask);

    // Karakter, hücre dolgusunun ÜSTÜNE gelir (source-over). Eşiğin altı artık
    // fragment'i atmaz — dolgu varsa hücre yine boyanmalı; yalnızca ikisi de
    // yoksa atılır. Opaklık (Tur 11): ön plan 1.0, arka plan noktaları 0.4 —
    // iki katman tek buffer'da, tek draw call.
    // VIDEO: dozens of cells overlap, so a dim alpha added up to a bright background; dim the colour.
    float opacity = presentedOpacity(vUv, vOpacity, 0.2);
    float alpha = (glyph + uBgOpacity * (1.0 - glyph)) * mix(opacity, 1.0, step(0.5, uVideoFootprint));
    if (alpha < 0.001) discard;

    // Renk (Tur 12 — şikayet 3): uUseTextureColor AÇIK ve doku varsa karakter
    // ve dolgu fotoğrafın/videonun kendi piksel rengini taşır; KAPALI ise
    // uColor/uBgColor kullanılır.
    vec3 col;
    if (uHasImage > 0.5 && uUseTextureColor > 0.5) {
      col = decodeSourceColor(texture2D(uImageTexture, sourceColorUv(vUv))).rgb;
    } else {
      col = (uColor * glyph + uBgColor * uBgOpacity * (1.0 - glyph)) / alpha;
    }
    // Tur 12 (şikayet 4): nesne ayırma KAPALI iken arka plan pikselleri
    // derinlikle karartılır (×0.4) — parlak duvar büstü yutmasın.
    if (uVideoFootprint < 0.5 && uObjectSeparation < 0.5 && vOpacity < 0.5) col *= 0.4;
    if (uVideoFootprint > 0.5) col *= opacity;

    // Gün A (fog): kamera uzaklığıyla üstel sis — uFogDensity = 0 iken
    // görünüm hiç değişmez. Uzak karakterler arka rengine yığılır.
    float fogF = 1.0 - exp(-uFogDensity * uFogDensity * vViewDepth * vViewDepth);
    col = mix(col, uFogColor, fogF);

    gl_FragColor = vec4(col, alpha);
  }
`;

export function createAsciiMaterial(): AsciiMaterial {
  // `let`: setCharSet atlası takas eder, dispose kancası güncelini bırakmalı.
  const defaultChars = toChars(CHAR_SETS[0].chars);
  let atlas = createAtlasTexture(defaultChars);

  // Her material kendi uniform objesini alır; iki instance state paylaşmaz.
  const uniforms: AsciiMaterialUniforms = {
    uPositions: { value: null },
    uPhotoRayDistance: { value: 0 },
    uPortraitDelta: { value: null },
    uPortraitWeight: { value: 0 },
    uAtlas: { value: atlas },
    uCharSet: { value: defaultChars.length },
    uFirstVisibleGlyph: { value: Math.max(0, defaultChars.findIndex((char) => char.trim() !== '')) },
    uGlyphSpan: { value: glyphSpan(atlas) },
    uPointSize: { value: 16 },
    uSizeJitter: { value: 0 },
    // 1 outside Engine: the startup size, unchanged.
    uDprScale: { value: 1 },
    uVideoFootprint: { value: 0 },
    uVideoWorldStep: { value: 2 / POSITION_TEXTURE_SIZE },
    uViewportHeightPx: { value: 0 },
    uColor: { value: new THREE.Color(0.85, 0.95, 0.85) },
    uBgColor: { value: new THREE.Color(0.02, 0.02, 0.04) },
    uBgOpacity: { value: 0 },
    uDepthBias: { value: 0 },
    uCharRandom: { value: 0 },
    // Tur 11: fotoğraf bağlanana kadar kapalı — Engine.setPhoto açar.
    uImageTexture: { value: null },
    uDecodeVideo: { value: 0 },
    uHasImage: { value: 0 },
    // Tur 12: nesne ayırma kapalı (tüm sahne), renk modu açık (doku) —
    // değerleri Engine yönetir.
    uObjectSeparation: { value: 0 },
    uUseTextureColor: { value: 1 },
    // Gün A (fog): kapalı başlar — Engine.lookUniforms her karede işler.
    uFogDensity: { value: 0 },
    uFogColor: { value: new THREE.Color(0.02, 0.03, 0.07) },
  };

  const material = new THREE.ShaderMaterial({
    name: 'ascii',
    // ShaderMaterial index signature'lı bir uniform sözlüğü bekler; dışarıya
    // açtığımız katı arayüzü bozmamak için daraltma yalnızca burada.
    uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    transparent: true,
    // Karakterler üst üste binerse öndeki kazansın istemiyoruz; sıralama yok,
    // derinlik yazımı kapalı. Normal blending (additive değil).
    depthWrite: false,
    blending: THREE.NormalBlending,
  });

  const ascii = material as AsciiMaterial;
  ascii.charSet = CHAR_SETS[0].chars;

  ascii.setCharSet = (chars: string) => {
    const list = toChars(chars);
    // Boş set atlası 0 genişlikte yapar ve uCharSet'i 0'a çeker: bölme patlar.
    if (list.length === 0) return;
    const next = createAtlasTexture(list);
    atlas.dispose(); // eski atlas GPU'da kalmasın
    atlas = next;
    uniforms.uAtlas.value = next;
    uniforms.uCharSet.value = list.length;
    uniforms.uGlyphSpan.value = glyphSpan(next);
    uniforms.uFirstVisibleGlyph.value = Math.max(0, list.findIndex((char) => char.trim() !== ''));
    ascii.charSet = chars;
  };

  // Material.dispose() uniform'daki texture'ı kendiliğinden bırakmaz. Render
  // modları takas edilirken (Engine eskisini dispose eder) atlas sızmasın.
  // Closure `atlas` bağını okur: setCharSet sonrası güncel olanı bırakır.
  ascii.addEventListener('dispose', () => atlas.dispose());

  return ascii;
}
