import { useState, type CSSProperties, type ReactNode } from 'react';
import { bosluk, dugme, komut, led, renk, SANS, yazi } from './tema';

/**
 * TRANSPORT ŞERİDİ — sahnenin altındaki tek kumanda çubuğu.
 *
 * NEDEN: mod seçici, çıktı düğmeleri, "canlı fotoğraf" ve "düz video" sayfaya
 * dağılmış üç ayrı satırdaydı; hangi düğmenin sahneyi, hangisinin dosyayı
 * etkilediği okunmuyordu. Referans arayüzdeki gibi hepsi tek şeritte toplandı
 * ve ROL'e göre ayrıldı:
 *
 *   sol   — kaynak kapısı + sahnenin durumu (oynat/duraklat)
 *   orta  — ne çizildiği (render modu)
 *   sağ   — ne dışarı çıktığı (PNG · WebM · PLY)
 *
 * Şerit sayfanın altına YAPIŞIR (sticky): uzun sayfada kaydırırken kumanda
 * kaybolmasın. Sahnenin üstüne binmez, akışın parçasıdır.
 */
export function TransportSerit({
  engine,
  maxWidth,
  modlar,
  cikti,
  kaynak,
  ipucu,
  ciktiKatlanir = false,
  ciktiGucu = 'sakin',
  desktop = false,
  advancedTools,
  araclar,
  tamEkran,
  altSatir,
}: {
  engine: { setSuspended: (s: boolean) => void } | null;
  maxWidth?: CSSProperties['maxWidth'];
  /** Orta blok: mod seçici (ModeSelector). */
  modlar: ReactNode;
  /** Sağ blok: çıktı şeridi (ExportBar). */
  cikti: ReactNode;
  /**
   * Sol uç: KAYNAK kapısı (＋ Kaynak). Fotoğraf, video, kamera ve 3B eğit
   * tek düğmenin arkasında.
   *
   * NEDEN KAPI: bu beş düğme üst barda yan yana duruyordu ve ilk ekranın
   * en soğuk köşesini kaplıyordu — hiçbiri sahne yokken anlam taşımıyor,
   * hepsi aynı ağırlıkta. Kapı arkasında TEK bir giriş noktası kalıyor;
   * yetenek kaybolmuyor, yalnız ilk bakışta görünmüyor.
   */
  kaynak?: ReactNode;
  /**
   * Şeridin ÜSTÜNDE, tam genişlikte tek satır yönerge
   * ("sürükle-bırak · tıkla-döndür …").
   *
   * NEDEN BURADA: araç çubuğu kapıların arkasına taşınınca bu satır üst
   * solda, uyarı bandının altında, hiçbir şeyin yanında asılı kaldı.
   * Anlattığı şey sahnenin kumandası, o yüzden kumandanın yanına geldi.
   */
  ipucu?: ReactNode;
  /**
   * Çıktı bloğunu TEK düğmenin arkasına katlar.
   *
   * NEDEN: PNG · WebM · 5/10/20sn · PLY · imza · AR = 8 kontrol, ilk
   * ekrandaki birincil kontrollerin 8/22'si. Hepsi KAPANIŞ vuruşuna ait;
   * ilk kez giren biri hiçbirine dokunmaz ama hepsini sayar. Katlanınca
   * sayı 8'den 1'e iner, eylem bir tık uzakta kalır.
   */
  ciktiKatlanir?: boolean;
  /**
   * ÇIKTI KAPISININ GÜCÜ. Ekranda AYNI ANDA TEK tam güçte komut durur
   * (tema.ts · komut). Açılışta o komut `＋ Kaynak`: elinde kendi görüntün
   * yokken dışa aktarmanın sırası gelmemiştir. Kendi görüntün yüklenince
   * ikisi yer değiştirir — kaynak sakin çerçeveye düşer, çıktı tam güce
   * çıkar. Bu geçiş olmadan sahne geldiğinde ekranda hiç tam güçte komut
   * kalmıyordu, yani "şimdi ne yapmalıyım" sorusunun görsel cevabı yoktu.
   */
  ciktiGucu?: 'tam' | 'sakin';
  desktop?: boolean;
  advancedTools?: ReactNode;
  /** Sol bloğa eklenen sahne araçları (splat temizleme düğmesi gibi). */
  araclar?: ReactNode;
  /** Şeridin en sağındaki tam ekran düğmesi (video oynatıcılardaki yeri). */
  tamEkran?: ReactNode;
  /**
   * Şeridin ALTINA gelen tam genişlikte satır (3D eğitim ilerleme grafiği).
   * Şeridin İÇİNE değil ALTINA: grafik bir kumanda değil, DURUM — kumandaların
   * arasına girerse hangi düğmenin neyi yaptığı yine okunmaz olur.
   */
  altSatir?: ReactNode;
}) {
  const [durdu, setDurdu] = useState(false);
  const [ciktiAcik, setCiktiAcik] = useState(false);

  function oynatDurdur() {
    if (!engine) return;
    const next = !durdu;
    setDurdu(next);
    engine.setSuspended(next);
  }

  return (
    <div className={desktop ? 'scene-footer' : undefined} style={desktop ? { fontFamily: SANS, gap: bosluk.s } : serit}>
      {ipucu && <div className={desktop ? 'scene-footer-hint' : undefined} style={desktop ? undefined : { flexBasis: '100%', minWidth: 0, paddingLeft: 2 }}>{ipucu}</div>}
      {/* TEK ŞERİT. `maxWidth` masaüstünde 800 px'e sabitti ve kumandalar
          821 px'e çıkınca şerit ikiye bölünüyordu: üstte kaynak + duraklat,
          altta modlar. Yön B tek şerit öngörüyor. Sınır kalkınca blok
          grid'in kendi 1fr sütununu (1440'ta ~1220 px) kullanıyor; sığmazsa
          `flexWrap` yine devreye girer, yani dar ekranda davranış aynı. */}
      <div className={desktop ? 'scene-footer-controls' : undefined} style={desktop ? { ...serit, maxWidth: maxWidth ?? '100%', gap: bosluk.s } : { display: 'contents' }}>
      <div style={blok}>
        {kaynak}
        <button
          type="button"
          onClick={oynatDurdur}
          disabled={!engine}
          title={durdu ? 'sahneyi sürdür' : 'sahneyi duraklat (GPU boşa çalışmaz)'}
          style={{ ...dugme(durdu), minWidth: 40, display: 'grid', placeItems: 'center' }}
        >
          {durdu ? '▶' : '❚❚'}
        </button>
        {/* DURUM YALNIZ DURAKLATILMIŞKEN. Mod adı ve fps üst barda zaten
            yazıyor; şeritte ikinci kez göstermek ~130 px yiyordu ve şeridi
            1100 px'in altında ikinci satıra düşürüyordu. Duraklatma ise
            üst barda görünmez, o yüzden burada kalıyor: LED her zaman,
            etiket yalnız duraklatılmışken. */}
        <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <span style={led(!durdu, durdu ? renk.uyari : renk.iyi)} />
          {durdu && <span style={{ fontSize: yazi.kucuk, color: renk.metinSolgun }}>duraklatıldı</span>}
        </span>
        {araclar}
      </div>

      {/* `minWidth: 0` DENENDİ VE KALDIRILDI. Flex ona sıfıra kadar küçülme
          izni veriyordu: mod seçici 47 px'lik bir sütuna çöküp altı düğmeyi
          alt alta diziyor, şerit 432 px yüksekliğe çıkıyordu (ölçüldü).
          `1 1 auto` ile blok kendi içeriğinden dar olmaz; sığmazsa şeridin
          kendi `flexWrap`'i devreye girer ve blok BÜTÜN olarak alt satıra iner. */}
      {/* `minWidth: 0` DENENDİ VE KALDIRILDI. Flex ona sıfıra kadar küçülme
          izni veriyordu: mod seçici 47 px'lik bir sütuna çöküp altı düğmeyi
          alt alta diziyor, şerit 432 px yüksekliğe çıkıyordu (ölçüldü).
          `1 1 auto` ile blok kendi içeriğinden dar olmaz; sığmazsa şeridin
          kendi `flexWrap`'i devreye girer ve blok BÜTÜN olarak alt satıra iner. */}
      <div style={{ ...blok, flex: '1 1 auto' }}>{modlar}</div>
      </div>

      {desktop ? (
        <div className="scene-footer-tools">
          <details name="desktop-scene-tools" className="scene-hud-export">
            <summary style={komut(ciktiGucu)}>dışa aktar</summary>
            <div style={blok}>{cikti}</div>
          </details>
          {advancedTools}
          {tamEkran}
        </div>
      ) : ciktiKatlanir && !ciktiAcik ? (
        <div style={blok}>
          {/* Katlı çıktı da KOMUT: masaüstündeki kapıyla aynı sınıf, aynı
              güç kuralı. Önce sıradan bir düğmeydi, yani dar ekranda
              ekranda hiç tam güçte komut kalmıyordu. */}
          <button
            type="button"
            style={komut(ciktiGucu)}
            title="PNG · WebM · PLY · AR"
            aria-expanded={false}
            onClick={() => setCiktiAcik(true)}
          >
            dışa aktar
          </button>
          {advancedTools}
        </div>
      ) : (
        <div style={blok}>{cikti}{advancedTools}</div>
      )}

      {!desktop && tamEkran}

      {altSatir && <div className={desktop ? 'scene-footer-progress' : undefined} style={{ flexBasis: '100%', minWidth: 0 }}>{altSatir}</div>}
    </div>
  );
}

const serit: CSSProperties = {
  // Canvas'ın HEMEN ALTINDA, onunla aynı sütunda: kumanda kontrol ettiği
  // şeyin yanında durur. (Sticky denendi ve kaldırıldı — sayfa kayarken
  // kütüphanenin üstüne biniyordu.)
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: bosluk.m,
  // Kutu yok (üstteki kaynak satırı gibi): düğmeler doğrudan sahnenin üstünde
  // durur. İçeriği kadar geniş — boş kalan şerit sahne sürüklemesini kesmesin.
  width: 'fit-content',
  maxWidth: '100%',
  boxSizing: 'border-box',
  fontFamily: SANS,
};

const blok: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: bosluk.s,
  flexWrap: 'wrap',
};
