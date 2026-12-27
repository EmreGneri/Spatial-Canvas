import { MASK_FAR_MIN_FRAC } from '../engine/reconstruction/silhouette.ts';
/**
 * NESNE AYIRMA KARARI — maske üretildikten sonra ne yapılacağının saf
 * mantığı. DOM'suz tutulur ki Node'dan doğrulanabilsin
 * (`scripts/verify-maske-karari.mjs`).
 *
 * ── SORUN (ölçüldü, 2026-09-25) ───────────────────────────────────────────
 * Segmentasyon modeli RMBG-1.4'ten IS-Net'e geçince "sentetik görsel"de
 * maske kadrajın yalnız **%4,7**'sini seçmeye başladı: yalnız kırmızı küre
 * özne sayıldı, panel ve zemin arka plana düştü. Nesne ayırma fotoğraf
 * yolunda OTOMATİK açıldığı için ekranda dolu piksel oranı %5,3 → **%0,7**'ye
 * indi; kullanıcı pratikte SİYAH EKRAN görüyordu ve sebebi hiçbir yerde
 * yazmıyordu.
 *
 * Aynı modelin meşru kadrajlardaki oranları (aynı ölçüm):
 *
 *   proje küçük resmi (gerçek fotoğraf)   %17,9
 *   bina cephesi test görüntüsü           %45,6
 *   sentetik görsel (hatalı davranış)      %4,7
 *
 * ── KARAR ─────────────────────────────────────────────────────────────────
 * Üst uç zaten korunuyordu ("model pes etti", %92 üstü). Alt uç eksikti.
 * %8 altındaki maske ATILMAZ — depth aşamaları ondan faydalanır (Gün E) ve
 * kullanıcı düğmeyle açabilir — ama nesne ayırma KENDİLİĞİNDEN açılmaz ve
 * sebep söylenir. Böylece ölçülen meşru en küçük kadraj (%17,9) rahatça
 * geçer, "kadrajı yuttu" durumu sessizce ekranı boşaltmaz.
 */

/** Bu oranın altında maske meşru olabilir ama OTOMATİK ayırmaya yetmez. */
export const MASKE_ALT_ESIK = 0.08;
/** Bu oranın üstünde model "her piksel ön plan" demiştir: maske işe yaramaz. */
export const MASKE_UST_ESIK = 0.92;

/**
 * VIDEO nesne ayırma histerezisi (tek doğruluk kaynağı: canlı yol ve anahtar
 * kare yakalama aynı sabitleri kullanır). Kapalıyken >= AÇMA'da açılır, açıkken
 * yalnız < KAPATMA'da kapanır.
 *
 * Ölçüm (personal clip A konser klibi, IS-Net, 0,5 sn'de bir 70 kare,
 * docs/benchmarks/video-mask-refresh.md): oran p50 %13; %4,5–6,5 maskeler
 * sahnedeki 3–5 kişiden BİRİNİ seçiyor (kenar o kişiyi izliyor), %0–3,7
 * maskeler bacak/gövde parçası. %15 açma eşiği karelerin %67'sinde kişi
 * seçen maskeyi dışarıda bırakıyordu (%12–13'lük iki dansçı dahil) → açma %8
 * (karelerin %73'ü), kapatma parça sınırının hemen üstünde %4.
 * BİLİNEN SINIR: %4–8'lik geçerli ama küçük İLK maske ayırmayı açmaz; sonraki
 * periyodik tazeleme (VIDEO_MASKE_TAZELEME_MS) daha büyük maskeyle açar. Açma
 * eşiği %8 altına indirilmedi: yukarıdaki sentetik "kadrajı yuttu" maskesi
 * %4,7 idi, tek klipte parça/kişi aralığı (%3,7 / %4,5) çok dar.
 */
export const AYIRMA_ACMA_ORANI = 0.08;
export const AYIRMA_KAPATMA_ORANI = 0.04;
/**
 * Canlı video maskesinin tazeleme periyodu — ayırma açık da kapalı da. Sabit 8 sn
 * (docs/benchmarks/video-mask-refresh.md) uygulanan maskeyi 3–8 sn bayat bırakıyordu
 * (docs/benchmarks/video-mask-tracking.md). Artık periyot işin KENDİ maliyetinden çıkar:
 * maske işi zamanın en çok `VIDEO_MASKE_IS_PAYI` kadarını alır (GPU kuyruğu + ana iş
 * parçacığı derinlikle paylaşılır), ama `VIDEO_MASKE_TAZELEME_MS`'den seyrek olmaz.
 * Aradaki hareketi görüntü izleyici (`estimateMaskShift`) taşır; izleyici "kayıp" derse
 * (kesme, örtülme, özne çıktı) tazeleme periyodu beklemeden, yine pay sınırıyla istenir.
 */
export const VIDEO_MASKE_TAZELEME_MS = 8000;
export const VIDEO_MASKE_IS_PAYI = 0.15;
/** İş süresi bilinmezken (ilk iş henüz bitmedi) varsayılan maliyet. */
const VARSAYILAN_IS_MS = 600;

/** Son iş süresine göre iki istek arasında en az geçmesi gereken süre (ms). */
export function videoMaskeAraligi(sonIsMs: number | null): number {
  const is = sonIsMs !== null && Number.isFinite(sonIsMs) && sonIsMs > 0 ? sonIsMs : VARSAYILAN_IS_MS;
  return Math.min(VIDEO_MASKE_TAZELEME_MS, is / VIDEO_MASKE_IS_PAYI);
}

/**
 * Bir derinlik karesinde maske işi istenmeli mi (saf; yakalamayı App yapar,
 * uçuşta iş varsa ya da hata geri çekilmesi sürüyorsa yine o reddeder).
 * - kullanıcı ayırmayı kapattıysa: hiç istenmez (mandal);
 * - maske yoksa (ilk kare ya da reddedilen maskeden sonra): 'ilk';
 * - maske varsa ve duraklatılmamışsa: iş payı aralığı dolunca 'tazele' (ayırma kapalıyken
 *   'ayirma-kapali', ki küçük ilk maskeden sonraki büyük maske ayırmayı açsın); izleyici
 *   kaybettiyse aynı aralıkla 'kayip' (öncelik ona: sebep loglanır).
 */
export function videoMaskeIstegi(d: {
  maskeVar: boolean; kullaniciKapatti: boolean; duraklatildi: boolean;
  hazirMaskeVar: boolean; ayirmaAcik: boolean; gecenMs: number;
  izKayip?: boolean; sonIsMs?: number | null;
}): 'ilk' | 'tazele' | 'ayirma-kapali' | 'kayip' | null {
  if (d.kullaniciKapatti) return null;
  if (!d.maskeVar) return d.hazirMaskeVar ? null : 'ilk';
  if (d.duraklatildi || d.gecenMs < videoMaskeAraligi(d.sonIsMs ?? null)) return null;
  if (d.izKayip) return 'kayip';
  return d.ayirmaAcik ? 'tazele' : 'ayirma-kapali';
}

/**
 * `?hizliMaske`: the fast person mask of THIS depth frame replaces the IS-Net mask while it holds a
 * person (same 8 % on / 4 % off hysteresis as separation, same 92 % upper gate); otherwise the
 * IS-Net path (tracked, refreshed) takes over unchanged.
 */
export function hizliMaskeKullan(fgOran: number, oncekiKullanildi: boolean): boolean {
  return fgOran <= MASKE_UST_ESIK && videoAyirmaDurumu(fgOran, oncekiKullanildi);
}

/** A subject close to the closing threshold (measured: a dancer at 3.5-5 % of the picture) dips below
 * it for single pictures. The fast path outlives such a dip, otherwise it needs 8 % to come back. */
export const HIZLI_MASKE_TUTMA_MS = 1000;

/** How long IS-Net (88 MB) waits for the fast path's first verdict. */
export const HIZLI_MASKE_BUTCE_MS = 5000;

/**
 * IS-Net waits while the fast path has not decided yet, so a person video never downloads it. A
 * paused video makes no new frame to decide on; failures set kararVerildi at the call site. A
 * hidden tab waits past the budget: the call site restarts gecenMs once the tab is visible again.
 */
export function isNetErtelensinMi(d: {
  hizliYol: boolean; kararVerildi: boolean; duraklatildi: boolean; gizli?: boolean; gecenMs: number;
}): boolean {
  return d.hizliYol && !d.kararVerildi && !d.duraklatildi && (!!d.gizli || d.gecenMs < HIZLI_MASKE_BUTCE_MS);
}

/** Histerezisli sonraki ayırma durumu (kullanıcı-kapalı mandalı çağıranda). */
export function videoAyirmaDurumu(fgOran: number, acik: boolean): boolean {
  return acik ? fgOran >= AYIRMA_KAPATMA_ORANI : fgOran >= AYIRMA_ACMA_ORANI;
}

export type MaskeKarari =
  /** Maske kullanılır, nesne ayırma otomatik açılır (eski davranış). */
  | { tip: 'kullan'; ayirmaAcik: true; sebep: null }
  /** Maske kullanılır ama ayırma KAPALI başlar; sebep kullanıcıya söylenir. */
  | { tip: 'kullan'; ayirmaAcik: false; sebep: string }
  /** Maske hiç kullanılmaz (boş ya da tüm kare). */
  | { tip: 'atla'; ayirmaAcik: false; sebep: string };

/** Ana parça ön planın bundan azıysa maske "dağınık" sayılır (manzarada rastgele yamalar). */
export const MASKE_ANA_PARCA_MIN = 0.6;
/** Bu oranın altındaki parçalar dağınıklığa sayılmaz (el, tüy, benek). */
const PARCA_MIN_ORAN = 0.01;

/**
 * Ön planın ne kadarı EN BÜYÜK tek parçada (0..1). İnsan/nesne maskesi tek
 * gövdedir (~1); manzarada model gökyüzü, köprü, bina gibi kopuk yamaları
 * seçer (düşük). Parçalar yalnız 4-komşulukla ve küçültülmüş ızgarada sayılır.
 */
export function maskeTekParcaOrani(mask: Float32Array, w: number, h: number, ikiParca = false): number {
  const s = Math.max(1, Math.floor(Math.max(w, h) / 128));
  const gw = Math.ceil(w / s);
  const gh = Math.ceil(h / s);
  const fg = new Uint8Array(gw * gh);
  let toplam = 0;
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      if (mask[y * s * w + x * s] >= 0.5) { fg[y * gw + x] = 1; toplam++; }
    }
  }
  if (!toplam) return 1;
  const stack: number[] = [];
  const boyutlar: number[] = [];
  for (let i = 0; i < fg.length; i++) {
    if (fg[i] !== 1) continue;
    let boyut = 0;
    fg[i] = 2;
    stack.push(i);
    while (stack.length) {
      const p = stack.pop()!;
      boyut++;
      const x = p % gw;
      for (const q of [x > 0 ? p - 1 : -1, x < gw - 1 ? p + 1 : -1, p - gw, p + gw]) {
        if (q >= 0 && q < fg.length && fg[q] === 1) { fg[q] = 2; stack.push(q); }
      }
    }
    boyutlar.push(boyut);
  }
  const sayilan = boyutlar.filter((b) => b >= toplam * PARCA_MIN_ORAN);
  const say = sayilan.reduce((a, b) => a + b, 0);
  if (!say) return 1;
  const buyuk = Math.max(...sayilan);
  if (ikiParca) {
    // Fotoğraf: iki büyük parça (iki kişi/nesne) 'ana' sayılır; üçüncü bir büyük parça varsa maske dağınıktır.
    // 'Büyük' = en büyüğün MASK_FAR_MIN_FRAC'i (silhouette.ts'in fotoğrafta da koruduğu ayrı parça kuralı).
    const buyukler = sayilan.filter((b) => b >= buyuk * MASK_FAR_MIN_FRAC).sort((a, b) => b - a);
    if (buyukler.length <= 2) return (buyukler[0] + (buyukler[1] ?? 0)) / say;
  }
  return buyuk / say;
}

export function maskeKarari(fgOran: number, tekParca: number = 1): MaskeKarari {
  if (!(fgOran > 0)) {
    return { tip: 'atla', ayirmaAcik: false, sebep: 'nesne ayırma: boş maske üretildi; maske atlandı (tüm sahne)' };
  }
  const yuzde = (100 * fgOran).toFixed(0);
  if (fgOran > MASKE_UST_ESIK) {
    return {
      tip: 'atla',
      ayirmaAcik: false,
      sebep: `nesne ayırma: model kareyi tümüyle ön plan saydı (%${yuzde}); maske atlandı`,
    };
  }
  if (tekParca < MASKE_ANA_PARCA_MIN) {
    return {
      tip: 'atla',
      ayirmaAcik: false,
      sebep:
        `nesne ayırma: maske dağınık (ön planın yalnız %${(100 * tekParca).toFixed(0)}'i tek parça); ` +
        'öznesiz sahne sayıldı, maske atlandı',
    };
  }
  if (fgOran < MASKE_ALT_ESIK) {
    return {
      tip: 'kullan',
      ayirmaAcik: false,
      sebep:
        `nesne ayırma: maske kadrajın yalnız %${yuzde}'ini özne saydı; ` +
        'ayırma KAPALI başlatıldı (açık olsaydı sahnenin geri kalanı silinirdi). ' +
        '"nesne ayırma" düğmesiyle açabilirsin.',
    };
  }
  return { tip: 'kullan', ayirmaAcik: true, sebep: null };
}

/**
 * Fotoğraf maskesinin TEK karar noktası: otomatik yol (App.tsx ön hazırlık) ve elle
 * "nesne ayırma" yeniden denemesi aynı fonksiyonu çağırır; aynı maske iki yolda aynı
 * kararı alır (boş / çok dolu / dağınık reddedilir).
 */
export function maskeKarariniVer(mask: Float32Array, w: number, h: number) {
  let say = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i] >= 0.5) say++;
  const oran = say / mask.length;
  const tekParca = maskeTekParcaOrani(mask, w, h, true);
  return { karar: maskeKarari(oran, tekParca), oran, tekParca };
}

/**
 * DAViD ∩ özne sonucu doğrulanır: kabul edilmiş maske (`ozne`) boş/çok dolu/dağınık bir
 * kesişimle ya da otomatik ayırma eşiğinin (MASKE_ALT_ESIK) altına düşürülerek yok edilemez.
 * Yeni yüzde yok: ölçüt `maskeKarari`nın kendisi — kesişim 'atla' olursa ya da özne
 * ayırmayı açarken kesişim açamıyorsa (kaybın sınırı = MASKE_ALT_ESIK) önceki maske kalır.
 * Dönen `sebep` doluysa kesişim reddedilmiş, `maske` === `ozne`.
 */
export function davidKesisiminiDogrula(ozne: Float32Array, kesisim: Float32Array, w: number, h: number):
  { maske: Float32Array; sebep: string | null } {
  const once = maskeKarariniVer(ozne, w, h);
  if (once.karar.tip === 'atla') return { maske: kesisim, sebep: null };
  const sonra = maskeKarariniVer(kesisim, w, h);
  const yok = sonra.karar.tip === 'atla';
  if (!yok && !(once.karar.ayirmaAcik && !sonra.karar.ayirmaAcik)) return { maske: kesisim, sebep: null };
  return {
    maske: ozne,
    sebep: `DAViD maskesi atlandı: kesişim özneyi ${yok ? 'tümüyle sildi' : `%${(100 * sonra.oran).toFixed(1)}'e düşürdü (kabul edilen %${(100 * once.oran).toFixed(0)})`}; önceki özne maskesi korundu`,
  };
}
