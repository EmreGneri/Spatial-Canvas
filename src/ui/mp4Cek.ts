/**
 * KARE KARE KLİP — fotoğraf ve video. Ekran kaydı değildir: canlı döngü durur, her kare kendi kamerası,
 * videoda ayrıca kendi derinliği ve maskesiyle çizilip kodlanır. Bilgisayar ne kadar yavaş olursa olsun
 * dosya takılmaz ve derinlik görüntünün gerisinde kalmaz; yalnız çekim uzun sürer.
 */
import type { Engine } from '../engine';
import { MOVE_SECONDS, type CameraMove } from '../engine/cameraMove.ts';
import { measureOutput } from '../engine/photoMeasurement.ts';
import { kadrajYolu, kesmeMi, OLCUM_HZ, parmakIzi, yatayOrtanca, type KisiYeri } from './klipKadraj.ts';
import { KLIP_FPS, kareSayisi, klipBoyutu, klipDosyasi, type KlipOrani } from './klipKodla.ts';

/** Yüklenen videonun klibe açtığı kapı (App). `bitir` her durumda çağrılır. */
export interface KlipVideosu {
  dosya: File;
  /** Ekrandaki karenin medya zamanı: klip buradan başlar. */
  an: number;
  /** Bu resmin derinliğini, maskesini ve yüzünü motora verir. */
  kare(resim: HTMLCanvasElement, an: number): Promise<void>;
  /** Bu küçük resimde kişi nerede: yalnız yanları kesilen klipte, çekimden önce sorulur. */
  yer(resim: HTMLCanvasElement): Promise<KisiYeri>;
  bitir(): void;
}

export interface Mp4Secimi {
  hareket: CameraMove | null;
  oran: KlipOrani;
  sureSn: number;
  imza: boolean;
  /** Video: yarısı ileri, yarısı geri oynar; son kare ilk kareye bağlanır. */
  geriSar: boolean;
  video: KlipVideosu | null;
}

/**
 * Her klip karesinin videodaki zamanı. Video istenen süreden kısaysa klip kısalır; sona yakın
 * başlatılırsa başlangıç geri çekilir. İleri-geri sarmada yarı süre kadar görüntü iki kez geçer.
 */
export function klipZamanlari(an: number, ilk: number, son: number, sureSn: number, geriSar: boolean, fps = KLIP_FPS): number[] {
  const uzun = Math.min(geriSar ? sureSn / 2 : sureSn, son - ilk);
  const bas = Math.min(Math.max(an, ilk), son - uzun);
  const n = Math.max(1, kareSayisi(geriSar ? 2 * uzun : uzun, fps));
  return Array.from({ length: n }, (_, i) => bas + uzun * (geriSar ? 1 - Math.abs(1 - 2 * i / n) : i / n));
}

/** Klipte kamera hareketi kaç kez oynar. Tam sayı: son kare ilk kareye bağlanır. */
export function hareketTuru(kare: number, fps = KLIP_FPS): number {
  return Math.max(1, Math.round(kare / fps / MOVE_SECONDS));
}

/**
 * Zamanları çözme sırasına böler: ileri giden bölüm tek parça, geri giden bölüm kısa parçalar. Çözücü
 * geriye her adımda anahtar kareden başlar; parça ileri çözülüp ters verilince bu bedel parça başına bir kez ödenir.
 */
export function cozmeParcalari(zamanlar: readonly number[], geriBoy = 8): { zamanlar: number[]; ters: boolean }[] {
  const parcalar: { zamanlar: number[]; ters: boolean }[] = [];
  for (let i = 0; i < zamanlar.length;) {
    const ters = zamanlar[i + 1] < zamanlar[i];
    let j = i + 1;
    while (j < zamanlar.length && (zamanlar[j] < zamanlar[j - 1]) === ters && (!ters || j - i < geriBoy)) j++;
    const z = zamanlar.slice(i, j);
    parcalar.push({ zamanlar: ters ? z.reverse() : z, ters });
    i = j;
  }
  return parcalar;
}

interface Resim { canvas: HTMLCanvasElement; timestamp: number }

/** Geri sarılan yarının zamanları ileri giden yarınınkiyle aynıdır: yol bir kez ölçülür, dönüşte tersten okunur. */
export function geriDonus(zamanlar: readonly number[]): { ileri: number; sira: number[] } {
  const son = zamanlar.reduce((m, z, i) => (z > zamanlar[m] ? i : m), 0);
  return { ileri: son + 1, sira: zamanlar.map((_, i) => (i <= son ? i : zamanlar.length - i)) };
}

/** Çekimden önceki hızlı okuma: her karede kadrajın ortası (klipKadraj.ts). */
async function kadrajOku(
  resimler: AsyncIterable<Resim | null>, v: KlipVideosu, n: number, ilerleme: (oran: number) => void, signal?: AbortSignal,
): Promise<number[]> {
  const kucuk = document.createElement('canvas');
  kucuk.width = kucuk.height = 32;
  const ctx = kucuk.getContext('2d', { willReadFrequently: true })!;
  const yerler: (KisiYeri | null)[] = [], kesmeler: number[] = [], ara = Math.round(KLIP_FPS / OLCUM_HZ);
  let onceki: Float32Array | null = null, sonOlcum = -Infinity;
  for await (const r of resimler) {
    signal?.throwIfAborted();
    const i = yerler.length;
    let yer: KisiYeri | null = null;
    if (r) {
      ctx.drawImage(r.canvas, 0, 0, 32, 32);
      const iz = parmakIzi(ctx.getImageData(0, 0, 32, 32).data), kesme = !!onceki && kesmeMi(onceki, iz);
      onceki = iz;
      if (kesme) kesmeler.push(i);
      if (kesme || i - sonOlcum >= ara) { yer = await v.yer(r.canvas); sonOlcum = i; }
    }
    yerler.push(yer);
    ilerleme((i + 1) / n);
  }
  return kadrajYolu(yerler, kesmeler, KLIP_FPS);
}

async function videoResimleri(
  v: KlipVideosu, w: number, h: number, sureSn: number, geriSar: boolean, okuma: (oran: number) => void, signal?: AbortSignal,
) {
  // @ts-expect-error vendored JS, tip dosyası yok
  const mb = await import('../vendor/splat.js/vendor/mediabunny.min.mjs');
  const girdi = new mb.Input({ formats: mb.ALL_FORMATS, source: new mb.BlobSource(v.dosya) });
  try {
    const iz = await girdi.getPrimaryVideoTrack();
    if (!iz || !await iz.canDecode()) throw new Error('bu videonun kodeki kare kare çözülemiyor; WebM kaydını kullan');
    const zamanlar = klipZamanlari(v.an, await iz.getFirstTimestamp(), await iz.computeDuration(), sureSn, geriSar);
    // Çıktıdan yüksek resim taşınmaz (4K kare 33 MB). Havuz yok: geri sarılan parça birkaç resmi birden tutar.
    const dw = await iz.getDisplayWidth(), dh = await iz.getDisplayHeight();
    const gozu = new mb.CanvasSink(iz, { height: Math.min(h, dh) });
    let kadraj: number[] | null = null;
    if (dw * h > dh * w) {
      const { ileri, sira } = geriDonus(zamanlar);
      const kucuk = new mb.CanvasSink(iz, { height: Math.round(384 * Math.min(1, dh / dw)), poolSize: 1 });
      const yol = await kadrajOku(kucuk.canvasesAtTimestamps(zamanlar.slice(0, ileri)), v, ileri, okuma, signal);
      kadraj = sira.map((i) => yol[i]);
    }
    async function* resimler(): AsyncGenerator<Resim | null> {
      for (const parca of cozmeParcalari(zamanlar)) {
        const cozulen: AsyncIterable<Resim | null> = gozu.canvasesAtTimestamps(parca.zamanlar);
        if (!parca.ters) { yield* cozulen; continue; }
        const tut: (Resim | null)[] = [];
        for await (const r of cozulen) tut.push(r);
        yield* tut.reverse();
      }
    }
    const sira = resimler();
    return { n: zamanlar.length, kadraj, siradaki: async () => (await sira.next()).value as Resim | null | undefined,
      kapat: async () => { await sira.return(null).catch(() => undefined); girdi.dispose(); } };
  } catch (error) { girdi.dispose(); throw error; }
}

/** Ekran yenilensin, "vazgeç" işlensin. Zamanlayıcı değil: arka plandaki sekmede saniyede bire düşerdi. */
const nefes = () => new Promise<void>((r) => {
  const c = new MessageChannel();
  c.port1.onmessage = () => { c.port1.close(); r(); };
  c.port2.postMessage(0);
});

export function mp4Cek(
  engine: Engine, s: Mp4Secimi, ilerleme: (oran: number) => void, signal?: AbortSignal,
): Promise<{ blob: Blob; kap: 'mp4' | 'webm'; kareSayisi: number }> {
  return measureOutput('clip.offline', () => cek(engine, s, ilerleme, signal),
    { durationSec: s.sureSn, includesRenderAndEncoding: true });
}

async function cek(engine: Engine, s: Mp4Secimi, ilerleme: (oran: number) => void, signal?: AbortSignal) {
  const { w, h } = klipBoyutu(s.oran);
  let video: Awaited<ReturnType<typeof videoResimleri>> | null = null;
  let klip: ReturnType<Engine['startClip']> | null = null;
  try {
    const { imzaCiz } = await import('./imzaCiz');
    // Kadraj okuması çubuğun ilk onda biri.
    video = s.video && await videoResimleri(s.video, w, h, s.sureSn, s.geriSar, (p) => ilerleme(p / 10), signal);
    const okundu = video?.kadraj ? 0.1 : 0, maske = s.video ? null : engine.photoSubjectMask;
    const sabit = (maske && yatayOrtanca(maske.data, maske.width, maske.height)?.x) ?? 0.5;
    const n = video?.n ?? kareSayisi(s.sureSn), dt = 1 / KLIP_FPS, tur = hareketTuru(n);
    const k = klip = engine.startClip(w, h, s.hareket);
    const dosya = await klipDosyasi(w, h, async (ctx, ekle) => {
      // Fotoğraf: döngünün son iki saniyesi önden çizilir, kaydedilmez. İz efekti ve fareyle itilmiş
      // noktalar ilk kareye oturmuş gelir, dikiş görünmez.
      const on = video ? 0 : Math.min(n, 2 * KLIP_FPS);
      let sonAn = NaN;
      for (let i = -on; i < n; i++) {
        signal?.throwIfAborted();
        const resim = await video?.siradaki();
        // 24 karelik video 30'a çıkınca bazı resimler iki kez geçer; derinliği bir kez hesaplanır.
        if (resim && resim.timestamp !== sonAn) {
          await s.video!.kare(resim.canvas, resim.timestamp);
          sonAn = resim.timestamp;
        }
        const ciz = () => k.draw(tur * i / n, (i + on) * dt, dt, resim?.canvas, video?.kadraj?.[Math.max(0, i)] ?? sabit);
        if (video && i === 0) ciz(); // kristal bir önceki kareyi okur
        ctx.drawImage(ciz(), 0, 0);
        if (i >= 0) {
          if (s.imza) imzaCiz(ctx, w, h);
          await ekle(i);
          ilerleme(okundu + (1 - okundu) * (i + 1) / n);
        }
        await nefes();
      }
    });
    return { ...dosya, kareSayisi: n };
  } finally {
    klip?.end();
    s.video?.bitir();
    await video?.kapat();
  }
}
