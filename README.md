# spatial-canvas

Tarayıcıda çalışan mekânsal görsel motor. Fotoğraf yolu Depth Anything V2 Small ile derinlik ve stilize render üretir. Video için iki ayrı seçenek vardır: `video → 3B` keyframe füzyonundan hızlı bir surfel sahne kurar; `3D eğit` keskin karelerden SfM ve WebGPU ile gerçek 3D Gaussian Splatting eğitimi yapar. Eğitim sahnesi vendored `splat.js` rasterizer'ında görüntülenir ve `.ply` olarak indirilir. Ses/müzik girdisi yoktur.

## Durum

Ekrandaki **hızlı 3B harita** paneli, üstte yüklenen videodan bağımsız olarak
seçilen klipten yaklaşık surfel/splat sahnesi üretir; gerçek `3D eğit` yolunun
yerine geçmez. **Çevrimdışı değerlendirme** paneli `eval-out/report.json` ya da
elle yüklenen raporu gösterir. AbsRel, RMSE ve IoU değerleri raporun veri
kümesine aittir; yüklediğiniz videonun canlı kalite puanı değildir.

- **Güncel ürün ayrımı (2026-09-24):** `video → 3B` surfel önizleme,
  `3D eğit` gerçek 3DGS eğitimidir. İkinci yolun GPU'ya göre ayarları ve
  ölçülmüş koşuları [vendor kaydında](src/vendor/splat.js/VENDORED.md).
  Yayın öncesi açık işler [yol haritasında](docs/yol-haritasi.md).
- **3D eğitim seçenekleri:** `3D eğit` açılınca tam sahne varsayılandır.
  “Yalnız özneyi eğit” seçilirse seçilen her kareye IS-Net maskesi hazırlanır;
  hazırlık uzar. Az sayıdaki geçersiz maskeli kare atlanır; en az %70 ve
  en az 8 güvenilir kare kalmazsa açık hata verilir. Bu seçeneğin kalite kazancı
  henüz ölçülmedi. Intel entegre GPU saptanırsa Windows'ta tarayıcıyı
  “Yüksek performans”a alma adımları gösterilir. İlk 3.000 iterasyon bitince
  aynı sahnede 4.000 iterasyon sürdürme seçeneği deneysel olarak sunulur;
  SfM ve Gaussian tohumlama yeniden yapılmaz. Tek Intel iGPU / St George
  denemesinde ayrılmış kare PSNR'si 27,1 → 27,9 dB oldu (+397 sn); başka
  klip ve cihazlarda kazanç garantisi değildir.
- **Kayıtlı 3D sahne:** `3D sahne aç…` düğmesi (ya da sürükle-bırak) bir 3DGS `.ply` / `.splat` dosyasını açar; içinde
  WASD ile yürünür. Uygulamanın kendi `.ply` dosyası çekim yolunu da taşır; başka programın dosyasında yukarı yönü ve
  ilk görünüm tahmindir. Henüz tarayıcıda denenmedi.
- **Tur 2 / E3–E4 (Emre):** Tracker'ın optik akışı ve nesne tespiti Worker'a
  taşındı; Worker veya Web Locks olmayan tarayıcıda eski yol kullanılır. Aynı NYC klibinde
  FPS örnekleri: [E3 ölçümü](docs/benchmarks/E3-tracker.md). Eski
  [E4 raporu](docs/benchmarks/E4-brush.md) yalnız surfel önizlemenin kısmi
  ölçümüdür; yeni 3DGS yolu için Brush karşılaştırması tamamlanmadı.

- **Z1-Z3 (render katmanı — Zeynep, 2026-09-25):** üst başlık artık uygulamanın
  **sürümünü** gösterir (`package.json`'dan, elle güncellenmez). **Çıktı şeridi**
  tek yerde toplandı: süre görünür, kayıt geri sayımlı, kapatılabilir imza
  PNG/WebM'e girer. Eğitim bitince **paylaşım klibi** (8 sn, tam tur döner,
  künye panoya) — barındırma yapılmadığı için "tek link" yok, paylaşılabilir
  dosya + künye var. **Yetenek uyarısı** ve **eğitim ön kontrolü**: WebGPU
  yoksa eğitim düğmesi kapalı gelir, sebep ve tarayıcıya özel kurtarma adımları
  listelenir; seçilen GPU/ayar katmanı her cihazda görünür. **Mobil düzen**:
  375 px ekranda sayfa 810 → 375 px, yatay kaydırma bitti (gerçek telefon
  kabulü henüz yapılmadı). Detay: [CHANGELOG.md](CHANGELOG.md).
- **Viral sprint (render katmanı — Zeynep):** **tracker HUD overlay** (motor
  canvas'ının üstünde ayrı 2D canvas — köşe parantez kutuları, LOCK vurgusu,
  ID/koordinat etiketleri, sayaç bloğu; üstteki "tracker" düğmesi), **"canlı
  fotoğraf" paralaks sway** (mod satırındaki düğme + hız kolu, `setAutoSway`),
  **neon modu düzeltildi** (ekran siyahtı: kenar ölçeği gerçek
  derinlik verisine göre + kenarlar artık görüntü kontrastını da okuyor, yeni
  "doku kenarı" kolu — parlak piksel oranı %0 → %2.2) ve üst araç çubuğu tek görsel dile
  çekildi. İkisi de preset'e kaydolmaz (sprint kararı).
  Detay: [CHANGELOG.md](CHANGELOG.md).
- **Gün C (denetim turu):** solid modun iki kök hatası düzeltildi — kabuk mesh'i
  dikey ters kuruluyordu ve ön yüzün sarımı içe dönük olduğu için fotoğraf
  dokusu görünmeyen arka kapağa biniyor, ekranda düz gri kütle kalıyordu. 3D
  okunurluk: bakılı oklüzyon (renk grid'inin alpha kanalında, ek texture yok) +
  kabuk normalleri geometriden + spekülar vurgu + kabuk ızgarası 192. Video:
  netlik (defocus) ipucu, işaretli mikro rölyef, zamansal kararlı normalizasyon,
  hareket duyarlı harman. FPS: kimlik durumundaki post-pass'ler (bloom/feedback/
  chromatic — üçünün de varsayılanı kapalı) artık hiç çizilmiyor. "Maskeyi
  göster" düzeltildi. Detay: [CHANGELOG.md](CHANGELOG.md).

> **SÜRÜM KURALI — git'e AI izi ASLA gitmez.** Bu reponun uzak geçmişine
> (push'lanan her şeye) hiçbir AI/Claude/assistant/opencode atfı, `Co-authored-by:`
> veya imza satırı girmez. Kural detayı ve neden: [CHANGELOG.md "KURAL" bölümü](CHANGELOG.md).
> Commit mesajı yalnızca ne + neden; yazar alanı yalnızca insan (Emre / Zeynep).

- **Z (splat temizleme + mod kalitesi + AR + hata sınırı + eğitim grafiği):**
  sahne üstünde fırça/lasso/küre ile floater temizleme — HEM motorun
  GaussianBuffer'ında HEM 3D eğitim oturumunda (`gaussianlar`/`temizle`/
  `geriAl`; COLMAP kamerası ve `object-fit: contain` kadrajı `ui/gsKamera.ts`
  ile çevrilir), silme geri alınabilir ve eşik çizimin kendi kapısından okunur, altı render moduna ÖLÇÜLMÜŞ
  post-FX profili (`shaders/modKalite.ts` — konu kapsamı altı modda da arttı,
  kırpma %0), `navigator.xr` ile AR/VR hızlı önizleme (cihaza özel sebep ve yol;
  XR'da post-FX bypass, onboarding'de yazılı), beyaz ekran yerine sınıflandırılmış
  hata sınırı + kurtarma, eğitim sırasında PSNR/Gaussian çizgi grafiği. Yol
  boyunca iki hata düzeltildi: grain pass'inde lineer uzayda negatife düşen
  kontrast ve transport şeridini 432 px'e çıkaran flex çökmesi. Detay:
  [CHANGELOG.md](CHANGELOG.md).
- **Gün B (solid modu + mesh doğrulaması):** dördüncü render modu `solid` — depth grid'i kapalı z-kabuk mesh'e döner (fotoğraf-only), nokta bulutu yerine geometri çizilir; `Engine.setShellGeometry` + `buildShellMesh` (`reconstruction/mesh.ts`), su geçirmezlik yönlü kenar dengesiyle doğrulanır (`scripts/verify-mesh.mjs`, `npm run verify` zincirinde). Detay: [CHANGELOG.md](CHANGELOG.md).
- **Gün A (görüntü kalitesi):** ACES tonemapping + exposure (sağ panel "Look"), bloom (feedback düğümüyle birlikte kapanır), FXAA (parametresiz, zincirin başında), üç modda da sis (uFogDensity/uFogColor — global look köprüsünden). Output graf düğümü global look kollarını taşır (eski preset'ler uyumlu). Detay: [CHANGELOG.md](CHANGELOG.md).
- **Gün 8 (mod takası tek kapıya):** ModeSelector, ControlPanel ve graf editörünün renderer düğümü aynı `changeMode` kapısına düşer; takas artık graf renderer düğümünün `params.mode`'unu da günceller (`Engine.selectRenderMode`) — üç kol da birbirinin değişikliğini görür, editörde neon da var. Detay: [CHANGELOG.md](CHANGELOG.md).
- **Gün 7 (post-pass zinciri tamamlandı):** feedback birikimi + chromatic aberration pass'leri composer'a bağlandı — sağ panelde Feedback/Chromatic slider bölümleri canlı, `feedback` graf düğümü üç pass'ı birden (feedback → chromatic → grain) açıp kapatıyor; preset şeması parametreleri düğümde saklıyor (eski preset'ler uyumlu). Detay: [CHANGELOG.md](CHANGELOG.md).
- **Gün 6 (export + embed + video 3D + ışık):** PNG/WebM export, `<spatial-canvas>` embed (lazy depth, WebGL fallback), preset dosya indir/yükle, luminance yükseltme (Sobel + merkez vurgu), home blend + grab (video akıcılığı), otomatik DPR, nesne ayırma kenar düzeltmesi, point cloud'a yüzey normalleri + ışık + fresnel. Detay: [CHANGELOG.md](CHANGELOG.md).
- **Gün 1 (veri katmanı):** tamamlandı — depth pipeline, R32F depth texture, 384×384 position texture, pass zinciri seam'i, mimari sözleşme.
- **Gün 1 (render katmanı):** tamamlandı — grain/vignette pass'i renk grading ile genişletildi, canlı slider paneli.
- **Gün 2 (veri katmanı):** depth → 3D point cloud (konumlar shader'da `positionTexture`'dan okunur), perspektif kamera + OrbitControls, sürükle-bırak görsel/video, canlı kamera (luminance yolu). Hata düzeltmeleri ve sözleşme değişikliği: [CHANGELOG.md](CHANGELOG.md).
- **Gün 6 (export + embed):** PNG/WebM export (`src/engine/export.ts`), `<spatial-canvas>` custom element embed modu (`src/embed.ts`), lazy depth model yükleme, WebGL fallback. Aynı bundle'dan ayrı build girişi (`vite.config.ts` → `rollupOptions.input.embed`).
- **Gün 3 (veri katmanı):** GPGPU parçacık simülasyonu — 147k parçacık ping-pong render target'larda, yay + fare kuvvet alanı (itme / çekim / vortex), kare hızından bağımsız zaman adımı, FPS sayacı, `vercel.json`. `positionTexture` artık her karede GPU'da yeniden hesaplanıyor.
- Derinlik modelinin yerel Node/WASM yolu `scripts/verify-depth.mjs` ile
  doğrulanır. Eski tek koşu süreleri yeni `-small` model için performans
  garantisi değildir; kendi cihazında yeniden ölç.

## Kurulum

```bash
npm install
npm run fetch:assets   # güncel model ağırlıkları + ORT runtime'ı public/'e indirir (gitignore'lı)
npm run dev
```

Model ve runtime CDN'den gelmez; tamamen yereldir. `public/models` ve `public/ort` silinirse `npm run fetch:assets` ile yeniden üretilir.

`fetch:assets` yerel deney dosyalarını silmez. İndirme ve yayın listesi tek kaynaktır: [asset-manifest.mjs](scripts/asset-manifest.mjs). Build, `public/models`, `public/ort` ve `public/mediapipe-wasm` içinden yalnız etkin listedeki dosyaları `dist/`'e kopyalar; diğerlerini yol ve bayt boyutuyla loglar. Dev sunucusu yerel dosyaları sunmaya devam eder. Diğer `public/` dosyaları aynen yayınlanır. `public/` içinde video varsa hazırlık durur; test klipleri `assets/test-clips/`'e konur (gitignore'lı; dev sunucusu `/assets/test-clips/...` yolundan verir).

`VITE_DAVID_PHOTO=1` fp32 DAViD'yi, `VITE_MOGE2_PHOTO=1` MoGe'yi, `VITE_FAST_MASK=1` büyük çok sınıflı kişi maskesini (`?hizliMaske=multiclass`) hem indirme hem yayın listesine ekler. Küçük `selfie_segmenter` (249.537 bayt) varsayılan listededir: nesne ayırma açık canlı videoda her derinlik karesinin kişi maskesini bir Worker'da üretir ve yalnız ayırma açılınca yüklenir; `?hizliMaske=isnet` yalnız IS-Net yoluna döner. Bayraklar kapalıysa bu modeller yerelde bulunsa da yayınlanmaz. Sabit revizyonlu DAViD int8 maskesi etkin listede kalır. Yerel VDA dışa aktarımları fetch listesinde bulunmaz: dev'de kullanılabilir, production build'e girmez.

Standart production hazırlığı Vite ile aynı `.env`, `.env.local`, `.env.production`, `.env.production.local` önceliğini kullanır; shell ortamındaki bayraklar dosyalardakileri ezer.

**Deploy (Vercel):** `vercel.json` `npm run build` çalıştırır; build önce
`fetch:assets` ile etkin modelleri hazırlar. Opsiyonel bayraklar kapalıyken
güncel manifest 16 indirilebilir dosyayla 397.709.266 bayt yayınlar (derleme 505.462.472 bayt indirir: iki maske
modelinin küçük kopyası asıl dosyadan üretilir, `scripts/kucuk-model.mjs`);
10 runtime dosyası kurulu npm paketlerinden kopyalanır. Bu, indirme süresi
veya her ziyaretçinin aktaracağı bayt sayısı değildir; önbellek ve kullanılan
model yolları tarayıcı aktarımını belirler. Opsiyonel bayraklar toplamı artırır.

**Sayaç (Vercel):** `/api/sayac` hangi girişin kullanıldığını ve kaç çıktı alındığını sayar; depoda yalnız gün, ad ve
sayı durur (IP, çerez, kimlik, dosya adı yok). Kurulum: Vercel projesinde Storage bölümünden "Upstash for Redis"
bağlanır (yalnız Production), ortam değişkenlerine `SAYAC_SIFRE` eklenir, yeniden yayınlanır. Depo yoksa sayaç hiçbir şey
yapmaz. Tablo `/api/sayac` adresindedir; tarayıcı parolayı sorar, kullanıcı adı önemsizdir. `/app?sayma=0` o
tarayıcıyı saymaz.

## Scripts

| Komut | Ne yapar |
|---|---|
| `npm run dev` | Vite dev server |
| `npm run build` / `preview` | `fetch:assets` + lisans bildirimi + production build / önizleme |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run fetch:assets` | Etkin model + runtime listesini hazırlar; yerel deneyleri korur |
| `npm run verify` | Fotoğraf, video, render, export ve 3DGS kamera matematiği dahil sözleşme kontrolleri |
| `npm run verify:browser` | Kurulu Chrome'da uygulama açılışı, WebGL çizimi, mod düğmeleri ve duraklat/devam smoke testi |

`verify:browser` gerçek uygulama kabuğunu açar; `npm run verify` gibi model indirmez. Kurulu Google Chrome ve WebGL gerekir. Vite dev sunucusu yerel olarak başlatılıp test sonunda kapatılır.

## Mimari

- **Veri katmanı** (`src/engine/`) — Emre: depth pipeline, GPGPU parçacık sistemi, node graph, preset serileştirme, export.
- **Render katmanı** (`src/shaders/`, `src/ui/`) — Zeynep: GLSL shader'lar, pass zinciri, stilize render modları, arayüz.
- **Gerçek 3DGS yolu** (`src/engine/reconstruction/egitim3dgs.ts`, `src/vendor/splat.js/`) — videodan SfM + WebGPU eğitim ve ayrı görüntüleyici; ana `GaussianBuffer` sözleşmesini kullanmaz.
- **Sözleşme:** [ARCHITECTURE.md](ARCHITECTURE.md) — texture formatları, y-flip politikası, koordinat uzayı, preset şeması. İki katman birbirine yalnızca bu sözleşme üzerinden bağlanır.
- **Ne değişti:** [CHANGELOG.md](CHANGELOG.md) — repoyu yeni çektiysen buradan başla. Diğer katmanı etkileyen her düzeltme, gerekçesiyle birlikte orada.

## Model Dosyaları (public/models)

`fetch:assets` fotoğraf/canlı derinlik için `depth-anything-v2-small`, nesne
tespiti için `yolos-tiny`, nesne ayırma için `isnet-general-onnx` indirir.
Etkin model listesi ve dosya adları [asset-manifest.mjs](scripts/asset-manifest.mjs)
içindedir. `depth-anything-v2-base` ve `RMBG-1.4` dağıtım listesinden
çıkarılmıştır. `3D eğit` SfM ve Gaussian eğitimi için vendored `splat.js`
kullanır; isteğe bağlı “Yalnız özneyi eğit” seçeneği ayrıca IS-Net kullanır.

## Notlar

- `onnxruntime-web` tek thread kullanır (`numThreads = 1`) → COOP/COEP header'ları gerekmez.
- `vite.config.ts` içinde `optimizeDeps.exclude`: transform paketleri Vite'ın ön-paketlemesinden çıkarılır, aksi halde ORT'un dinamik import'u dev'de 500 verir.
