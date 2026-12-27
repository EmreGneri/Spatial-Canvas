/**
 * MOD ÖNİZLEMELERİ — şerittteki altı modun kapakları.
 *
 * NEDEN: mod şeridi altı düz kelimeydi (Point Cloud · ASCII · Neon · Solid ·
 * Splat · Crystal). Hoca geri bildirimi (2026-10-23) "ne yapacağını bilemedi"
 * idi; bir modun ne yaptığını adından bilmek, o modu daha önce görmüş olmayı
 * gerektiriyor. Kare gösterince seçim okumaya değil bakmaya dayanıyor.
 *
 * ÜÇ KAYNAK, SIRASIYLA — preset kapaklarıyla AYNI dürüstlük kuralı
 * (bkz. presetOnizleme.ts): sahte görüntü yok.
 *
 *  1. BU SAHNEDEN ÜRETİLMİŞ KARE. Kullanıcı bir moda geçtiğinde o modun
 *     kapağı kendiliğinden oluşur. Kapaklar preset kapaklarıyla aynı
 *     depoda, aynı KAYNAK BAŞINA ayrımla durur: başka bir görsele geçince
 *     eski kapaklar gösterilmez, geri dönülünce geri gelir.
 *  2. AÇILIŞ SAHNESİNİN GÖMÜLÜ KARELERİ. Uygulama sentetik açılış sahnesiyle
 *     başlıyor ve o sahne her kullanıcıda birebir aynı; kareleri derleme
 *     zamanında gerçek motorla basıldı (scripts/bake-mod-onizleme.mjs).
 *     Uydurma değil, aynı sahnenin aynı modlardaki gerçek görüntüsü — o
 *     yüzden ilk ekran boş kapakla açılmıyor ve açılışta mod gezmek
 *     gerekmiyor.
 *  3. YER TUTUCU. Henüz üretilmemiş ve gömülü karşılığı olmayan mod için
 *     kapak UYDURULMAZ: boş yüzey kalır, mod adı okunur.
 */
import { kapakUret, kapakYaz, kapaklariOku } from './presetOnizleme';

const ONEK = 'mod:';

/** Şerit kapağının ekrandaki ölçüsü. Kaynak kare 192x120 (presetOnizleme). */
export const MOD_KAPAK_EN = 64;
export const MOD_KAPAK_BOY = 40;

/** Açılış sahnesinin gömülü kareleri — yalnız sentetik kaynakta geçerli. */
export const GOMULU_KAPAK: Record<string, string> = {
  points: '/mod-onizleme/points.jpg',
  ascii: '/mod-onizleme/ascii.jpg',
  neon: '/mod-onizleme/neon.jpg',
  solid: '/mod-onizleme/solid.jpg',
  splat: '/mod-onizleme/splat.jpg',
  crystal: '/mod-onizleme/crystal.jpg',
};

/** Aktif kaynakta üretilmiş mod kapakları (mod kimliği → dataURL). */
export function modKapaklariOku(): Record<string, string> {
  const cikti: Record<string, string> = {};
  for (const [anahtar, deger] of Object.entries(kapaklariOku())) {
    if (anahtar.startsWith(ONEK)) cikti[anahtar.slice(ONEK.length)] = deger;
  }
  return cikti;
}

export function modKapakYaz(id: string, dataUrl: string): Record<string, string> {
  kapakYaz(ONEK + id, dataUrl);
  return modKapaklariOku();
}

/**
 * O anki kareden bu modun kapağını alır. Mod değişiminden HEMEN SONRA
 * çağrılmamalı: malzeme yeniden kurulurken alınan kare bir öncekini
 * gösterir. Çağıran taraf bir kare bekler (bkz. App.tsx).
 */
export function modKapakCek(
  id: string,
  canvas: HTMLCanvasElement,
  renderFrame: () => void,
): Record<string, string> | null {
  const url = kapakUret(canvas, renderFrame);
  return url ? modKapakYaz(id, url) : null;
}

/**
 * Altı modu sırayla gezip hepsinin kapağını üretir, sonra başlangıç moduna
 * döner. Preset kütüphanesindeki "kapakları üret" ile aynı akış; sahne
 * geziyormuş gibi görünür, o yüzden KULLANICI İSTEĞİYLE çalışır, açılışta
 * kendiliğinden DEĞİL (açılışta gömülü kareler var).
 */
export async function modKapaklariUret(opts: {
  modlar: readonly string[];
  aktif: string;
  uygula: (mod: string) => void;
  canvas: HTMLCanvasElement;
  renderFrame: () => void;
  her?: (mod: string) => void;
  beklemeMs?: number;
}): Promise<number> {
  const { modlar, aktif, uygula, canvas, renderFrame, her, beklemeMs = 140 } = opts;
  let sayi = 0;
  try {
    for (const mod of modlar) {
      her?.(mod);
      uygula(mod);
      await new Promise((r) => window.setTimeout(r, beklemeMs));
      if (modKapakCek(mod, canvas, renderFrame)) sayi++;
    }
  } finally {
    uygula(aktif);
  }
  return sayi;
}
