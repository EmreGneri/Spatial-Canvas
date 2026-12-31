// YETENEK RAPORU — E2. Tarayıcı neyi çalıştırabiliyor, neyi çalıştıramıyor
// ve ÇALIŞTIRAMIYORSA SEBEBİ NE.
//
// NEDEN VAR: WebGPU yoksa canlı derinlik sessizce parlaklık vekiline
// düşüyordu (parlak = yakın). Kullanıcı ekranda "mush" görüyor ama sebebini
// bilmiyor; bunun adı sessiz bozulmadır ve projenin dürüstlük kuralına
// aykırıdır. Rapor tek yerden üretilir, arayüz onu gösterir.
import { webgpuKullanilabilir } from '../../depth.ts';
import { liveDepthKullanilabilir } from './liveDepth.ts';

export interface YetenekRaporu {
  /** WebGPU bağdaştırıcısı alınabiliyor mu. */
  webgpu: boolean;
  /** Canlı video derinliği (model) çalışabilir mi. */
  canliDerinlik: 'acik' | 'kapali';
  /** Nesne tespiti (COCO) çalışabilir mi. */
  tespit: 'acik' | 'kapali';
  /** Kapalı olan varsa insan diliyle sebebi; her şey açıksa null. */
  sebep: string | null;
}

/**
 * Oturum başına TEK ölçüm: `requestAdapter` tarayıcı ömrü boyunca aynı
 * cevabı verir, her sorguda yeniden adapter istemenin karşılığı yok.
 */
let onbellek: Promise<YetenekRaporu> | null = null;

export function yetenekRaporu(): Promise<YetenekRaporu> {
  if (!onbellek) onbellek = olc();
  return onbellek;
}

/** Yalnız test içindir: önbelleği düşürür. */
export function yetenekOnbelleginiSifirla(): void {
  onbellek = null;
}

/**
 * WebGPU açık ama ekran kartında değil, işlemcide mi koşuyor (lavapipe / SwiftShader)? Kartın Vulkan
 * sürücüsü yokken Linux Firefox bunu sessizce yapar (bugzilla 2105249); derinlik o zaman çok geriden gelir.
 */
async function islemcideMi(): Promise<boolean> {
  type Bagdastirici = { isFallbackAdapter?: boolean; info?: { isFallbackAdapter?: boolean } } | null;
  const gpu = (globalThis.navigator as unknown as { gpu?: { requestAdapter(o: object): Promise<Bagdastirici> } })?.gpu;
  const a = await gpu?.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null);
  return !!(a?.info?.isFallbackAdapter ?? a?.isFallbackAdapter);
}

/** WebGPU'yu bu tarayıcıda açmanın yolu (2026-12-31 kaynakları: Firefox StaticPrefList, gpuweb durum sayfası). */
export function webgpuIpucu(ua: string): string {
  if (!/Linux/.test(ua) || /Android/.test(ua)) return 'Chrome/Edge güncel sürümde açılır.';
  return /Firefox/.test(ua)
    ? 'Firefox bunu Linux\'ta kapalı getirir: about:config adresinde dom.webgpu.enabled değerini true yap, tarayıcıyı yeniden başlat.'
    : 'Linux\'ta Chrome bunu NVIDIA kartta yalnız Wayland oturumunda açar (sürücü 535 ve üstü).';
}

async function olc(): Promise<YetenekRaporu> {
  const webgpu = await webgpuKullanilabilir();
  // Canlı derinlik sidecar üzerinden de açılabilir (WebGPU'suz yol), o yüzden
  // ayrı sorulur — WebGPU'dan türetilmez.
  const canli = (await liveDepthKullanilabilir()) ? 'acik' : 'kapali';
  // Tespit yalnız WebGPU yolunda koşar: wasm'da ölçülen süre canlı kullanımı
  // taşımıyor (bkz. detect.ts başlığı).
  const tespit = webgpu ? 'acik' : 'kapali';

  let sebep: string | null = null;
  if (!webgpu && canli === 'kapali') {
    sebep =
      'Tarayıcın WebGPU desteklemiyor: canlı video derinliği kapalı '
      + '(parlaklık vekili çalışır, gerçek geometri değildir) ve nesne tespiti kapalı. '
      + webgpuIpucu(globalThis.navigator?.userAgent ?? '');
  } else if (!webgpu) {
    sebep =
      'WebGPU yok: nesne tespiti kapalı. Canlı derinlik yerel çıkarım '
      + 'üzerinden çalışıyor.';
  } else if (canli === 'kapali') {
    sebep = 'WebGPU var ama canlı derinlik açılamadı.';
  } else if (await islemcideMi()) {
    sebep = 'Tarayıcın ekran kartını değil işlemciyi kullanıyor: canlı derinlik çok geriden gelir. '
      + 'Ekran kartı sürücüsünü (Linux\'ta Vulkan desteğiyle) kur ve tarayıcıyı yeniden başlat.';
  }
  return { webgpu, canliDerinlik: canli, tespit, sebep };
}
