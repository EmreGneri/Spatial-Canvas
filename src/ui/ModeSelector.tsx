import { useState } from 'react';
import type { CSSProperties } from 'react';
import { dugme as temaDugme, insanSesi, renk, yazi } from './tema';
import { GOMULU_KAPAK, MOD_KAPAK_BOY, MOD_KAPAK_EN } from './modOnizleme';
import type { Engine } from '../engine';

export type RenderMode = 'points' | 'ascii' | 'neon' | 'solid' | 'splat' | 'crystal';

const MODES: { id: RenderMode; label: string }[] = [
  { id: 'points', label: 'Point Cloud' },
  { id: 'ascii', label: 'ASCII' },
  { id: 'neon', label: 'Neon' },
  { id: 'solid', label: 'Solid' },
  { id: 'splat', label: 'Splat' },
  { id: 'crystal', label: 'Crystal' },
];

/**
 * Şerit SARAR, kaymaz.
 *
 * Yatay kaydırma (nowrap + overflowX) denendi ve KALDIRILDI: 390 px'te
 * sayfayı 86 px taşırıyordu (tuval 464 px'e çıkıyordu), çünkü satırın
 * min-content genişliği altı karenin toplamı ve üst kaplar ona göre
 * büyüyor. Asıl mesele şu: kaydırmanın kazandırdığı dikey yer TUVALE
 * GİTMİYOR — tuvalin yüksekliği en-boy oranıyla GENİŞLİKTEN türüyor, boşta
 * kalan dikey yerden değil. Yani kazanç yalnız biraz daha az sayfa kaydırma
 * olurdu; karşılığında taşma hatası geliyordu.
 */
function rowStyle(dar: boolean): CSSProperties {
  return {
  display: 'flex',
  gap: 4,
  alignItems: 'center',
  flexWrap: 'wrap',
  maxWidth: '100%',
  fontFamily: 'ui-monospace, "Cascadia Mono", Consolas, monospace',
  fontSize: 12,
  };
}

/**
 * Mod düğmeleri tema dilini kullanır (tasarim-kurallari.md · Fitts +
 * Benzerlik): yükseklik 32 px, yarıçap `tema.yaricap.kontrol`, etkin hâl
 * dolguyla. Eskiden kendi stili vardı: 28 px ve 3 px yarıçap — ölçümde hem
 * hedef boyu hem yarıçap kademesi ihlaliydi.
 */
function buttonStyle(active: boolean): CSSProperties {
  return { ...temaDugme(active), cursor: active ? 'default' : 'pointer' };
}

/**
 * MOD KARESİ — adı değil görüntüsü.
 *
 * Altı mod düz kelimeydi; bir modun ne yaptığını adından bilmek onu daha
 * önce görmüş olmayı gerektiriyor. Kare, seçimi okumaktan bakmaya taşıyor.
 * Etiket kalıyor (kare tek başına hangi modun hangisi olduğunu söylemez),
 * ama artık ikincil.
 *
 * AKTİF HÂL köşe çentiğiyle işaretlenir, yalnız parlaklıkla değil: paletten
 * hue kalktığı için tek ayırt edici olarak parlaklık yeterli kontrast
 * vermiyordu (bkz. tema.ts, iki ses + komut).
 */
function ModKaresi({ id, label, aktif, kapak, onClick }: {
  id: RenderMode; label: string; aktif: boolean; kapak?: string; onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={aktif}
      aria-label={label}
      onClick={onClick}
      title={label}
      style={{
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 3,
        padding: 3,
        background: 'transparent',
        border: '1px solid transparent',
        borderColor: aktif ? renk.kenarGuclu : 'transparent',
        cursor: aktif ? 'default' : 'pointer',
        minHeight: 32,
      }}
    >
      <span
        style={{
          width: MOD_KAPAK_EN,
          height: MOD_KAPAK_BOY,
          display: 'block',
          border: `1px solid ${aktif ? renk.metin : renk.kenar}`,
          background: kapak ? `#000 center/cover no-repeat url(${JSON.stringify(kapak)})` : renk.yuzey2,
          // Kapağı olmayan mod SÖNÜK durur: boş kare "bu mod böyle görünür"
          // demez, "henüz bu sahnede denenmedi" der.
          opacity: kapak ? (aktif ? 1 : 0.82) : 0.45,
        }}
      />
      <span style={{ ...insanSesi(yazi.kucuk), fontWeight: aktif ? 500 : 400, color: aktif ? renk.metin : renk.metinSolgun, lineHeight: 1 }}>
        {label}
      </span>
      {aktif && <><i style={centik('ust')} /><i style={centik('alt')} /></>}
    </button>
  );
}

/** Aktif karenin köşe çentikleri — iki ses kuralının görsel karşılığı. */
function centik(yer: 'ust' | 'alt'): CSSProperties {
  const ortak = { position: 'absolute', width: 6, height: 6, borderStyle: 'solid', borderColor: renk.metin } as const;
  return yer === 'ust'
    ? { ...ortak, top: 0, left: 0, borderWidth: '1px 0 0 1px' }
    : { ...ortak, bottom: 0, right: 0, borderWidth: '0 1px 1px 0' };
}

export function ModeSelector({
  engine,
  mode,
  onChange,
  onReset,
  dar = false,
  araclarAyri = false,
  kapaklar,
  gomuluKapakKullan = false,
  sunum = false,
}: {
  engine: Engine;
  mode: RenderMode;
  onChange: (mode: RenderMode) => void;
  /** Dar ekran: kare şeridi sarmaz, yatay kayar. */
  dar?: boolean;
  /**
   * Sahne araçlarını (↺ · canlı · düz) BU satıra koyma — çağıran taraf
   * SahneAraclari'yı kendi istediği yere koyar. Dar ekranda bunlar
   * "ileri araçlar" kapısına giriyor: altı mod karesi zaten satırı
   * dolduruyor, üç kumanda daha araya girince hangisinin mod hangisinin
   * ayar olduğu okunmuyor.
   */
  araclarAyri?: boolean;
  /** Bu kaynakta üretilmiş mod kapakları (mod kimliği → dataURL). */
  kapaklar?: Record<string, string>;
  /**
   * Kaynak, açılışın sentetik sahnesi mi? Öyleyse üretilmiş kapağı olmayan
   * mod, o sahnenin GÖMÜLÜ gerçek karesini gösterir. Başka bir kaynakta bu
   * kareler yalan söyleyeceği için kullanılmaz.
   */
  gomuluKapakKullan?: boolean;
  /** Sıfırlama sonrası kabuk (App) log/gösterge tazelemek isterse. */
  onReset?: () => void;
  /**
   * Sunum modu: tanı kumandaları mount EDİLMEZ. Şu an yalnız "düz video"
   * — o düğme tracker HUD'u için var, tracker ise zaten SUNUM_DISI'da;
   * gizli bir özelliğin kumandası ekranda kalmamalı.
   */
  sunum?: boolean;
}) {
  return (
    <div style={rowStyle(dar)}>

      {MODES.map(({ id, label }) => (
        <ModKaresi
          key={id}
          id={id}
          label={label}
          aktif={mode === id}
          kapak={kapaklar?.[id] ?? (gomuluKapakKullan ? GOMULU_KAPAK[id] : undefined)}
          onClick={() => onChange(id)}
        />
      ))}
      {!araclarAyri && <SahneAraclari engine={engine} onReset={onReset} sunum={sunum} />}
    </div>
  );
}


/**
 * SAHNE ARAÇLARI — sıfırla · canlı fotoğraf · düz video.
 *
 * Mod DEĞİL, sahne kumandası. Geniş ekranda mod şeridinin yanında durur;
 * dar ekranda "ileri araçlar" kapısına taşınır (araclarAyri).
 */
export function SahneAraclari({ engine, onReset, sunum = false }: {
  engine: Engine; onReset?: () => void; sunum?: boolean;
}) {
  return (
    <>
      {/* SIFIRLA — efekt kollarıyla oynadıktan sonra başlangıç noktasına
          dönmenin tek yolu. Medyayı ve grafı SİLMEZ: yalnız render/pass/look/
          sim parametreleri ve kamera pozu başa döner (Engine.resetRenderParams
          docstring'i). Yeni bir görsele geçmeden önce buna basmak, önceki
          görselin ayarlarının yeni görsele taşınmasını engeller. */}
      <button
        type="button"
        title="efektleri ve kamerayı başlangıca döndür (görsel silinmez)"
        style={{
          ...buttonStyle(false),
          marginLeft: 8,
          borderColor: renk.kenarGuclu,
        }}
        onClick={() => {
          engine.resetRenderParams();
          onReset?.();
        }}
      >
        ↺
      </button>
      <LivePhotoControls engine={engine} />
      {!sunum && <FlatVideoToggle engine={engine} />}
    </>
  );
}

/**
 * DÜZ VİDEO — kaynağı 3B'ye çevirmeden gösterir (`Engine.setFlatVideo`).
 *
 * Render modu DEĞİL, gösterim tercihi: açıkken 3B kolları (bulut/splat/
 * kabuk) gizlenir, kapanınca seçili mod aynen geri gelir. Mod sözleşmesine,
 * ParamDef'e ve preset'e dokunmaz.
 *
 * NE İŞE YARAR: tracker HUD ekrandaki kareyi izler; 3B bulut her derinlik
 * güncellemesinde yeniden yerleştiği için izlenecek kalıcı özellik kalmıyor.
 * Düz karede bina köşesi/tabela saniyelerce yerinde durur — kutular gerçek
 * nesnelere oturur.
 */
function FlatVideoToggle({ engine }: { engine: Engine }) {
  const [on, setOn] = useState(false);
  return (
    <button
      type="button"
      aria-pressed={on}
      title="düz video: kaynağı 3B'ye çevirmeden göster (tracker'ın gerçek nesneleri takip etmesi için)"
      style={{ ...buttonStyle(on), marginLeft: 8 }}
      onClick={() => {
        const next = !on;
        setOn(next);
        engine.setFlatVideo(next);
      }}
    >
      ▭ düz
    </button>
  );
}

/**
 * "Canlı fotoğraf" paralaks sway (viral sprint, Gün 4 — Zeynep).
 *
 * Yeni render modu DEĞİL: `Engine.setAutoSway` kamerayı AÇILDIĞI ANDAKİ
 * pozun etrafında sallar (Emre, Gün 3-4) — cameraHome'a dokunmaz, elle
 * sürüklerken durur. Hız kolu sway açıkken de geçer: setAutoSway opts'u
 * aç/kapa durumu değişmese bile uygular.
 *
 * HIZLI PROTOTİP: ad-hoc local state, ParamDef yok, preset'e KAYDOLMAZ
 * (sprint kararı) — sayfa yenilenince kapalı başlar.
 */
function LivePhotoControls({ engine }: { engine: Engine }) {
  const [on, setOn] = useState(false);
  const [speed, setSpeed] = useState(1);

  function toggle() {
    const next = !on;
    setOn(next);
    engine.setAutoSway(next, { speed });
  }

  function changeSpeed(next: number) {
    setSpeed(next);
    if (on) engine.setAutoSway(true, { speed: next });
  }

  return (
    <>
      <button
        type="button"
        aria-pressed={on}
        title="canlı fotoğraf: kamera hafifçe salınır (elle sürüklerken durur, kapatınca açılış pozuna döner)"
        style={{ ...buttonStyle(on), marginLeft: 8 }}
        onClick={toggle}
      >
        ◍ canlı
      </button>
      {/* Hız kolu YALNIZ salınım açıkken. Kapalıyken devre dışı bir kol ve
          bir sayı olarak duruyordu: hiçbir işe yaramıyor ama ilk ekranın
          kontrol sayısına giriyordu. Bir ayarın, ait olduğu özellik
          kapalıyken görünmesi için bir sebep yok. */}
      {on && (
        <label title="salınım hızı" style={{ display: 'flex', gap: 4, alignItems: 'center', color: renk.metinSolgun }}>
          <input
            type="range"
            min={0.3}
            max={2.5}
            step={0.1}
            value={speed}
            onChange={(e) => changeSpeed(Number(e.target.value))}
            style={{ width: 70 }}
          />
          <span style={{ fontVariantNumeric: 'tabular-nums' }}>{speed.toFixed(1)}×</span>
        </label>
      )}
    </>
  );
}
