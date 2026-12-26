# UI görsel referans araştırması — 26 Aralık 2026

Panolar: `panolar/` · ham ekran görüntüleri: `referanslar/` · panoların kaynağı: `pano-kaynak.html`

---

## Ölçüm: bugünkü ekran

`npm run dev`, 1440×900, açılış ekranı. Sayılar tahmin değil, DOM'dan sayıldı.

| | |
|---|---|
| Görünür kontrol | **54** (DOM'da toplam 75) |
| `tasarim-kurallari.md` hedefi | ≤ 12 |
| 32 px'in altında kalan hedef | 41 |
| Açılışta açık panel | Presetler — ekranın %33'ü |
| Preset kutularında önizleme | 8/8 "önizleme yok" |

Pano 1 bunu işaretli olarak gösteriyor.

---

## Referanslardan çıkan tek örüntü

Dört üründen üçü aynı şeyi yapıyor (pano 2, gerçek ekran görüntüleri):

**Hyper3D Rodin** — tüm kontrol yüzeyi tek kart: büyük `+` bırakma alanı, tek `GENERATE`, altında iki minik niteleyici (model · kalite). 7 kontrol.

**Spline 2.5** — komut alanı panelin dibinde; `+`, kalite açılırı ve yuvarlak gönder düğmesi **aynı satırda**. Kalite ayrı panelde değil.

**Krea** — 48 px ikon rayı + adlandırılmış hedefler, sonra kenardan kenara tuval. Açılışta tek bir parametre görünmüyor.

**Luma** — saf siyah, tek ağır başlık, tek beyaz hap düğme. "Premium" renkten değil, **az eleman + çok boşluk + yüksek tipografik kontrast**tan geliyor.

Ortak kural: **girdi → tek eylem → yanında iki niteleyici.** Parametreler eylemin yanında, ayrı panelde değil.

Destekleyen literatür: NN/g progressive disclosure — ikiden fazla kademe derinlikte kullanılabilirlik düşüyor; kullanıcılar kademeler arasında kayboluyor. Ayrı "basit/ileri mod" anahtarı yerine **yerinde açılan "ileri"** öneriliyor; kimse kendini acemi ilan etmek istemiyor.

---

## Üç yön

| | Kontrol | Güçlü | Zayıf |
|---|---|---|---|
| **A · Tek eylem** (pano 3) | 6 | En temiz portfolyo görüntüsü | Video/kamera/tracking görünmüyor — **senin itirazın haklı** |
| **B · Sinema şeridi** (pano 4) | 11 | Modlar metin değil **görsel**; "＋ Kaynak" kaybolan tuşları tek kapıda geri getiriyor | Alt şerit dar pencerede hâlâ sıkışık |
| **C · Stüdyo rayı** (pano 5) | 9 | Günlük kullanımda en güçlü; iki kademe derinlik | Tuval 296 px daralıyor, ekran görüntüsü zayıflıyor |

**Önerim: B.** Gerekçe: hoca "ne yapacağını bilemedi, kontrolün çokluğu boğdu" dedi — B kontrolü 54'ten 11'e indiriyor ama hiçbir yeteneği silmiyor, altı modu okunabilir hale getiriyor ve senin sildiğimiz tuşlar meselesini çözüyor. A portfolyo için daha güzel ama ürünü kırpıyor; C kullanım için daha iyi ama tuvali küçültüyor.

---

## Renk ve dizgi (pano 6)

"Çok AI duruyor"un kaynağı tipografi değil — **IBM Plex kalıyor.** İki şey:

1. Amber (`#D9873F`) aktif durumda, onay kutusunda, odak halkasında ve başlıkta aynı anda. Vurgu her yerdeyse vurgu yok.
2. Kahve-siyah zemin + turuncu, 2023 AI aracı paletinin tam ortası.

Öneri — zemin nötrleşsin, vurgu seyrelsin:

| | Bugün | Öneri |
|---|---|---|
| zemin | `#0B0A09` | `#0A0A0B` |
| yüzey | `#1C1A18` | `#141416` |
| metin | `#F0ECE6` | `#EDEAE4` |
| vurgu | `#D9873F` | `#D4663B` |

Dört kural: vurgu **yalnız** aktif mod + odak halkası · birincil eylem beyaz hap, ekranda bir tane · sayılar her zaman Plex Mono · kutu gölgesi yok, yalnız %7 beyaz kıl çizgi.

---

## Sıra

1. Preset panelini açılışta kapat, kutulara gerçek önizleme üret (yarım kalmışlık izlenimi buradan geliyor — tek maddede en büyük kazanç)
2. Sahneyi kenardan kenara aç, vinyetle kontrolleri okunur tut
3. Alt şeridi B'deki görsel mod şeridine çevir
4. "＋ Kaynak" menüsü: fotoğraf · video · kamera · 3D eğit
5. Renk kurallarını uygula

---

## Yöntem ve sınırlar

- Referans görüntüler 26 Aralık 2026'da gerçek sitelerden alındı, çizim değil.
- Polycam, Scaniverse ve three.js editor alınamadı: CSS/JS başka hostlardan geliyor, ağ izni yoktu. Polycam'in örüntüsü bu yüzden **yok**, tahmin yazılmadı.
- Luma ve Spline'ın ana sayfaları pazarlama sayfası; Spline'ın gerçek uygulama kabuğu sayfanın altındaki gömülü bölümden alındı (`referanslar/spline-app.jpg`). Krea ve Hyper3D'de görülen gerçek uygulama arayüzü.
- NN/g bulgusu arama özetinden; birincil makaleye bu oturumda erişilmedi.
- Üç yön **mockup**, uygulanmış kod değil. Kontrol sayıları mockup'lardan sayıldı.
