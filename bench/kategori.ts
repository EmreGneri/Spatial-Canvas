// KATEGORİ ÖLÇÜM SAYFASI — `scripts/olc-kategori.mjs` sürer. Her fotoğraf için uygulamanın
// fotoğraf yolundaki sinyalleri (özne maskesi + karar, yüz noktaları, 128² kenar ölçümü) toplar.
// Sınıflandırma Node tarafında yapılır: eşik denemesi tarayıcıyı yeniden koşturmasın.
// Çıktı: `window.__kategori = [{ url, sinyal }]`, hata: `window.__kategoriHata`.
import { segmentForeground } from '../src/engine/reconstruction/segmentation.ts';
import { yuzNoktalari } from '../src/engine/vision/yuzTespit.ts';
import { maskeKarariniVer } from '../src/ui/maskeKarari.ts';
import { categorySignals, faceHeightFraction, headCropFace } from '../src/ui/category.ts';

declare global {
  interface Window {
    __kategoriBaslat?: (urls: string[]) => void;
    __kategori?: unknown[];
    __kategoriHata?: string;
  }
}

const logEl = document.getElementById('log')!;
const log = (s: string) => { logEl.textContent += `\n${s}`; console.log(`[kategori] ${s}`); };

function yukle(url: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => rej(new Error(`yüklenemedi: ${url}`));
    im.src = url;
  });
}

window.__kategoriBaslat = async (urls) => {
  try {
    const sonuc = [];
    for (const url of urls) {
      const im = await yukle(url);
      const seg = await segmentForeground(im, 'webgpu', 'foto');
      const { karar, oran, tekParca } = maskeKarariniVer(seg.mask, seg.width, seg.height);
      const mask = { data: seg.mask, width: seg.width, height: seg.height };
      const accepted = karar.tip === 'kullan';
      const yuz = await yuzNoktalari(im);
      // App ile aynı sıra: tüm kare → (yüz yoksa ve maske kabul edildiyse) baş kırpığı.
      const kirpikYuz = !yuz && accepted ? await headCropFace(im, mask, yuzNoktalari) : null;
      const kirpik = kirpikYuz && faceHeightFraction(kirpikYuz.noktalar);
      const sinyal = categorySignals(im, {
        mask, maskCoverage: oran, maskMainComponent: tekParca, maskAccepted: accepted,
        faceHeight: yuz ? faceHeightFraction(yuz.noktalar) : kirpik,
      });
      sonuc.push({ url, model: seg.model, sinyal, yuzKaynagi: yuz ? 'kare' : kirpik !== null ? 'kirpik' : null });
      log(`${url.split('/').slice(-2).join('/')} · ${seg.model} · yüz ${yuz ? 'kare' : kirpik !== null ? 'kırpık' : 'yok'}`);
    }
    window.__kategori = sonuc;
  } catch (e) {
    window.__kategoriHata = e instanceof Error ? `${e.message}\n${e.stack}` : String(e);
  }
};
log('hazır');
