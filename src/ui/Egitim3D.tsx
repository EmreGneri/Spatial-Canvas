import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  egitimBaslat, kameraMerkezi, sahneAc, yorunge, type Egitim, type EgitimMetrik,
} from '../engine/reconstruction/egitim3dgs';
import { SAHNE_DOSYASI } from '../engine/reconstruction/sahneDosyasi';
import {
  bindWheelZoom, boundedZoomFactor, bosAlanSiniri, cekimTuru, flyAxes, flyHizi, flySiniri, flyStepBirlesik,
  kureSiniri, lookAround, YOL_PAY, YOL_PAY_NOKTA, type BosAlanSiniri, type CekimTuru,
} from './egitimControls';
import { cizimBoyutu, hareketOrani } from './cizimOlcusu';
import { aciklikAt, durum, vokselIndeksi } from '../engine/reconstruction/bosAlan';
import { egitimGpuHint } from './egitimGpuHint';
import { ayarOzeti, egitimOnKontrol, type OnKontrol } from './egitimOnKontrol';
import { cekimKaliteNotlari, cekimNotlari, type CekimNotu } from './cekimNotlari';
import { kunyeMetni, PAYLASIM_KLIP_SN } from './paylasim';
import {
  deformAyari, deformGostergesi, klipKameraYolu, klipRenderEt, type DeformChoice, type KlipOrani,
} from './klipRender';
import { SplatTemizleme } from './SplatTemizleme';
import { egitimKaynagi, type TemizlemeKaynagi } from './temizlemeKaynagi';
import { ayarSec, type EgitimAyari } from '../engine/reconstruction/egitim3dgs';
import { kenarDurum } from './tema';

/** One loop of the live tour, ms: a recorded walk there and back, or a swing around the subject. */
const TUR_YOL_MS = 24_000, TUR_YAY_MS = 16_000;
/** Movement keys for touch screens: arrow, key it holds, spoken name. */
const DOKUNMA_TUSLARI = [
  ['↑', 'KeyW', 'ileri'], ['←', 'KeyA', 'sola'], ['↓', 'KeyS', 'geri'], ['→', 'KeyD', 'sağa'],
] as const;

/**
 * The splat.js training view overlays the engine canvas. Training starts
 * after the preflight choice; unmount releases the GPU session. The training
 * rasterizer renders its own scene, independent of the engine's render modes.
 * A saved scene (`.ply` / `.splat`) opens in the same view, without preflight or training.
 */
export function Egitim3D({ dosya, onKapat, say, onIlerleme, ek }: {
  dosya: File;
  onKapat(): void;
  /** Extra controls at the end of the strip; on desktop this view covers the app's own bar. */
  ek?: ReactNode;
  say(m: string): void;
  /**
   * İlerleme ÜST KATMANA da verilir: grafik transport şeridinin altında,
   * eğitim tuvalinin DIŞINDA çiziliyor (bkz. EgitimGrafik). `null` = seri
   * sıfırlanır (yeni deneme, kapanış).
   */
  onIlerleme?(m: EgitimMetrik | null, hedefIter: number, bitti?: boolean): void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const egitimRef = useRef<Egitim | null>(null);
  const homeDistanceRef = useRef(0);
  const homeCameraRef = useRef<Egitim['kamera'] | null>(null);
  const cekimTuruRef = useRef<CekimTuru>('yorunge');
  // Free-fly is opt-in; orbit stays the default. The ref lets the wheel and
  // pointer handlers read the mode without re-binding.
  const [ucus, setUcus] = useState(false);
  const ucusRef = useRef(false);
  ucusRef.current = ucus;
  const heldKeys = useRef(new Set<string>());
  /** Walk at a constant height: W follows the ground, not the view. */
  const [gozHizasi, setGozHizasi] = useState(false);
  const gozHizasiRef = useRef(false);
  gozHizasiRef.current = gozHizasi;
  /** The camera travels by itself until the user takes over. */
  const [tur, setTur] = useState(false);
  const dosyadan = SAHNE_DOSYASI.test(dosya.name);
  const [started, setStarted] = useState(dosyadan);
  const [subjectOnly, setSubjectOnly] = useState(false);
  const [gezilebilir, setGezilebilir] = useState(false);
  const bosSiniriRef = useRef<BosAlanSiniri | null>(null);
  const [gezinmeNotu, setGezinmeNotu] = useState<string | null>(null);
  const [asama, setAsama] = useState('başlıyor');
  const [metrik, setMetrik] = useState<EgitimMetrik | null>(null);
  const [bitti, setBitti] = useState(false);
  const bittiRef = useRef(false);
  bittiRef.current = bitti;
  /** Size of the scene opened from a file; null after training, where the metric has it. */
  const [acilanSayi, setAcilanSayi] = useState<number | null>(null);
  const [hata, setHata] = useState<string | null>(null);
  const [plyBusy, setPlyBusy] = useState(false);
  /**
   * Splat temizleme aracı açık mı. Kaynak nesnesi REF'te tutulur: içinde
   * Gaussian kopyasının önbelleği var, her render'da yenilenirse her fırça
   * darbesi bir GPU geri okuması yapar.
   */
  const [temizleAcik, setTemizleAcik] = useState(false);
  const temizleKaynakRef = useRef<TemizlemeKaynagi | null>(null);
  const [bendStrength, setBendStrength] = useState(0);
  // The clip defaults to an undeformed orbit; choosing a deform applies it live.
  const [deformChoice, setDeformChoice] = useState<DeformChoice>('yok');
  const [bendBusy, setBendBusy] = useState(false);
  // "uygulanıyor…" only once an update has run 400 ms (design rule), so fast
  // updates never flicker the readout.
  const [bendSlow, setBendSlow] = useState(false);
  // Off by default in normal viewing; the offline clip renderer turns it on
  // for the clip by calling `Egitim.fade` directly, then restores this value.
  const [fadeOn, setFadeOn] = useState(false);
  /** Opaque discs instead of soft Gaussians: a dense point cloud, or one disc per Gaussian in a foreign file. */
  const [diskAcik, setDiskAcik] = useState(false);
  const diskRef = useRef(false);
  diskRef.current = diskAcik;
  /** 0..1 while the point cloud is being made. */
  const [bulutOrani, setBulutOrani] = useState<number | null>(null);
  const [diskBoyu, setDiskBoyu] = useState(1);
  /** Z1 — paylaşım klibi render ilerlemesi (0..1); null = render yok. */
  const [klipIlerleme, setKlipIlerleme] = useState<number | null>(null);
  const [klipOrani, setKlipOrani] = useState<KlipOrani>('16:9');
  const klipIptal = useRef<AbortController | null>(null);
  /** Eğitimin gerçek süresi — künyeye girer. */
  const sureRef = useRef<number | null>(null);
  const [gpu, setGpu] = useState<{ ad: string; entegre: boolean; iter: number } | null>(null);
  /** Z2 — ön kontrol: eğitim BAŞLAMADAN cihazın yapabildiği söylenir. */
  const [onKontrol, setOnKontrol] = useState<OnKontrol | null>(null);
  const [onAyar, setOnAyar] = useState<EgitimAyari | null>(null);
  /** Klibin kendisi hakkında notlar (boş = sorun yok, hiçbir şey çizilmez). */
  const [cekimNot, setCekimNot] = useState<CekimNotu[]>([]);
  /** SfM sonrası çekim notları (yerinde dönme, bulanıklık); eğitimi durdurmaz. */
  const [kaliteNot, setKaliteNot] = useState<CekimNotu[]>([]);
  // App'in `say`'ı her render'da yeni fonksiyon: effect bağımlılığı olursa
  // her render eğitimi baştan başlatır. Ref üzerinden çağrılır.
  const sayRef = useRef(say);
  sayRef.current = say;
  // `say` ile aynı sebep: her render'da yeni fonksiyon geliyor, effect
  // bağımlılığı olsaydı eğitim baştan başlardı.
  const ilerlemeRef = useRef(onIlerleme);
  ilerlemeRef.current = onIlerleme;
  /** Bütçe metrikten ÖNCE bilinir (ayar geri çağrısı); grafiğin X ekseni bu. */
  const hedefIterRef = useRef(0);

  // Ön ayar ekranı açılır açılmaz cihaz sorulur: WebGPU var mı, hangi GPU
  // seçilir, hangi ayar katmanı uygulanır. Eskiden bu ancak "başlat"tan
  // SONRA, kare çıkarma sırasında öğreniliyordu.
  /**
   * KLİP ÖLÇÜSÜ — "başlat"a basılmadan önce, TEK KARE DECODE ETMEDEN.
   * `loadedmetadata` yalnız konteyner başlığını okur (~ms); `preload
   * 'metadata'` ile tarayıcı görüntü verisini hiç indirmez.
   *
   * fps konteyner başlığında YOK: `webkitDecodedFrameCount` yalnız Safari'de
   * ve oynatma gerektirir. Bilinmiyorsa `null` geçilir ve not üretilmez —
   * "bilmiyorum" ile "kötü" karıştırılmaz.
   */
  useEffect(() => {
    if (started) return;
    const url = URL.createObjectURL(dosya);
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.muted = true;
    let iptal = false;
    const oku = () => {
      if (iptal) return;
      setCekimNot(cekimNotlari({
        genislik: v.videoWidth,
        yukseklik: v.videoHeight,
        sureSn: v.duration,
        fps: null,
      }));
    };
    v.addEventListener('loadedmetadata', oku, { once: true });
    // Metadata okunamazsa SESSİZ kal: not üretememek bir uyarı sebebi değil.
    v.addEventListener('error', () => { if (!iptal) setCekimNot([]); }, { once: true });
    v.src = url;
    return () => {
      iptal = true;
      v.removeAttribute('src');
      v.load();
      URL.revokeObjectURL(url);
    };
  }, [dosya, started]);

  useEffect(() => {
    if (started) return;
    let iptal = false;
    ayarSec()
      .then((a) => {
        if (iptal) return;
        setOnAyar(a);
        setOnKontrol(egitimOnKontrol({ webgpu: true, ua: navigator.userAgent }));
      })
      .catch(() => {
        if (iptal) return;
        setOnAyar(null);
        setOnKontrol(egitimOnKontrol({ webgpu: false, ua: navigator.userAgent }));
      });
    return () => {
      iptal = true;
    };
  }, [started]);

  useEffect(() => {
    if (!started) return;
    let iptal = false;
    const controller = new AbortController();
    const t0 = performance.now();
    /** First view and the distance the wheel zoom is measured from. */
    const evKamerasi = (e: Egitim) => {
      homeCameraRef.current = e.kamera;
      const center = kameraMerkezi(e.kamera);
      homeDistanceRef.current = Math.hypot(...center.map((value, i) => value - e.pivot[i]));
    };
    const yuruyerekBasla = (e: Egitim) => {
      e.kameraAyarla(e.pozlar[(e.pozlar.length - 1) >> 1]);
      setGozHizasi(true);
      setUcus(true);
    };
    if (dosyadan) sahneAc(dosya, canvasRef.current!, {
      asama: (m) => { if (!iptal) setAsama(m); },
      hata: (e) => { if (!iptal) setHata(e.message); },
    }, controller.signal).then((e) => {
      if (iptal) { e.kapat(); return; }
      egitimRef.current = e;
      const { n, toplam, renkAzaldi, yukariDegistir } = e.acilan!;
      cekimTuruRef.current = cekimTuru(e.pozlar, e.pivot);
      if (cekimTuruRef.current === 'yol') yuruyerekBasla(e);
      setGozHizasi(cekimTuruRef.current === 'yol' || yukariDegistir !== null);
      evKamerasi(e);
      setGezinmeNotu([
        ...(toplam > n ? [`Bu ekran kartı için ${toplam.toLocaleString('tr-TR')} Gaussian'ın en görünür ${n.toLocaleString('tr-TR')} tanesi çiziliyor.`] : []),
        ...(renkAzaldi ? ['Açıya göre değişen renk, belleğe sığması için sadeleştirildi.'] : []),
        ...(yukariDegistir ? ['Dosyada çekim bilgisi yok: yukarı yönü ve ilk görünüm tahmin.'] : []),
      ].join(' ') || null);
      setAcilanSayi(n);
      setBitti(true);
      sayRef.current(`3D sahne açıldı · ${dosya.name} · ${n.toLocaleString('tr-TR')} Gaussian`);
    }).catch((e: unknown) => {
      if (!iptal) setHata(e instanceof Error ? e.message : String(e));
    });
    else egitimBaslat(dosya, canvasRef.current!, {
      ayar: (selected) => {
        if (iptal) return;
        hedefIterRef.current = selected.maxIters;
        setGpu({ ad: selected.gpu, entegre: selected.entegreGpu, iter: selected.maxIters });
      },
      asama: (m) => { if (!iptal) setAsama(m); },
      metrik: (m) => { if (iptal) return; setMetrik(m); ilerlemeRef.current?.(m, hedefIterRef.current); },
      bitti: (m) => {
        if (iptal) return;
        setBitti(true);
        ilerlemeRef.current?.(m, hedefIterRef.current, true);
        sureRef.current = (performance.now() - t0) / 1000;
        sayRef.current(`3D eğitim bitti · ${Math.round((performance.now() - t0) / 1000)} sn · ` +
          `${m?.splats.toLocaleString('tr-TR') ?? '?'} Gaussian · test ${subjectOnly ? 'özne ' : ''}PSNR ${m?.psnrHold?.toFixed(1) ?? '?'}`);
      },
      hata: (e) => { if (!iptal) setHata(e.message); },
    }, undefined, controller.signal, {
      subjectOnly,
      ...(gezilebilir ? { geometri: { kaynak: 'model' as const } } : {}),
    }).then((e) => {
      // An abort may win just as setup resolves; do not attach a closed session.
      if (iptal) { e.kapat(); return; }
      egitimRef.current = e;
      setKaliteNot(cekimKaliteNotlari(e.cekimKalitesi));
      // A forward walk opens mid-path on the camera that filmed it and walks
      // (WASD) instead of orbiting a far background pivot; orbits unchanged.
      cekimTuruRef.current = cekimTuru(e.pozlar, e.pivot);
      const yurumeKamerasi = cekimTuruRef.current === 'yol'
        ? e.pozlar[(e.pozlar.length - 1) >> 1] : e.kamera;
      const guven = e.gezinmeGuveni;
      if (e.bosAlan && guven?.serbestGezinmeUygun) {
        const sinir = flySiniri(e.kameralar, e.pivot, cekimTuruRef.current);
        // Training cameras seed the reachable region: an extra constraint on
        // top of the confidence gate above, not a replacement for it.
        const bosSiniri = bosAlanSiniri(e.bosAlan,
          sinir.pivot === null ? sinir.olcek * 4 : sinir.olcek, 0.04, e.kameralar);
        const merkez = kameraMerkezi(yurumeKamerasi);
        const merkezIndeksi = vokselIndeksi(e.bosAlan, merkez);
        const baslangicGuvenli = durum(e.bosAlan, merkez) === 'bos'
          && aciklikAt(e.bosAlan, merkez, bosSiniri.aciklik) >= bosSiniri.yaricap
          && merkezIndeksi >= 0 && bosSiniri.erisilebilir?.[merkezIndeksi] === 1;
        if (baslangicGuvenli) {
          bosSiniriRef.current = bosSiniri;
          if (cekimTuruRef.current === 'yol') yuruyerekBasla(e);
          setGezinmeNotu(`Deneysel gezinme · ${guven.alignedFrames} kare · bilinmeyen hacim %${(guven.unknownVoxelRatio * 100).toFixed(0)} · en kötü hizalama artığı %${(guven.worstRelativeFitRmse * 100).toFixed(1)} · taban/derinlik ${guven.baselineRatio.toFixed(2)}. İnce/görülmeyen engelleri algılayamaz; çarpışma garantisi değildir.`);
        } else {
          bosSiniriRef.current = null;
          setUcus(false);
          setGezinmeNotu('Başlangıç kamerası kameralardan erişilebilir, doğrulanmış boş alanda değil; yörünge modunda kaldın.');
        }
      } else if (gezilebilir) {
        bosSiniriRef.current = null;
        setUcus(false);
        const why = e.gezinmeHazirlikHatasi ?? guven?.nedenler.join(', ') ?? 'güven ölçümü üretilemedi';
        setGezinmeNotu(`Serbest gezinme açılmadı; yörünge modunda kaldın (${why}).`);
      } else {
        bosSiniriRef.current = null;
        setGezinmeNotu(null);
        // No depth grid was asked for: the walk stays within a small margin of the recorded line.
        if (cekimTuruRef.current === 'yol') yuruyerekBasla(e);
      }
      evKamerasi(e);
    }).catch((e: unknown) => {
      if (!iptal) setHata(e instanceof Error ? e.message : String(e));
    });
    return () => {
      iptal = true;
      controller.abort();
      egitimRef.current?.kapat();
      egitimRef.current = null;
      bosSiniriRef.current = null;
      setTur(false);
      setGezinmeNotu(null);
      setKaliteNot([]);
      // Oturum kapanınca temizleme jetonları geçersizleşir (Emre'nin kaydı:
      // eğitici ölü splat'ları taşıyabiliyor). Araç açık kalırsa geri alma
      // düğmesi çalışmayan bir jetonu vaat ederdi.
      temizleKaynakRef.current?.birak?.();
      temizleKaynakRef.current = null;
      setTemizleAcik(false);
      // Seri bu oturuma aittir: yeni deneme eskisinin eğrisi üstüne çizmesin.
      ilerlemeRef.current?.(null, 0);
    };
  }, [dosya, dosyadan, started, subjectOnly, gezilebilir]);

  // ── drawing size: every screen pixel at rest, as many as the GPU keeps up with while moving ──
  const cizim = useRef({ oran: 1, hareketli: false, zaman: 0 });
  function boyutla() {
    const e = egitimRef.current, canvas = canvasRef.current, ev = homeCameraRef.current;
    if (!e || !ev || !canvas?.clientWidth || !canvas.clientHeight) return;
    // Walking fills the panel; orbiting keeps the picture shape the cameras actually saw.
    const { w, h } = cizimBoyutu(canvas.clientWidth, canvas.clientHeight, window.devicePixelRatio || 1,
      ucusRef.current || e.acilan?.yukariDegistir ? null : ev, cizim.current.hareketli ? cizim.current.oran : 1);
    e.boyutla(w, h);
  }
  async function netlestir() {
    const c = cizim.current, e = egitimRef.current, canvas = canvasRef.current;
    if (!e || !canvas || !bittiRef.current) return;
    c.hareketli = false;
    boyutla();
    const ms = await e.cizimSuresi().catch(() => 0);
    if (!c.hareketli && ms > 0) c.oran = hareketOrani(ms, Math.max(canvas.width, canvas.height));
  }
  /** Every camera move the user makes goes through here. */
  function kamerayi(k: Egitim['kamera']) {
    egitimRef.current?.kameraAyarla(k);
    if (!bittiRef.current) return; // training keeps its small picture: each view render costs iterations
    const c = cizim.current;
    if (!c.hareketli) { c.hareketli = true; if (c.oran < 1) boyutla(); }
    clearTimeout(c.zaman);
    c.zaman = window.setTimeout(() => void netlestir(), 150);
  }
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!bitti || !canvas) return;
    const c = cizim.current;
    // Observing also reports the size right away, so this draws the first sharp picture too.
    const izle = new ResizeObserver(() => void netlestir());
    izle.observe(canvas);
    return () => { izle.disconnect(); clearTimeout(c.zaman); c.hareketli = false; };
  }, [bitti, ucus]);

  // Sürükle = yörünge. 1000 px ≈ 180°: videolar tipik olarak dar bir yay
  // çeker, eğitim görüntülerinin dışı bulanıktır — hassas döndürme orada kalır.
  const surukle = useRef<{ x: number; y: number } | null>(null);
  const dondur = (yaw: number, pitch: number, yakin = 1) => {
    const e = egitimRef.current;
    if (!e) return;
    setTur(false);
    kamerayi(ucusRef.current
      ? lookAround(e.kamera, e.yukari, yaw, pitch)
      : yorunge(e.kamera, e.pivot, e.yukari, yaw, pitch, yakin));
  };
  const ucusSiniri = (e: Egitim) => e.serbestAlan
    ? kureSiniri(e.pivot, e.serbestAlan)
    : flySiniri(e.kameralar, e.pivot, cekimTuruRef.current, diskRef.current ? YOL_PAY_NOKTA : YOL_PAY);
  const aktifBosSiniri = (e: Egitim) => {
    // Keep the grid authoritative even if the current camera is already in
    // unknown space: serbestAdim then fails closed instead of using the wider
    // camera-volume fallback.
    return bosSiniriRef.current ?? undefined;
  };

  useEffect(() => {
    // The preflight view has no canvas; attach the wheel listener after Start.
    const canvas = canvasRef.current;
    if (!canvas) return;
    return bindWheelZoom(canvas, (factor) => {
      const e = egitimRef.current;
      if (!e) return;
      setTur(false);
      if (ucusRef.current) {
        // Orbit zoom toward a pivot the camera may no longer face would feel
        // random; in free-fly the wheel dollies along the view instead.
        const sinir = ucusSiniri(e);
        kamerayi(flyStepBirlesik(e.kamera, { forward: factor < 1 ? 1 : -1, right: 0, vertical: 0 },
          Math.abs(Math.log(factor)) * sinir.olcek * 0.2, sinir, e.yukari, aktifBosSiniri(e), gozHizasiRef.current));
        return;
      }
      const center = kameraMerkezi(e.kamera);
      const distance = Math.hypot(...center.map((value, i) => value - e.pivot[i]));
      const bounded = boundedZoomFactor(distance, homeDistanceRef.current, factor);
      kamerayi(yorunge(e.kamera, e.pivot, e.yukari, 0, 0, bounded));
    });
  }, [started]);

  useEffect(() => {
    if (!ucus) return;
    const keys = heldKeys.current;
    let last = performance.now();
    let hiz = { forward: 0, right: 0, vertical: 0 };
    let frame = requestAnimationFrame(function tick(now) {
      // Clamp dt so a backgrounded tab does not teleport the camera on return.
      const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
      last = now;
      const e = egitimRef.current;
      const axes = flyAxes(keys);
      if (axes.forward || axes.right || axes.vertical) setTur(false);
      hiz = flyHizi(hiz, axes, keys.has('ShiftLeft') || keys.has('ShiftRight') ? 3 : 1, dt);
      const boy = Math.hypot(hiz.forward, hiz.right, hiz.vertical);
      if (e && boy > 0) {
        const sinir = ucusSiniri(e);
        kamerayi(flyStepBirlesik(e.kamera, hiz, sinir.olcek * 0.5 * boy * dt,
          sinir, e.yukari, aktifBosSiniri(e), gozHizasiRef.current));
      }
      frame = requestAnimationFrame(tick);
    });
    return () => { cancelAnimationFrame(frame); keys.clear(); };
  }, [ucus]);

  // Entering or leaving full screen leaves the focus on its button; the walking keys need the canvas.
  useEffect(() => {
    const odakla = () => canvasRef.current?.focus();
    document.addEventListener('fullscreenchange', odakla);
    return () => document.removeEventListener('fullscreenchange', odakla);
  }, []);

  useEffect(() => {
    const e = egitimRef.current, ev = homeCameraRef.current;
    if (!tur || !e || !ev) return;
    const yol = cekimTuruRef.current === 'yol';
    const sure = yol ? TUR_YOL_MS : TUR_YAY_MS;
    const kamera = klipKameraYolu(e, ev, 'yok');
    // A walk starts in the middle of the recorded line, where the first view stands.
    const t0 = performance.now() - (yol ? sure / 4 : 0);
    let frame = requestAnimationFrame(function tick(now) {
      kamerayi(kamera((Math.max(0, now - t0) / sure) % 1));
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [tur]);

  function gorunumuSifirla() {
    heldKeys.current.clear();
    setTur(false);
    if (homeCameraRef.current) kamerayi(homeCameraRef.current);
  }

  function yukariyiDegistir() {
    const e = egitimRef.current;
    if (!e?.acilan?.yukariDegistir) return;
    setTur(false);
    e.acilan.yukariDegistir();
    homeCameraRef.current = e.pozlar[e.pozlar.length >> 1];
    kamerayi(homeCameraRef.current);
  }

  /**
   * Z1 — PAYLAŞIM KLİBİ: seçili deform zamanla açılıp kapanırken kamera çekim
   * yayında salınır; kareler tek tek (rAF'sız) çizilir, derecelendirilir,
   * vinyetlenir, imzalanır ve MP4'e kodlanır (`klipRender.ts`). Başı ve sonu
   * aynı kare: döngüde sıçramaz. Bitince / iptalde / hatada eğitilmiş durum
   * ve kullanıcının deform + fade ayarı geri yüklenir; künye panoya kopyalanır.
   */
  async function paylasimKlibi() {
    const e = egitimRef.current;
    const ev = homeCameraRef.current;
    if (!e || !ev || klipIlerleme !== null || bendBusy) return;
    const iptal = new AbortController();
    setTur(false);
    klipIptal.current = iptal;
    setKlipIlerleme(0);
    setBendBusy(true);
    const t0 = performance.now();
    try {
      const sonuc = await klipRenderEt(e, ev, {
        tur: deformChoice, kaydirici: bendStrength, fade: fadeOn, oran: klipOrani, sureSn: PAYLASIM_KLIP_SN,
      }, setKlipIlerleme, iptal.signal);
      const url = URL.createObjectURL(sonuc.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${dosya.name.replace(/\.[^.]+$/, '')}-${deformChoice}-${klipOrani.replace(':', 'x')}.${sonuc.kap}`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      const sure = Math.round((performance.now() - t0) / 1000);
      const kunye = kunyeMetni({
        surum: __APP_VERSION__,
        dosyaAdi: dosya.name,
        splats: metrik?.splats ?? acilanSayi,
        psnr: metrik?.psnrHold ?? null,
        gpu: onAyar?.gpu ?? null,
        sureSn: sureRef.current,
        yalnizOzne: subjectOnly,
      });
      const ozet = `paylaşım klibi indirildi (${PAYLASIM_KLIP_SN} sn, ${klipOrani}, ${sonuc.kap.toUpperCase()}, ${sure} sn'de render)`;
      try {
        await navigator.clipboard.writeText(kunye);
        sayRef.current(`${ozet} · künye panoya kopyalandı`);
      } catch {
        // Pano izni yoksa künye kaybolmasın: log şeridinde kalır.
        sayRef.current(`${ozet} · künye: ${kunye}`);
      }
    } catch (error) {
      if (iptal.signal.aborted) {
        sayRef.current('paylaşım klibi iptal edildi · sahne geri yüklendi');
      } else {
        const message = error instanceof Error ? error.message : String(error);
        setHata(`paylaşım klibi kaydedilemedi: ${message}`);
        sayRef.current(`paylaşım klibi HATA: ${message}`);
      }
    } finally {
      klipIptal.current = null;
      setKlipIlerleme(null);
      setBendBusy(false);
    }
  }

  async function plyIndir() {
    const e = egitimRef.current;
    if (!e || plyBusy) return;
    setPlyBusy(true);
    try {
      const url = URL.createObjectURL(await e.plyBlob());
      const a = document.createElement('a');
      a.href = url;
      a.download = `${dosya.name.replace(/\.[^.]+$/, '')}-3dgs.ply`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      sayRef.current('3DGS .ply indirildi');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setHata(`PLY dışa aktarılamadı: ${message}`);
      sayRef.current(`3DGS PLY HATA: ${message}`);
    } finally {
      setPlyBusy(false);
    }
  }

  function devamEt() {
    const e = egitimRef.current;
    if (!e) return;
    try {
      const target = e.devamEt();
      // devamEt ölü splat'ları başka yere taşıyabiliyor: eski indeksler ve
      // geri alma jetonları geçersiz. Araç kapatılır, açılınca taze okur.
      temizleKaynakRef.current?.birak?.();
      temizleKaynakRef.current = null;
      setTemizleAcik(false);
      setBendStrength(0);
      setFadeOn(false);
      setDiskAcik(false);
      setTur(false);
      const ev = homeCameraRef.current;
      if (ev) e.boyutla(ev.w, ev.h); // back to the small training picture
      hedefIterRef.current = target;
      setGpu((current) => current ? { ...current, iter: target } : current);
      setBitti(false);
      setHata(null);
      setAsama(`eğitim sürüyor · hedef ${target} iterasyon`);
      sayRef.current(`3D eğitim aynı sahnede sürdürüldü · hedef ${target} iterasyon · kalite sonucu test PSNR ile izlenir`);
    } catch (error) {
      setHata(error instanceof Error ? error.message : String(error));
    }
  }

  /** One effect write at a time; `kaydet` updates the controls once the scene really changed. */
  async function etkiUygula(yaz: (e: Egitim) => Promise<void>, kaydet: () => void) {
    const e = egitimRef.current;
    if (!e || bendBusy) return;
    setBendBusy(true);
    const slow = window.setTimeout(() => setBendSlow(true), 400);
    try {
      await yaz(e);
      kaydet();
      setHata(null);
    } catch (error) {
      setHata(error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(slow);
      setBendSlow(false);
      setBendBusy(false);
    }
  }

  const applyBend = (strength: number, direction: DeformChoice) => etkiUygula(
    (e) => e.deform(deformAyari(direction, strength)),
    () => { setBendStrength(direction === 'yok' ? 0 : strength); setDeformChoice(direction); },
  );
  const applyFade = (enabled: boolean) => etkiUygula((e) => e.fade(enabled), () => setFadeOn(enabled));
  const applyDisk = (enabled: boolean, size: number) => etkiUygula(
    (e) => e.disk(enabled ? size : 0, setBulutOrani).finally(() => setBulutOrani(null)),
    () => { setDiskAcik(enabled); setDiskBoyu(size); },
  );
  /** The scene knows how it was filmed, so `disk` makes a real point cloud. */
  const bulutVar = !egitimRef.current?.acilan?.yukariDegistir;

  const yuzde = metrik && gpu ? Math.min(100, (metrik.iter / gpu.iter) * 100) : 0;
  const gpuHint = gpu ? egitimGpuHint(gpu.ad, gpu.entegre, navigator.userAgent) : null;

  if (!started) return (
    <div className="sahne-cizimi" style={{ ...kaplama, display: 'grid', placeItems: 'center', gridTemplateRows: 'minmax(0, 1fr)' }}>
      <div style={onAyarlama}>
        <strong>3D eğit</strong>
        <p>{dosya.name}</p>
        {/* Z2 — CİHAZ ÖN KONTROLÜ: ne olacağı baştan söylenir. */}
        <div style={onKontrolKutusu(onKontrol?.calisir !== false)}>
          <div>{onKontrol ? onKontrol.baslik : 'cihaz kontrol ediliyor…'}</div>
          {onAyar && (
            <div style={{ color: '#8ab', marginTop: 4 }}>{ayarOzeti(onAyar)}</div>
          )}
          {onKontrol && onKontrol.adimlar.length > 0 && (
            <ol style={{ margin: '8px 0 0', paddingLeft: 16, color: '#c8c8d4', lineHeight: 1.5 }}>
              {onKontrol.adimlar.map((adim) => (
                <li key={adim}>{adim}</li>
              ))}
            </ol>
          )}
        </div>
        {/* ÇEKİM NOTLARI — klibin kendisi hakkında. Not yoksa HİÇBİR ŞEY
            çizilmez (yetenekGorunum ile aynı kural). Engellemez: "başlat"
            düğmesi yalnız cihaz yetmiyorsa kapanır. */}
        {cekimNot.map((n) => (
          <div key={n.baslik} style={cekimNotKutusu}>
            <div style={{ fontWeight: 600 }}>{n.baslik}</div>
            <div style={{ marginTop: 4, lineHeight: 1.5 }}>{n.sebep}</div>
            <div style={{ marginTop: 4, lineHeight: 1.5, color: '#c8c8d4' }}>{n.eylem}</div>
          </div>
        ))}
        <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input type="checkbox" checked={subjectOnly} onChange={(event) => setSubjectOnly(event.target.checked)} />
          Yalnız özneyi eğit (deneysel)
        </label>
        <p style={{ color: '#aaa', lineHeight: 1.5 }}>
          Bu seçenek her seçilen kareye IS-Net maskesi uygular; hazırlık süresi artar.
          Nesne videolarında arka planı azaltabilir, kalite artışı henüz ölçülmedi.
        </p>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input type="checkbox" checked={gezilebilir} onChange={(event) => setGezilebilir(event.target.checked)} />
          Derinlikle gezilebilir alanı çıkar (deneysel)
        </label>
        <p style={{ color: '#aaa', lineHeight: 1.5 }}>
          Çoklu karelerden doğrulanan boşluğu kullanır; derinlik hazırlığı ek süre alır.
          Görülmeyen yüzeyleri oluşturmaz.
        </p>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button style={dugme} onClick={onKapat}>kapat</button>
          <button
            style={{ ...dugme, opacity: onKontrol?.calisir === false ? 0.5 : 1 }}
            disabled={onKontrol?.calisir === false}
            title={onKontrol?.calisir === false ? 'WebGPU olmadan eğitim başlatılamaz' : 'eğitimi başlat'}
            onClick={() => setStarted(true)}
          >
            eğitimi başlat
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="sahne-cizimi egitim-sahnesi" style={kaplama}>
      <canvas
        ref={canvasRef}
        width={960}
        height={540}
        tabIndex={0}
        style={{ width: '100%', height: '100%', objectFit: 'contain', cursor: 'grab', touchAction: 'none' }}
        onKeyDown={(ev) => {
          if (!ucus || ev.ctrlKey || ev.metaKey || ev.altKey) return;
          heldKeys.current.add(ev.code);
          if (/^Key[WASDQE]$/.test(ev.code)) ev.preventDefault();
        }}
        onKeyUp={(ev) => { heldKeys.current.delete(ev.code); }}
        onBlur={() => heldKeys.current.clear()}
        onPointerDown={(ev) => {
          if (ev.button !== 0) return;
          ev.currentTarget.focus();
          surukle.current = { x: ev.clientX, y: ev.clientY };
          ev.currentTarget.setPointerCapture(ev.pointerId);
        }}
        onPointerMove={(ev) => {
          const s = surukle.current;
          if (!s) return;
          dondur(-(ev.clientX - s.x) * (Math.PI / 1000), -(ev.clientY - s.y) * (Math.PI / 1000));
          surukle.current = { x: ev.clientX, y: ev.clientY };
        }}
        onPointerUp={() => { surukle.current = null; }}
        onPointerCancel={() => { surukle.current = null; }}
        onLostPointerCapture={() => { surukle.current = null; }}
      />
      <div style={serit}>
        <span style={seritDurum}>
          {hata
            ? <b style={{ color: '#e66' }}>HATA: {hata}</b>
            : bitti
              ? `${dosyadan
                ? `${acilanSayi?.toLocaleString('tr-TR')} Gaussian`
                : `bitti · ${metrik?.splats.toLocaleString('tr-TR')} Gaussian · test ${subjectOnly ? 'özne ' : ''}PSNR ${metrik?.psnrHold?.toFixed(1) ?? '?'}`} · ${ucus ? 'WASD gez · Q/E alçal/yüksel · Shift hızlı · sürükle = bak' : 'sürükle = döndür'}`
              : metrik
                ? `eğitim ${metrik.iter}/${gpu?.iter} · ${metrik.itersPerSec} iter/sn · ${metrik.splats.toLocaleString('tr-TR')} Gaussian`
                : asama}
        </span>
        {gezinmeNotu && <span role="status" style={{ color: '#9ab', maxWidth: 420 }}>{gezinmeNotu}</span>}
        {kaliteNot.map((n) => (
          <span key={n.baslik} role="status" title={`${n.sebep} ${n.eylem}`} style={{ color: '#d9b36c', maxWidth: 420 }}>
            {n.baslik}: {n.eylem}
          </span>
        ))}
        <button
          style={dugme}
          aria-pressed={ucus}
          title={bosSiniriRef.current ? 'Deneysel boş alan sınırı içinde WASD gezinme'
            : gezilebilir ? 'Serbest gezinme için güvenilir boş alan hazır değil; yörünge modu kullanılabilir'
              : 'W A S D ile yürü, sürükleyerek etrafa bak; çekimin gezdiği alanın çevresinde kalırsın'}
          disabled={!ucus && gezilebilir && !bosSiniriRef.current}
          onClick={() => {
            if (!ucus && gezilebilir && !bosSiniriRef.current) return;
            setTur(false);
            setUcus((on) => !on); canvasRef.current?.focus();
          }}
        >
          {ucus ? 'yörüngeye dön' : 'serbest gezin (WASD)'}
        </button>
        {ucus && (
          <label style={kutuEtiketi} title="Açıkken yürürken yerden yüksekliğin korunur; aşağı bakarken ya da eğimli yolda yere batmazsın. Q/E yine alçaltır, yükseltir">
            <input
              type="checkbox" style={onayKutusu} checked={gozHizasi}
              onChange={(event) => { setGozHizasi(event.target.checked); canvasRef.current?.focus(); }}
            />
            göz hizası
          </label>
        )}
        {bitti && (
          <button
            style={dugme} aria-pressed={tur} disabled={klipIlerleme !== null}
            title="Kamera çekim yolunda kendi kendine gezer; sürükleyince ya da yürüyünce durur"
            onClick={() => setTur((on) => !on)}
          >
            {tur ? 'turu durdur' : 'turu oynat'}
          </button>
        )}
        <button style={dugme} onClick={gorunumuSifirla}>görünümü sıfırla</button>
        {bitti && egitimRef.current?.acilan?.yukariDegistir && (
          <button style={dugme} title="Sahne yan ya da baş aşağı duruyorsa bas; sıradaki yönü dener" onClick={yukariyiDegistir}>
            yukarı yönünü değiştir
          </button>
        )}
        {bitti && !dosyadan && (
          <button style={dugme} disabled={bendBusy} onClick={devamEt} title="Aynı sahnede 4.000 iterasyon daha; kalite etkisi videoya göre değişir">
            sürdür +4.000 (deneysel)
          </button>
        )}
        {bitti && (
          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }} title="Eğitim tamamlandıktan sonra uygulanır; sıfır eğitilmiş geometriyi tam olarak geri yükler">
            Deform (deneysel)
            <select
              style={secim}
              aria-label="Deform türü: yok, bükme ekseni, kubbe veya gürültü"
              value={deformChoice}
              disabled={bendBusy || plyBusy}
              onChange={(event) => void applyBend(bendStrength, event.target.value as DeformChoice)}
            >
              <option value="yok">yok</option>
              <option value="yana">yana</option>
              <option value="yukari">yukarı/aşağı</option>
              <option value="kubbe">kubbe (küçük gezegen)</option>
              <option value="gurultu">gürültü (canlı yüzey)</option>
            </select>
            <input
              type="range" min="-1" max="1" step="0.05"
              aria-label="Deform gücü"
              value={bendStrength}
              disabled={bendBusy || plyBusy || deformChoice === 'yok'}
              onChange={(event) => void applyBend(Number(event.target.value), deformChoice)}
            />
            <span style={{ minWidth: 72 }}>{bendSlow && bulutOrani === null ? 'uygulanıyor…' : deformGostergesi(deformChoice, bendStrength)}</span>
          </label>
        )}
        {bitti && (
          <label
            style={{ display: 'flex', alignItems: 'center', gap: 4, minHeight: 32 }}
            title="Bükme ile aynı özne bölgesinin dışında, uzaklıkla birlikte saydamlaşır"
          >
            <input
              type="checkbox"
              style={{ width: 18, height: 18 }}
              aria-label="Arka plan saydamlaşması"
              checked={fadeOn}
              disabled={bendBusy || plyBusy}
              onChange={(event) => void applyFade(event.target.checked)}
            />
            {bendSlow && bulutOrani === null ? 'uygulanıyor…' : 'arka plan saydamlaşması'}
          </label>
        )}
        {bitti && (
          <label
            style={kutuEtiketi}
            title={bulutVar
              ? 'Sahneyi yoğun, dolu noktalarla çizer ve yürüme alanını genişletir; ilk açılışta hazırlanması sürer. Çekilmeyen yerler boş kalır, .ply dosyası değişmez'
              : 'Sahneyi yumuşak Gaussian yerine dolu, yuvarlak disklerle çizer; .ply dosyasını değiştirmez'}
          >
            <input
              type="checkbox" style={onayKutusu} checked={diskAcik} disabled={bendBusy || plyBusy || temizleAcik}
              onChange={(event) => void applyDisk(event.target.checked, diskBoyu)}
            />
            {bulutOrani !== null ? `nokta bulutu hazırlanıyor %${Math.round(bulutOrani * 100)}` : bulutVar ? 'nokta bulutu' : 'diskler'}
          </label>
        )}
        {bitti && diskAcik && (
          <input
            type="range" min="0.4" max="2.5" step="0.1" aria-label="Disk boyu"
            value={diskBoyu} disabled={bendBusy || plyBusy}
            onChange={(event) => void applyDisk(true, Number(event.target.value))}
          />
        )}
        {bitti && (
          <select
            style={secim}
            aria-label="Klip en-boy oranı"
            value={klipOrani}
            disabled={klipIlerleme !== null}
            onChange={(event) => setKlipOrani(event.target.value as KlipOrani)}
          >
            <option value="16:9">16:9</option>
            <option value="9:16">9:16 (dikey)</option>
          </select>
        )}
        {bitti && (klipIlerleme !== null ? (
          <button style={dugmeBuyuk} title="klip render'ını durdur; sahne geri yüklenir" onClick={() => klipIptal.current?.abort()}>
            {`iptal · klip %${Math.round(klipIlerleme * 100)}`}
          </button>
        ) : (
          <button
            style={dugmeBuyuk}
            disabled={bendBusy || plyBusy}
            title={`Seçili deform ${PAYLASIM_KLIP_SN} sn içinde açılıp kapanır, kamera salınır; renk derecelendirmeli, vinyetli, imzalı MP4 kare kare render edilir, künye panoya kopyalanır`}
            onClick={paylasimKlibi}
          >
            ⤓ paylaşım klibi
          </button>
        ))}
        {/* TEMİZLEME — .ply'nin ÖNÜNDE: floater'lar çıktı alınmadan ayıklanır.
            Yalnız eğitim bittikten sonra; oturum bir işlem sürerken ikinci
            çağrıyı reddediyor, o yüzden deform/klip/PLY sırasında kapalı. */}
        {bitti && (
          <button
            style={dugmeBuyuk}
            aria-pressed={temizleAcik}
            disabled={bendBusy || plyBusy || klipIlerleme !== null}
            title="floater ve arka plan artığını elle seç, sil (geri alınabilir); sonra .ply al"
            onClick={async () => {
              const e = egitimRef.current;
              if (!e) return;
              // Cleaning picks Gaussians, which the point cloud does not show; it is made again afterwards.
              if (!temizleAcik && diskAcik) await applyDisk(false, diskBoyu);
              if (!temizleAcik && !temizleKaynakRef.current) temizleKaynakRef.current = egitimKaynagi(e);
              setTemizleAcik((v) => !v);
            }}
          >
            ⌫ temizle
          </button>
        )}
        {bitti && <button style={dugme} disabled={plyBusy || bendBusy} onClick={plyIndir}>{plyBusy ? 'PLY hazırlanıyor…' : '.ply indir'}</button>}
        {/* Z2 — KURTARMA YOLU: hata sonrası tek yol "kapat" idi; kullanıcı
            videoyu yeniden seçmek zorunda kalıyordu. Şimdi aynı dosyayla ön
            ayara dönülür (oturum kapatılır, GPU serbest bırakılır). */}
        {hata && !dosyadan && (
          <button
            style={dugme}
            title="aynı videoyla ön ayar ekranına dön ve yeniden dene"
            onClick={() => {
              egitimRef.current?.kapat();
              egitimRef.current = null;
              setHata(null);
              setMetrik(null);
              setBitti(false);
              setBendStrength(0);
              setFadeOn(false);
              setDiskAcik(false);
              setAsama('başlıyor');
              setStarted(false);
            }}
          >
            tekrar dene
          </button>
        )}
        <button style={dugme} onClick={onKapat}>kapat</button>
        {ek}
      </div>
      {/* The canvas stays black until the first picture; say in the middle what is going on. */}
      {!metrik && !bitti && (
        <div className="egitim-bekleme" role="status" style={bekleme}>
          <strong style={{ fontSize: 16 }}>
            {hata ? '3D sahne açılamadı' : dosyadan ? '3D sahne açılıyor' : '3D sahne hazırlanıyor'}
          </strong>
          <span style={hata ? { color: '#e66' } : undefined}>{hata ?? asama}</span>
          {!hata && !dosyadan && (
            <span style={{ color: '#aaa' }}>
              Önce kareler seçilir, sonra kameranın yolu çözülür. İlk görüntü birkaç dakika sürebilir; bu sekmeyi açık bırak.
            </span>
          )}
        </div>
      )}
      {ucus && (
        <div className="yalniz-dokunma" style={dokunmaYastigi}>
          {DOKUNMA_TUSLARI.map(([ok, tus, ad]) => (
            <button
              key={tus}
              aria-label={ad}
              style={{ ...dugme, ...(tus === 'KeyW' ? { gridColumn: 2 } : { gridRow: 2 }), fontSize: 18, padding: 0, touchAction: 'none', userSelect: 'none' }}
              onPointerDown={(ev) => { ev.currentTarget.setPointerCapture(ev.pointerId); heldKeys.current.add(tus); }}
              onLostPointerCapture={() => heldKeys.current.delete(tus)}
              onMouseDown={(ev) => ev.preventDefault() /* the canvas keeps the focus; losing it releases every key */}
              onContextMenu={(ev) => ev.preventDefault()}
            >
              {ok}
            </button>
          ))}
        </div>
      )}
      {temizleAcik && temizleKaynakRef.current && (
        <SplatTemizleme
          kaynak={temizleKaynakRef.current}
          say={sayRef.current}
          onKapat={() => setTemizleAcik(false)}
        />
      )}
      {!bitti && !hata && <div style={{ ...cubuk, width: `${yuzde}%` }} />}
      {klipIlerleme !== null && <div role="progressbar" aria-label="Klip render ilerlemesi" aria-valuenow={Math.round(klipIlerleme * 100)} style={{ ...cubuk, transition: 'none', width: `${klipIlerleme * 100}%` }} />}
      {/* Z2 — SEÇİLEN GPU VE AYAR KATMANI her cihazda görünür. Eskiden yalnız
          Intel iGPU'ya özel ipucu vardı; başka bir GPU'da kullanıcı hangi
          ayarla koştuğunu hiç öğrenmiyordu. */}
      {(onAyar || gpuHint) && (
        <div role="status" style={{ ...serit, top: 0, bottom: 'auto', color: gpuHint ? '#db6' : '#89a', padding: '8px', display: 'grid', gap: 4 }}>
          {onAyar && <span>{ayarOzeti(onAyar)}</span>}
          {gpuHint && <span>{gpuHint}</span>}
        </div>
      )}
    </div>
  );
}

const kaplama: CSSProperties = { position: 'absolute', inset: 0, background: '#000', zIndex: 5 };
function onKontrolKutusu(calisir: boolean): CSSProperties {
  return {
    padding: '8px 8px',
    borderRadius: 3,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: calisir ? kenarDurum.bilgi : kenarDurum.uyari,
    background: calisir ? '#12161c' : '#17130a',
    color: calisir ? '#c8c8d4' : '#f0b429',
    fontSize: 12,
  };
}

/** Not kutusu: uyarı rengi değil BİLGİ rengi — bu bir hata değil, bir gözlem. */
const cekimNotKutusu: CSSProperties = {
  padding: '8px 8px',
  borderRadius: 3,
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: kenarDurum.bilgi,
  background: '#12161c',
  color: '#8ab',
  fontSize: 12,
};

const onAyarlama: CSSProperties = {
  width: 'min(480px, calc(100% - 32px))', padding: 24, border: '1px solid #333',
  borderRadius: 8, background: '#15151d', color: '#c8c8d4', fontSize: 13,
  // On a low screen the start button would end up outside the window: scroll inside the box instead.
  boxSizing: 'border-box', maxHeight: 'calc(100% - 16px)', overflowY: 'auto',
};
const bekleme: CSSProperties = {
  position: 'absolute', left: '50%', top: '45%', transform: 'translate(-50%, -50%)', pointerEvents: 'none',
  width: 'min(440px, calc(100% - 32px))', boxSizing: 'border-box', padding: 16, display: 'grid', gap: 8,
  textAlign: 'center', lineHeight: 1.5, fontSize: 13, color: '#c8c8d4', background: 'rgba(0,0,0,0.7)',
};
const serit: CSSProperties = {
  // `flexWrap` YOKTU: ~800 px genişlikte durum metni (flex: 1) alanı yiyor,
  // kalan düğmeler şeridin SAĞINDAN TAŞIP kadraj dışında kalıyordu — klip ve
  // .ply düğmeleri hiç tıklanamıyordu. Sarma açıldı; sığmayan düğme alt
  // satıra iner, hiçbiri kaybolmaz.
  position: 'absolute', left: 0, right: 0, bottom: 0, display: 'flex',
  flexWrap: 'wrap', gap: 8, rowGap: 4, alignItems: 'center',
  padding: '8px 8px', background: 'rgba(0,0,0,0.7)', color: '#c8c8d4', fontSize: 12,
  // Çok dar pencerede şerit tuvalin yarısını kaplamasın; taşarsa kendi içinde
  // kaydırılır (düğme gizlemekten iyidir).
  maxHeight: '55%', overflowY: 'auto', boxSizing: 'border-box',
};
/** Durum metni: geniş pencerede büyür, dar pencerede KENDİ satırına iner. */
const seritDurum: CSSProperties = { flex: '1 1 240px', minWidth: 0 };
const cubuk: CSSProperties = { position: 'absolute', left: 0, bottom: 0, height: 2, background: '#6af', transition: 'width 0.5s' };
const dugme: CSSProperties = {
  fontFamily: 'inherit', fontSize: 12, padding: '4px 8px', background: '#1a1a22', color: '#c8c8d4',
  border: '1px solid #333', borderRadius: 3, cursor: 'pointer',
};
// docs/tasarim-kurallari.md: dokunma hedefleri >= 32 px (Fitts yasası).
const dugmeBuyuk: CSSProperties = { ...dugme, minHeight: 32 };
const kutuEtiketi: CSSProperties = { display: 'flex', alignItems: 'center', gap: 4, minHeight: 32 };
const onayKutusu: CSSProperties = { width: 18, height: 18 };
/** Below the device line at the top, above the strip; 48 px targets. Hidden without a touch screen (index.css). */
const dokunmaYastigi: CSSProperties = {
  position: 'absolute', left: 8, top: 56, gap: 4,
  gridTemplateColumns: 'repeat(3, 48px)', gridAutoRows: 48,
};
const secim: CSSProperties = {
  fontFamily: 'inherit', fontSize: 12, height: 32, minHeight: 32, padding: '0 8px',
  background: '#1a1a22', color: '#c8c8d4', border: '1px solid #333', borderRadius: 3, cursor: 'pointer',
};
