import type * as THREE from 'three';
import { Engine } from './engine';
import { createPointCloudMaterial, POINTS_PARAMS } from './shaders/pointCloudMaterial';
import { createAsciiMaterial, ASCII_PARAMS } from './shaders/asciiMaterial';
import { createNeonWireMaterial, NEON_PARAMS } from './shaders/neonWireMaterial';
import { createSolidMaterial, SOLID_PARAMS } from './shaders/solidMaterial';
import { createDefaultGraph } from './engine/graph';
import { assertPreset } from './engine/preset';
import {
  createSignatureElement,
  createSkeletonElement,
  EMBED_CHROME_CSS,
} from './ui/embedChrome';

/**
 * EMBED MODU (Gün 6 — Emre).
 *
 * <spatial-canvas> custom element: aynı bundle, mode=embed bayrağı.
 * UI mount edilmez; depth modeli yalnızca preset istiyorsa lazy yüklenir.
 * WebGL yoksa statik görsel fallback'e düşer.
 *
 * Kullanım:
 *   <spatial-canvas src="photo.jpg" preset="..." mode="points"></spatial-canvas>
 *   <script type="module" src="/embed.js"></script>
 */

declare global {
  interface Window {
    SpatialCanvas?: typeof SpatialCanvasElement;
  }
}

const EMBED_STYLES = `
  :host { display: block; width: 100%; height: 100%; min-height: 300px; }
  .container { width: 100%; height: 100%; position: relative; }
  .fallback { width: 100%; height: 100%; object-fit: cover; display: none; }
  .error { color: #c66; font: 12px monospace; padding: 8px; }
${EMBED_CHROME_CSS}
`;

class SpatialCanvasElement extends HTMLElement {
  private engine: Engine | null = null;
  private container: HTMLDivElement | null = null;
  private fallbackImg: HTMLImageElement | null = null;
  private observer: IntersectionObserver | null = null;
  private loaded = false;
  private skeleton: HTMLElement | null = null;
  private skeletonTimer = 0;
  private sourceGeneration = 0;
  /** Render modu material'ları — burada üretilir, burada bırakılır. */
  private materials: {
    points: THREE.Material;
    ascii: THREE.Material;
    neon: THREE.Material;
    solid: THREE.Material;
  } | null = null;

  static get observedAttributes() {
    return ['src', 'preset', 'mode', 'width', 'height'];
  }

  connectedCallback() {
    if (this.loaded) return;
    this.loaded = true;
    // Element DOM'da taşınırsa disconnect + connect gelir; `attachShadow`
    // ikinci çağrıda fırlatır. Kök bir kez açılır, yeniden bağlanmada temizlenir.
    if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
    this.shadowRoot!.replaceChildren();
    const style = document.createElement('style');
    style.textContent = EMBED_STYLES;
    this.shadowRoot!.appendChild(style);
    this.container = document.createElement('div');
    this.container.className = 'container';
    this.shadowRoot!.appendChild(this.container);
    this.fallbackImg = document.createElement('img');
    this.fallbackImg.className = 'fallback';
    this.fallbackImg.alt = 'spatial-canvas fallback';
    this.container.appendChild(this.fallbackImg);

    // Gömülü görünüm: yüklenirken siyah boşluk yerine nefes alan iskelet, ve
    // köşede küçük saydam imza. Tanım EmbedView ile ortak (ui/embedChrome).
    this.container.classList.add('sc-embed-root');
    this.skeleton = createSkeletonElement(document);
    this.container.appendChild(this.skeleton);
    this.container.appendChild(createSignatureElement(document));

    // WebGL yoksa fallback'e düş
    if (!this.checkWebGL()) {
      this.showFallback('WebGL desteklenmiyor');
      return;
    }

    // Lazy load: görünür olana kadar bekle
    if ('IntersectionObserver' in window) {
      this.observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              this.observer?.disconnect();
              this.initEngine();
              break;
            }
          }
        },
        { rootMargin: '100px' },
      );
      this.observer.observe(this);
    } else {
      this.initEngine();
    }
  }

  disconnectedCallback() {
    this.sourceGeneration++;
    this.observer?.disconnect();
    this.observer = null;
    clearInterval(this.skeletonTimer);
    this.engine?.dispose();
    this.engine = null;
    // Material sahipliği çağırandadır (Engine yalnızca kendi yer tutucusunu
    // bırakır) — embed de kendi ürettiklerini burada bırakır.
    if (this.materials) {
      for (const material of Object.values(this.materials)) material.dispose();
      this.materials = null;
    }
    this.container = null;
    this.fallbackImg = null;
    this.skeleton = null;
    // Yeniden bağlanırsa connectedCallback baştan kursun.
    this.loaded = false;
  }

  /** İlk kare çizildiyse iskeleti kaldırır ve yoklamayı durdurur. */
  private hideSkeletonWhenDrawn() {
    if (!this.engine || this.engine.fps <= 0) return;
    clearInterval(this.skeletonTimer);
    this.skeleton?.remove();
    this.skeleton = null;
  }

  attributeChangedCallback(name: string, oldVal: string | null, newVal: string | null) {
    if (oldVal === newVal) return;
    if (name === 'src' && this.engine) {
      this.loadSource(newVal);
    }
    if (name === 'preset' && this.engine) {
      this.applyPreset(newVal);
    }
    if (name === 'mode' && this.engine) {
      this.applyMode(newVal);
    }
  }

  /** Render modunu ada göre uygular (points | ascii | neon | solid). */
  private applyMode(mode: string | null) {
    if (!mode || !this.engine || !this.materials) return;
    // Attribute kullanıcı girdisi: düz indeksleme mode="constructor" için
    // prototip üyesi döndürür ve kontrolü geçerdi.
    if (!Object.hasOwn(this.materials, mode)) {
      console.warn(`[spatial-canvas] bilinmeyen mode: '${mode}'`);
      return;
    }
    const material = (this.materials as Record<string, THREE.Material>)[mode];
    this.engine.setPointsMaterial(material);
    this.engine.selectRenderMode(mode);
  }

  private checkWebGL(): boolean {
    try {
      const canvas = document.createElement('canvas');
      return !!(canvas.getContext('webgl2') || canvas.getContext('webgl'));
    } catch {
      return false;
    }
  }

  private showFallback(msg: string) {
    if (this.fallbackImg) {
      this.fallbackImg.style.display = 'block';
      const src = this.getAttribute('src');
      if (src) this.fallbackImg.src = src;
    }
    const err = document.createElement('div');
    err.className = 'error';
    err.textContent = msg;
    this.shadowRoot?.appendChild(err);
  }

  private async initEngine() {
    if (!this.container) return;
    try {
      this.engine = new Engine(this.container);
      // Materyalleri kaydet (embed'de UI yok ama preset modu uygulanabilir).
      // Aktif material KAYITLI OLANIN AYNISI olmalı: ayrı bir
      // createPointCloudMaterial() çağrısı fazladan bir instance üretir,
      // preset 'points' moduna geçtiğinde kayıtlı olana takas edilir ve
      // fazladan üretilen hiç bırakılmadan GPU'da kalırdı.
      // Ayrıca registry adı eşleşmediği için renderMode/solid mantığını
      // da yanlış beslerdi (Emre tarafındaki aynı düzeltme).
      this.materials = {
        points: createPointCloudMaterial(),
        ascii: createAsciiMaterial(),
        neon: createNeonWireMaterial(),
        solid: createSolidMaterial(),
      };
      this.engine.registerRenderMode('points', this.materials.points, POINTS_PARAMS);
      this.engine.registerRenderMode('ascii', this.materials.ascii, ASCII_PARAMS);
      this.engine.registerRenderMode('neon', this.materials.neon, NEON_PARAMS);
      this.engine.registerRenderMode('solid', this.materials.solid, SOLID_PARAMS);
      this.engine.setPointsMaterial(this.materials.points);
      this.engine.setGraph(createDefaultGraph());
      // `mode` observedAttributes'ta ilan edilmişti ama hiçbir yerde
      // OKUNMUYORDU (ölü API). Artık mod gerçekten uygulanır.
      this.applyMode(this.getAttribute('mode'));

      const src = this.getAttribute('src');
      const engine = this.engine;
      if (src) await this.loadSource(src);
      if (this.engine !== engine) return;

      const preset = this.getAttribute('preset');
      if (preset) this.applyPreset(preset);

      // GÜN 6 (URL): attribute yoksa URL paramları kullanılır.
      this.applyUrlParams();

      // İskelet ilk KARE çizilene kadar durur. Engine'in kurulmuş olması
      // yetmez: depth gelene kadar sahne boştur, iskeleti erken kaldırmak
      // siyah bir boşluk gösterirdi. fps > 0 ilk karenin kanıtı.
      this.skeletonTimer = window.setInterval(() => this.hideSkeletonWhenDrawn(), 200);
    } catch (err) {
      this.showFallback(err instanceof Error ? err.message : 'Engine başlatılamadı');
    }
  }

  private async loadSource(src: string | null) {
    const generation = ++this.sourceGeneration;
    const engine = this.engine;
    if (!src || !engine) return;
    // Model work cannot be cancelled; obsolete results must not reach a new source or connection.
    const current = () => generation === this.sourceGeneration && this.engine === engine;
    try {
      const img = await loadImage(src);
      if (!current()) return;
      // Depth modeli lazy: yalnızca fotoğraf varsa yüklenir
      const { estimateDepth, FOTO_KALITE } = await import('./depth');
      if (!current()) return;
      const depth = await estimateDepth(img, FOTO_KALITE);
      if (!current()) return;
      engine.setPhoto(img);
      engine.setSahneDerinligi(depth.sahneDerinligi ?? null);
      engine.setMetricPhotoGeometry(depth.metricGeometry ?? null);
      engine.setDepth(depth.data, depth.width, depth.height);
    } catch (err) {
      if (!current()) return;
      this.showFallback(`Görsel yüklenemedi: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * GÜN 6 (URL): attribute'ları çevre URL'inden gelir — <spatial-canvas
   * src="..."> yerine aynı sayfa farklı URL. src boşsa kullanmaz.
   */
  private applyUrlParams() {
    const params = new URLSearchParams(window.location.search);
    const src = params.get('src');
    if (src && !this.getAttribute('src')) {
      this.setAttribute('src', src);
    }
    const preset = params.get('preset');
    if (preset && !this.getAttribute('preset')) {
      this.applyPreset(preset);
    }
  }

  private applyPreset(presetJson: string | null) {
    if (!presetJson || !this.engine) return;
    try {
      const preset: unknown = JSON.parse(presetJson);
      assertPreset(preset);
      // Preset uygulama: graf + kamera + parametreler
      this.engine.setGraph(preset.graph);
      this.engine.setCameraPose(preset.camera);
    } catch (err) {
      console.error('[spatial-canvas] preset parse hatası:', err);
    }
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

// Custom element kaydı — aynı bundle'dan tekrar çağrılırsa atla
if (!customElements.get('spatial-canvas')) {
  customElements.define('spatial-canvas', SpatialCanvasElement);
}

export { SpatialCanvasElement };
