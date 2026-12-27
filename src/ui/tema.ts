import type { CSSProperties } from 'react';

/**
 * ARAYÜZ TEMASI — tek kaynak (Zeynep).
 *
 * ── İLK TURDAN ÇIKAN DERS (eleştiri, 2026-09-25) ──────────────────────────
 * İlk cam denemesi "AI üretimi" gibi duruyordu. Sebepleri ölçüldü ve üçü de
 * burada kapatıldı:
 *
 *  1. MOR-MAVİ GRADYAN. En bilinen "yapay arayüz" imzası. Palet tek eksene
 *     indirildi: siyah → gri → koyu mavi. Mor yok, ikinci vurgu rengi yok.
 *  2. HER YÜZEY CAMDI (panel, kart, şerit, log kutusu). Premium his malzeme
 *     çeşidinden değil TUTARLILIKTAN gelir: cam yalnız ÜSTTE YÜZEN iki
 *     yüzeyde (üst şerit, raf gövdesi); kartlar ve kutular düz koyu yüzey.
 *  3. ÜÇ AYRI IŞIK (slider glow + LED glow + toggle glow). Işık artık tek
 *     yerde: etkin LED. Kontroller ışımaz.
 *
 * Ölçülen erişilebilirlik düzeltmeleri: solgun metin kontrastı 4.0 → 5.6
 * (WCAG AA sınırı 4.5), kontrol yüksekliği 24-28 → 32 px, kutucuk 15 → 18 px.
 */

/**
 * IBM PLEX — teknik arayüzler için çizilmiş, hümanist detaylı bir grotesk.
 *
 * NEDEN SİSTEM FONTU DEĞİL: sistem yığını bir karar değil, kararın
 * yokluğuydu — üretilmiş her koyu panelin dizgisi. Plex’in kendi karakteri
 * var ama dikkat çekmez; ekrandaki tek gösterili şey render olsun diye.
 *
 * YERELDEN SUNULUYOR (`public/fonts`, 230 KB). Google CDN kullanılmıyor:
 * sunum salonunda internet olmayabilir ve font gelmezse arayüz sessizce
 * sistem fontuna düşer. **latin-ext ŞART** — Türkçe ğ ş ı İ o alt kümede.
 */
export const SANS =
  '"IBM Plex Sans", -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
export const MONO = '"IBM Plex Mono", ui-monospace, "SF Mono", Consolas, monospace';

/**
 * KARANLIK ODA. İkinci eleştiri turu (2026-10-23) paletin hâlâ "AI”
 * durduğunu söyledi; sebep mor gradyan değildi, şuydu:
 *
 *  1. DURUM RENKLERİ TAILWIND VARSAYILANIYDI — #4ade80/#eab308/#f87171
 *     sırasıyla green-400/yellow-500/red-400. Seçilmemiş, miras alınmış.
 *  2. VURGU SAAS MAVİSİYDİ. Daha kötüsü: ekranda render edilen özne
 *     sıcak kehribar/kemik — arayüz, içeriğin tam KARŞITINI vurgu
 *     yapıyordu. İki ayrı dünya tek ekranda.
 *  3. YÜZEY MERDİVENİ MAVİ-GRİYDİ — her üretilmiş panelin rengi.
 *
 * Palet artık bir yerden geliyor: KARANLIK ODA. Güvenlik lambasının
 * kehribarı, film tabanının sıcak siyahı, alçı/kemik beyazı (zaten
 * ekrandaki büstün rengi), anotlanmış objektif grisi, pirinç ölçek
 * kadranı. Yüzeyler nötr-sıcak grafit; ekrandaki tek DOYGUN şey işin
 * kendisi kalıyor.
 *
 * Kontrastlar ölçüldü (WCAG, zemin üstünde): metin 16.8, solgun 7.9,
 * silik 5.9 — üçü de eski değerlerin üzerinde.
 */
/**
 * ÜÇÜNCÜ TUR (2026-12-26). Karanlık oda paleti hâlâ "AI" durduğu için
 * değiştirildi; sebep kehribarın kendisi değil, kehribarın HER YERDE
 * olmasıydı: etkin mod, onay kutusu, odak halkası, başlık, birincil düğme.
 * Vurgu her yerdeyse vurgu yoktur.
 *
 * Yeni yön: KEMİK ÜSTÜNE KOZMİK SİYAH. Arayüzde HİÇ hue yok — vurgu renkle
 * değil DEĞERLE (parlaklık) ve ÇERÇEVE GÜCÜYLE taşınır. Ekranda doygun olan
 * tek şey yine işin kendisi.
 *
 * TEK İSTİSNA durum renkleri: orada renk ANLAM taşıyor (hata kırmızı
 * olmalı), o yüzden kaldırılmadı, yalnız doygunlukları kemiğe yaklaştırıldı.
 *
 * Kontrastlar ölçüldü (WCAG, zemin #08070a üstünde): metin 16.3, solgun 8.4,
 * silik 5.2.
 */
export const renk = {
  /** Kozmik siyah — nötrden bir tık mor, film tabanından daha derin. */
  zemin: '#08070a',
  /** Yüzey basamakları (kart, panel, kutu). */
  yuzey1: '#0b0a0e',
  yuzey2: '#111016',
  yuzey3: '#17161c',
  /** Kenarlar: renk değil ışık. Kemiğin kendi alfası — beyaz DEĞİL. */
  kenar: 'rgba(232,228,220,0.18)',
  kenarGuclu: 'rgba(232,228,220,0.30)',

  /** Kemik — ölçüldü 16.3:1. */
  metin: '#e8e4dc',
  /** Ölçüldü: 8.4:1. */
  metinSolgun: '#a9a49a',
  /** Ölçüldü: zeminde 5.2 — AA. */
  metinSilik: '#7a756c',

  /**
   * "Vurgu" artık bir hue değil: kemiğin kendisi. İsim korundu çünkü
   * ÇAĞRI YERİ doğru — değişen şey vurgunun RENKLE taşınmaması.
   */
  vurgu: '#e8e4dc',
  vurguSakin: 'rgba(232,228,220,0.10)',

  /** Durum renkleri: tek hue istisnası, çünkü burada renk anlam taşıyor. */
  iyi: '#8fa37f',
  uyari: '#c2b07a',
  kotu: '#c9897a',
} as const;

/**
 * ANLAM TAŞIYAN KENARLAR. Nötr kenar renk DEĞİL ışıktır (`kenar`); ama bir
 * kutu UYARI ya da HATA taşıyorsa kenarın da bunu söylemesi gerekir.
 *
 * Bu jetonlar olmadığı için yedi ayrı yerde elle hex yazılmıştı (`#6b4a12`,
 * `#4a3a12`, `#2a3a4a`, `#3a3a46`) — hepsi birbirine yakın ama hiçbiri aynı,
 * ve hiçbiri paletten türemiyordu. Durum rengi + düşük alfa: kenar her zaman
 * kendi durumunun rengidir, ayrı bir koyu ton icat edilmez.
 */
export const kenarDurum = {
  bilgi: 'rgba(232,228,220,0.32)',
  iyi: 'rgba(143,163,127,0.34)',
  uyari: 'rgba(194,176,122,0.38)',
  kotu: 'rgba(201,137,122,0.38)',
} as const;

/**
 * KESKİN KÖŞE. Üç kademe yarıçap kalktı; hepsi 0. Yuvarlatılmış köşe +
 * koyu cam, üretilmiş her panelin imzasıydı. Keskin köşe bu paletle birlikte
 * arayüzü "alet" tarafına çekiyor. İsimler korundu: çağrı yerleri değişmiyor,
 * ileride tek yerden geri açılabilir.
 */
export const yaricap = { kontrol: 0, kart: 0, panel: 0 } as const;

/** BOŞLUK 4'ün katları — ritim buradan gelir. */
export const bosluk = { xs: 4, s: 8, m: 12, l: 16, xl: 24 } as const;

/** TİPOGRAFİ ÖLÇEĞİ — tek düzlem yerine net kademeler. */
export const yazi = {
  kucuk: 11,
  govde: 12,
  orta: 13,
  baslik: 15,
  buyuk: 18,
} as const;

/**
 * CAM — yalnız ÜSTTE YÜZEN yüzeylerde (üst şerit, raf gövdesi). İçerik
 * kartları bunu KULLANMAZ; onlar `yuzey()` ile düz durur.
 */
export function cam(opts: { blur?: number; radius?: number } = {}): CSSProperties {
  const { blur = 24, radius = yaricap.panel } = opts;
  return {
    // 0.74'ten indi: tam ekran düzende sahne panellerin arkasından görünsün.
    background: 'rgba(20,19,17,0.42)',
    backdropFilter: `blur(${blur}px)`,
    WebkitBackdropFilter: `blur(${blur}px)`,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: renk.kenar,
    borderRadius: radius,
    boxShadow: '0 16px 40px rgba(0,0,0,0.5)',
    color: renk.metin,
  };
}

/** Düz koyu yüzey — kart, kutu, liste. Gradyan ve bulanıklık YOK. */
export function yuzey(kademe: 1 | 2 | 3 = 1, radius: number = yaricap.kart): CSSProperties {
  return {
    background: kademe === 1 ? renk.yuzey1 : kademe === 2 ? renk.yuzey2 : renk.yuzey3,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: renk.kenar,
    borderRadius: radius,
    color: renk.metin,
  };
}

/**
 * İKİ SES — arayüzün tipografik kuralı (2026-12-26).
 *
 * Bir satır MONO–BÜYÜK HARF–GENİŞ ARALIK olur, çünkü onu MAKİNE yazdı:
 * durum, bölüm başlığı, kısayol, sayı, kelime işareti. İnsanın okuyup karar
 * verdiği ya da bastığı her şey SANS, CÜMLE DÜZENİ kalır: düğme etiketi, mod
 * adı, ayar satırı, yönerge, menü.
 *
 * NEDEN: önceki denemede her şey mono-büyük harf-0.18em'di ve iki kelimeden
 * uzun hiçbir şey okunmuyordu; her eleman aynı tonda bağırdığı için hiyerarşi
 * kalmıyordu. Ses farkı artık hiyerarşiyi tek başına kuruyor — çizgiye ya da
 * renge gerek kalmadan. Türkçe büyük harf İ/I sorunu da böylece yalnız kısa
 * künyelerde kalıyor.
 */
export function makineSesi(boyut = 9.5): CSSProperties {
  return {
    fontFamily: MONO,
    fontSize: boyut,
    letterSpacing: '0.18em',
    textTransform: 'uppercase',
    color: renk.metinSilik,
  };
}

/** İnsan sesi: okunacak ve basılacak her şey. */
export function insanSesi(boyut: number = yazi.govde): CSSProperties {
  return {
    fontFamily: SANS,
    fontSize: boyut,
    letterSpacing: 0,
    textTransform: 'none',
    color: renk.metin,
  };
}

/**
 * Düğme. Etkin hâli DOLGU ile değil KENAR ve DEĞER ile ayrışır: paletten hue
 * kalktığı için dolgu yapacak bir renk yok, ve zaten tek dolgu birincil
 * eyleme ayrılmıştı — o da artık çerçeveli (bkz. `komut`).
 */
export function dugme(etkin = false): CSSProperties {
  return {
    ...insanSesi(yazi.govde),
    fontWeight: 500,
    lineHeight: 1,
    /**
     * 32 px — tasarim-kurallari.md · Fitts. Bir ara 24'e indirilmişti
     * ("tuval ana odak, kontroller az yer kaplasın"); ölçüldü, 1440x900'de
     * görünür 15 kontrolün 13'ü eşiğin altına düşmüştü, 390 px'te 23'ün 22'si.
     * Kuralı bozan gerekçe artık geçersiz: kontroller zaten iki kapının
     * arkasında, ekranda kalan azınlık büyük olabilir.
     */
    minHeight: 32,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '0 10px',
    borderRadius: yaricap.kontrol,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: etkin ? renk.kenarGuclu : renk.kenar,
    background: etkin ? renk.vurguSakin : renk.yuzey2,
    color: etkin ? renk.metin : renk.metinSolgun,
    cursor: 'pointer',
    transition: 'background 120ms ease, border-color 120ms ease, color 120ms ease',
  };
}

/**
 * KOMUT — birincil eylem. Ekranda aynı anda TEK TAM GÜÇTE çerçeve olur.
 *
 * NEDEN DOLGU DEĞİL: dolu açık blok, gren ve tarama çizgisiyle kurulmuş bir
 * yüzeyde yabancı duruyordu — her yerden ayıkladığımız jenerik düğmenin
 * aynısı. Çerçeveli mono hâli malzemenin içinde oturuyor, alet üstündeki
 * künye gibi okunuyor.
 *
 * NEDEN MAKİNE SESİ: bir komut taranan metin değil; en çok iki kelimelik,
 * ezberlenen sabit bir hedef. İki sesli kuralın istisnası değil, üçüncü
 * sınıfı.
 *
 * `guc`: 'tam' = o anki birincil eylem. 'sakin' = aynı sınıftan ama şu an
 * ikincil olan (sahne varken "＋ Kaynak"). İkisi aynı anda tam olmaz.
 */
export function komut(guc: 'tam' | 'sakin' | 'kapali' = 'tam'): CSSProperties {
  return {
    ...makineSesi(10),
    fontWeight: 400,
    lineHeight: 1,
    minHeight: 32,
    padding: '0 16px',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 8,
    borderRadius: yaricap.kontrol,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor:
      guc === 'tam' ? renk.metin : guc === 'sakin' ? 'rgba(232,228,220,0.26)' : 'rgba(232,228,220,0.14)',
    background: 'transparent',
    color: guc === 'tam' ? renk.metin : guc === 'sakin' ? renk.metinSolgun : renk.metinSilik,
    cursor: guc === 'kapali' ? 'not-allowed' : 'pointer',
    transition: 'border-color 120ms ease, color 120ms ease',
  };
}

/**
 * Eski ad korundu: `birincilDugme()` çağıran yerler komutun tam gücünü alır.
 * Yeni kod doğrudan `komut()` kullanmalı.
 */
export function birincilDugme(): CSSProperties {
  return komut('tam');
}

/** Tek ışık kaynağı: etkin LED. Kontroller ışımaz. */
export function led(acik: boolean, renkAcik: string = renk.iyi): CSSProperties {
  return {
    width: 6,
    height: 6,
    borderRadius: '50%',
    background: acik ? renkAcik : 'rgba(255,255,255,0.18)',
    boxShadow: acik ? `0 0 8px ${renkAcik}99` : 'none',
    flex: '0 0 auto',
  };
}

/** Ölçülen sayı: rakam genişliği sabit (değerler sürekli değişiyor). */
export const sayi: CSSProperties = {
  fontFamily: MONO,
  fontVariantNumeric: 'tabular-nums',
  fontSize: yazi.kucuk,
  color: renk.metinSolgun,
};
