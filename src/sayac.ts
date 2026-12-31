/**
 * Anonim kullanım sayacı: "video yüklendi", "MP4 alındı" gibi bir ad gönderir, sunucu o adın
 * günlük sayısını bir artırır (`api/sayac.js`). Dosya, dosya adı, kimlik ya da çerez gönderilmez.
 *
 * `sayacAc` yalnız yayındaki uygulamadan çağrılır; geliştirme sunucusu, gömme (embed) ve
 * ölçüm sayfaları sayılmaz. `/app?sayma=0` bu tarayıcıyı saymaz (`?sayma=1` geri açar).
 */
export type SayacGiris = 'ornek' | 'foto' | 'video' | 'kamera' | 'sahne' | 'egitim';

let acik = false;
let giris: SayacGiris = 'ornek'; // açılıştaki örnek sahne
let ciktiAlindi = false;

function gonder(ad: string): void {
  if (!acik) return;
  // Sayaç hiçbir zaman uygulamayı bozmaz: engellenirse ya da çevrimdışıysa sessizce geçilir.
  fetch('/api/sayac', { method: 'POST', body: ad, keepalive: true }).catch(() => {});
}

export function sayacAc(): void {
  try {
    const sayma = new URLSearchParams(location.search).get('sayma');
    if (sayma) localStorage.setItem('sayma', sayma);
    if (localStorage.getItem('sayma') === '0') return;
  } catch { /* depolama kapalı tarayıcı: yine de sayılır */ }
  acik = true;
  gonder('uygulama');
}

export function sayacGiris(ad: SayacGiris): void {
  giris = ad;
  gonder(`giris ${ad}`);
}

/** Dosya adının yalnız uzantısı kullanılır. Ayar dosyası (.json) çıktı sayılmaz. */
export function sayacCikti(dosyaAdi: string): void {
  const uzanti = /\.(png|webm|mp4|ply)$/.exec(dosyaAdi)?.[1];
  if (!acik || !uzanti) return;
  gonder(`cikti ${giris} ${uzanti}`);
  if (!ciktiAlindi) gonder('ciktili-ziyaret');
  ciktiAlindi = true;
}
