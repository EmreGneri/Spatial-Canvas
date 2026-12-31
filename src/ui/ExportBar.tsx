import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { Engine } from '../engine';
import type { CameraMove } from '../engine/cameraMove';
import { downloadBlob, exportPly, exportPNG, exportWebM, pngBoyutu, type PngBoyut } from '../engine/export';
import { SPLAT_FLATTEN } from '../shaders/splatMaterial';
import { imzaCiz } from './imzaCiz';
import { KLIP_FPS, type KlipOrani } from './klipKodla';
import { mp4Cek, type KlipVideosu } from './mp4Cek';
import { dugme as temaDugme, renk, SANS, yaricap, yazi } from './tema';

/**
 * ÇIKTI ŞERİDİ — Z1 (render katmanı, Zeynep).
 *
 * Eskiden PNG / PLY / WebM üç ayrı düğmeydi ve akış hamdı:
 *  · WebM süresi "⏱" düğmesinin arkasında gizliydi (5→10→20 döngüsü);
 *    kullanıcı kaç saniye kaydedeceğini görmeden basıyordu,
 *  · kayıt sırasında HİÇBİR geri bildirim yoktu — ekranda bir şey değişmiyor,
 *    dosya de 5-20 saniye boyunca gelmiyordu; iki kez basmak kolaydı,
 *  · çıktının nereye gittiği yalnız en alttaki log şeridinden okunuyordu.
 *
 * Burada üçü tek şeritte toplanır: süre açıkça seçilir, kayıt geri sayımla
 * ilerler, sonuç şeridin kendi durum satırında görünür.
 *
 * MP4 (2026-12-31, Emre): kare kare klip (`mp4Cek.ts`). Buradaki düğme ve seçimler yalnız denemek
 * içindir; asıl çıktı ekranı Zeynep'in. Ekranın çağıracağı üç şey: `mp4Cek`, `engine.setCameraMove`,
 * `klipVideosu`.
 *
 * SAHİPLİK: `engine/export.ts` (Emre) DEĞİŞMEDİ — bu dosya yalnız onu çağırır.
 * İmza da motor tarafına dokunmadan, ara bir 2D canvas üzerinde çizilir.
 */

const SURELER = [5, 10, 20] as const;

type Durum =
  | { tip: 'bos' }
  | { tip: 'calisiyor'; etiket: string; kalanSn?: number; yuzde?: number }
  | { tip: 'bitti'; mesaj: string }
  | { tip: 'hata'; mesaj: string };

interface ExportBarProps {
  engine: Engine | null;
  say: (mesaj: string) => void;
  preparing?: boolean;
  /** Yüklenmiş video var; canlı kamera açık (kare kare çekilemez, dosyası yok). */
  video?: boolean;
  kamera?: boolean;
  klipVideosu?: () => KlipVideosu | null;
}

export function ExportBar({ engine, say, preparing = false, video = false, kamera = false, klipVideosu }: ExportBarProps) {
  const [sure, setSure] = useState<number>(5);
  const [imza, setImza] = useState(true);
  const [pngBoyut, setPngBoyut] = useState<PngBoyut>('mevcut');
  const [durum, setDurum] = useState<Durum>({ tip: 'bos' });
  const [oran, setOran] = useState<KlipOrani>('16:9');
  const [hareket, setHareket] = useState<CameraMove | ''>('yay');
  const [geriSar, setGeriSar] = useState(false);
  const sayacRef = useRef<number | null>(null);
  const cekimRef = useRef<AbortController | null>(null);

  useEffect(() => () => {
    if (sayacRef.current !== null) clearInterval(sayacRef.current);
    cekimRef.current?.abort();
  }, []);

  // Seçilen hareket ekranda bir tur oynar: klipte ne çıkacağı basmadan görünür.
  function hareketSec(h: CameraMove | '') {
    setHareket(h);
    engine?.setCameraMove(h || null);
  }

  const mesgul = preparing || durum.tip === 'calisiyor';
  const cekiliyor = durum.tip === 'calisiyor' && durum.yuzde !== undefined;

  function bitir(mesaj: string) {
    setDurum({ tip: 'bitti', mesaj });
    say(mesaj);
  }

  function hata(onEk: string, e: unknown) {
    const mesaj = `${onEk}: ${e instanceof Error ? e.message : String(e)}`;
    setDurum({ tip: 'hata', mesaj });
    say(mesaj);
  }

  async function pngIndir() {
    if (!engine || mesgul) return;
    setDurum({ tip: 'calisiyor', etiket: 'PNG hazırlanıyor' });
    try {
      const canvas = engine.renderer.domElement;
      if (pngBoyut !== 'mevcut') {
        // Aynı kameradan seçilen boyutta YENİDEN çizim (2B büyütme değil).
        const { w, h } = pngBoyutu(pngBoyut, canvas.width, canvas.height);
        const kopya = engine.renderAtSize(w, h);
        if (imza) imzaCiz(kopya.getContext('2d')!, kopya.width, kopya.height);
        await exportPNG(kopya, 'spatial-canvas');
      } else if (imza) {
        // İmzalı yol: motorun karesi 2D kopyaya alınır, imza üstüne çizilir.
        // WebGL tamponu compositing sonrası geçersiz olduğu için kopyalamadan
        // HEMEN ÖNCE bir kare çizdirilir (export.ts'in onBeforeCapture ile
        // yaptığının aynısı).
        engine.renderFrame();
        const kopya = imzaliKopya(canvas);
        await exportPNG(kopya, 'spatial-canvas');
      } else {
        await exportPNG(canvas, 'spatial-canvas', { onBeforeCapture: () => engine.renderFrame() });
      }
      bitir('PNG indirildi');
    } catch (e) {
      hata('PNG HATA', e);
    }
  }

  async function webmKaydet() {
    if (!engine || mesgul) return;
    const canvas = engine.renderer.domElement;
    setDurum({ tip: 'calisiyor', etiket: 'kaydediliyor', kalanSn: sure });
    const bitis = performance.now() + sure * 1000;
    sayacRef.current = window.setInterval(() => {
      const kalan = Math.max(0, Math.ceil((bitis - performance.now()) / 1000));
      setDurum((d) => (d.tip === 'calisiyor' ? { ...d, kalanSn: kalan } : d));
    }, 250);

    // İmzalı yolda kaydedilen yüzey ara canvas'tır: her karede motorun
    // görüntüsü kopyalanır, imza üstüne çizilir. `captureStream` bu canvas'tan
    // alınır, motorun kendi tamponu değişmez.
    // Kare, motorun kendi döngüsünün çizdiğinden kopyalanır (çizim-sonrası
    // kanca, canvas yalnız o an geçerli): ikinci bir composer çizimi YOK.
    let birak: (() => void) | null = null;
    let hedef = canvas;
    if (imza) {
      const ara = document.createElement('canvas');
      ara.width = canvas.width;
      ara.height = canvas.height;
      const ctx = ara.getContext('2d')!;
      birak = engine.addFrameTap((view) => {
        ctx.drawImage(view, 0, 0);
        imzaCiz(ctx, ara.width, ara.height);
      });
      hedef = ara;
    }

    try {
      await exportWebM(hedef, { durationSec: sure });
      bitir(`WebM indirildi · ${sure} sn${imza ? ' · imzalı' : ''}`);
    } catch (e) {
      hata('WebM HATA', e);
    } finally {
      birak?.();
      if (sayacRef.current !== null) {
        clearInterval(sayacRef.current);
        sayacRef.current = null;
      }
    }
  }

  async function mp4Kaydet() {
    if (!engine || mesgul || kamera) return;
    const cekim = cekimRef.current = new AbortController();
    const basla = performance.now();
    setDurum({ tip: 'calisiyor', etiket: 'klip çekiliyor', yuzde: 0 });
    try {
      let son = 0;
      const { blob, kap, kareSayisi } = await mp4Cek(engine, {
        hareket: hareket || null, oran, sureSn: sure, imza, geriSar, video: klipVideosu?.() ?? null,
      }, (p) => {
        const yuzde = Math.floor(p * 100);
        if (yuzde === son) return;
        son = yuzde;
        setDurum({ tip: 'calisiyor', etiket: 'klip çekiliyor', yuzde, kalanSn: Math.ceil((performance.now() - basla) / 1000 * (1 - p) / p) });
      }, cekim.signal);
      downloadBlob(blob, `spatial-canvas-${Date.now()}.${kap}`);
      // MP4 kodlayıcısı olmayan tarayıcıda dosya WebM çıkar: adı neyse o yazılır.
      bitir(`${kap === 'mp4' ? 'MP4' : 'WebM (bu tarayıcı MP4 yazamıyor)'} indirildi · ${oran} · ${(kareSayisi / KLIP_FPS).toFixed(1)} sn${imza ? ' · imzalı' : ''}`);
    } catch (e) {
      if (cekim.signal.aborted) bitir('klip bırakıldı');
      else hata('MP4 HATA', e);
    } finally {
      cekimRef.current = null;
    }
  }

  function plyIndir() {
    if (!engine || mesgul) return;
    const snap = engine.gaussianSnapshot();
    if (!snap) {
      // Sessizce boş dosya indirmek yerine sebebi söyle (E1 kararı).
      const mesaj = 'PLY: sahnede splat yok (önce "video → 3B" ya da "3D eğit" çalıştır)';
      setDurum({ tip: 'hata', mesaj });
      say(mesaj);
      return;
    }
    try {
      exportPly({ ...snap, flatten: SPLAT_FLATTEN }, 'spatial-canvas');
      bitir(`PLY indirildi · ${snap.count.toLocaleString('tr-TR')} splat`);
    } catch (e) {
      hata('PLY HATA', e);
    }
  }

  return (
    <div style={seritStyle}>
      <span style={{ color: '#667' }}>çıktı:</span>

      <button type="button" style={dugme} disabled={!engine || mesgul} onClick={pngIndir} title="tek kareyi PNG olarak indir">
        PNG
      </button>
      <select
        value={pngBoyut}
        disabled={mesgul}
        onChange={(e) => setPngBoyut(e.target.value as PngBoyut)}
        title="PNG boyutu: seçilen boyutta sahne yeniden çizilir (en-boy oranı korunur)"
        aria-label="PNG boyutu"
        style={{ ...dugme, padding: '0 6px' }}
      >
        <option value="mevcut">mevcut</option>
        <option value="1080p">1080p</option>
        <option value="2k">2K</option>
      </select>

      <span style={grupStyle}>
        {cekiliyor ? (
          <button type="button" style={dugme} onClick={() => cekimRef.current?.abort()} title="klip çekimini bırak, dosya inmez">
            vazgeç
          </button>
        ) : (
          <button
            type="button"
            style={dugme}
            disabled={!engine || mesgul || kamera}
            onClick={mp4Kaydet}
            title={kamera ? 'canlı kamera kare kare çekilemez; WebM ile kaydet'
              : `1080p klip: ${sure} saniye, her kare tek tek çizilir (takılmaz, çekim süresi bilgisayara bağlı)`}
          >
            MP4
          </button>
        )}
        <select value={oran} disabled={mesgul} onChange={(e) => setOran(e.target.value as KlipOrani)}
          title="MP4 şekli: resmin yüksekliği kareyi doldurur" aria-label="MP4 şekli" style={{ ...dugme, padding: '0 6px' }}>
          <option value="16:9">yatay 16:9</option>
          <option value="9:16">dikey 9:16</option>
        </select>
        <select value={hareket} disabled={!engine || mesgul} onChange={(e) => hareketSec(e.target.value as CameraMove | '')}
          title="MP4 çekilirken kamera ne yapsın. Derinlik kamera dönünce belli olur; seçince ekranda bir tur oynar" aria-label="MP4 kamera hareketi"
          style={{ ...dugme, padding: '0 6px' }}>
          <option value="yay">kamera sağa sola</option>
          <option value="salla">kamera hafif sallanır</option>
          <option value="yaklas">kamera yaklaşır</option>
          <option value="">kamera sabit (düz görünür)</option>
        </select>
        {video && (
          <label style={imzaEtiketi} title="MP4: videonun yarısı ileri, yarısı geri oynar; son kare ilk kareye bağlanır">
            <input type="checkbox" checked={geriSar} disabled={mesgul} onChange={(e) => setGeriSar(e.target.checked)} />
            video ileri-geri
          </label>
        )}
        <button
          type="button"
          style={dugme}
          disabled={!engine || mesgul}
          onClick={webmKaydet}
          title={`ekranı ${sure} saniye canlı kaydet ve WebM olarak indir`}
        >
          WebM
        </button>
        {/* Süre artık gizli bir döngünün arkasında değil: hangi süreye
            basacağın önceden görünüyor. */}
        {SURELER.map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={s === sure}
            disabled={mesgul}
            onClick={() => setSure(s)}
            style={sureDugmesi(s === sure)}
            title={`kayıt süresi ${s} saniye`}
          >
            {s}sn
          </button>
        ))}
      </span>

      <button
        type="button"
        style={dugme}
        disabled={!engine || mesgul}
        onClick={plyIndir}
        title="sahneyi 3D Gaussian Splat (.ply) olarak indir (SuperSplat vb. açar)"
      >
        PLY
      </button>

      <label style={imzaEtiketi} title="çıktının köşesine küçük proje imzası ekle">
        <input type="checkbox" checked={imza} disabled={mesgul} onChange={(e) => setImza(e.target.checked)} />
        imza
      </label>

      <span style={durumStyle(durum)}>
        <span role="status" aria-atomic="true">{durumMetni(durum)}</span>
        {durum.tip === 'calisiyor' && durum.yuzde !== undefined && <span aria-hidden="true"> · %{durum.yuzde}</span>}
        {durum.tip === 'calisiyor' && durum.kalanSn !== undefined && (
          <span aria-hidden="true"> · {durum.kalanSn} sn</span>
        )}
      </span>
    </div>
  );
}

function durumMetni(d: Durum): string {
  if (d.tip === 'calisiyor') return d.kalanSn !== undefined ? `● ${d.etiket}` : `● ${d.etiket}…`;
  if (d.tip === 'bitti') return `✓ ${d.mesaj}`;
  if (d.tip === 'hata') return `✕ ${d.mesaj}`;
  return '';
}

/** Motorun karesini 2D kopyaya alır ve imzayı çizer. */
function imzaliKopya(canvas: HTMLCanvasElement): HTMLCanvasElement {
  const kopya = document.createElement('canvas');
  kopya.width = canvas.width;
  kopya.height = canvas.height;
  const ctx = kopya.getContext('2d')!;
  ctx.drawImage(canvas, 0, 0);
  imzaCiz(ctx, kopya.width, kopya.height);
  return kopya;
}

const seritStyle: CSSProperties = {
  display: 'flex',
  gap: 8,
  alignItems: 'center',
  flexWrap: 'wrap',
  maxWidth: 'min(960px, 100%)',
  fontFamily: 'ui-monospace, "Cascadia Mono", Consolas, monospace',
  fontSize: 12,
};

// tasarim-kurallari.md · Fitts: 32 px hedef, tema yarıçapı. Eskiden 24 px
// ve 3 px yarıçaptı (ölçüldü).
const dugme: CSSProperties = temaDugme(false);

const imzaEtiketi: CSSProperties = {
  display: 'flex', gap: 6, alignItems: 'center', minHeight: 32, padding: '0 4px',
  color: renk.metinSolgun, fontSize: yazi.kucuk, cursor: 'pointer',
};

const grupStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 4,
  alignItems: 'center',
  padding: 4,
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: renk.kenar,
  borderRadius: yaricap.kontrol,
};

/** Süre seçici: ölçümde 17 px'di — dokunma hedefi olarak çok küçük. */
function sureDugmesi(secili: boolean): CSSProperties {
  return {
    fontFamily: SANS,
    fontSize: yazi.kucuk,
    /* Fitts eşiği (tasarim-kurallari.md): 24 px'ti, ölçümde eşiğin altındaki
       altı hedeften üçü bunlardı. */
    minHeight: 32,
    display: 'inline-flex',
    alignItems: 'center',
    padding: '0 8px',
    background: secili ? renk.vurguSakin : 'transparent',
    /* Kehribar kalktı: palette hue yok, seçili hâl değerle ayrışır. */
    color: secili ? renk.metin : renk.metinSilik,
    borderWidth: 0,
    borderRadius: yaricap.kontrol,
    cursor: secili ? 'default' : 'pointer',
  };
}

function durumStyle(d: Durum): CSSProperties {
  const c = d.tip === 'hata' ? renk.kotu : d.tip === 'calisiyor' ? renk.uyari : renk.iyi;
  return { color: c, fontSize: yazi.kucuk, marginLeft: 'auto', fontVariantNumeric: 'tabular-nums' };
}
