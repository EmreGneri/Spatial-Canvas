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

## Renk ve dizgi (pano 6A / 6B / 6C)

İlk öneri (nötr zemin + tek terracotta) reddedildi: fazla jenerik SaaS paleti,
projenin görsel yönüyle ilgisi yok. Yön: **grain, monokrom, organik–dijital
ikilik.** Üç deneme, üçü de Yön B düzeninin aynısı — sadece deri değişiyor.
Üçünde de **hiç hue yok**; IBM Plex kalıyor.

**6A · Grain / tek değer** — zemin `#070707`, metin `#F2F2F0`. Aktif durum renkle
değil değerle işaretleniyor: saf beyaz kenar + halka. Grain %17, tüm arayüzün
üstünde. Risk: grain 11 px'in altındaki metni yiyor.

**6B · Organik–dijital** — arayüz gri skalada sabit, **tüm renk kullanıcının
kendi görüntüsünden** geliyor. Mod kareleri yüklenen karenin o moddaki hâli, yani
palet sabit değil, girdiye bağlı. Aktif durum = ters çevirme (beyaz dolgu).
Grain %9.

**6C · Ezoterik** — bone `#E8E4DC` + kozmik siyah `#08070A`. Köşeler keskin,
düğmeler hap değil dikdörtgen, dizgi tamamen mono ve 0.18em aralıklı. Tuvalin
üstünde ince hizalama halkaları (ölçüm aleti / tılsım ikiliği, kapatılabilir).
Grain %14 + 3 px tarama çizgisi. En karakterli olan bu, ama gündelik bir araçtan
çok bir eser gibi duruyor.

Ortak kurallar, hangisi seçilirse seçilsin: vurgu için renk kullanılmaz, değer
veya ters çevirme kullanılır · birincil eylem ekranda bir tane · sayılar her
zaman Plex Mono · kutu gölgesi yok, yalnız kıl çizgi.

## Seçilen deri: 6C'nin sesi, daraltmadan (pano 7A / 7B / 7C)

6C'nin tipografisi seçildi. Dar durmasının sebebi dizginin kendisi değil, dizginin
**her şeye** uygulanmış olmasıydı: mod adları, düğme etiketleri, menü satırları —
hepsi mono, büyük harf, 0.18em. İki kelimeden uzun hiçbir şey okunmuyordu ve her
eleman aynı tonda bağırdığı için hiyerarşi kalmıyordu.

**Tek kural:** bir satır mono–büyük harf–geniş aralık olur, çünkü onu makine yazdı.
İnsanın okuyup karar verdiği ya da bastığı her şey sans, cümle düzeni kalır.

| | Nerede | Dizgi |
|---|---|---|
| Makine sesi | durum, bölüm başlığı, kısayol, sayı, kelime işareti | Plex Mono · 9.5–10 px · büyük harf · 0.18em |
| İnsan sesi | düğme, mod adı, ayar satırı, yönerge, menü | Plex Sans · 11.5–12.5 px · cümle düzeni · 0 aralık |

Üçüncü bir sınıf var: **komut.** Birincil eylem — en çok iki kelime, ezberlenen sabit
hedef, taranan bir metin değil alet üstündeki künye. Plex Mono · 10 px · büyük harf ·
0.18em · **çerçeveli, asla dolgulu değil.** Ekranda aynı anda tek tam güçte çerçeve
olur: sahne yokken `＋ KAYNAK`, sahne varken `DIŞA AKTAR`; diğeri %26 çerçeveye düşer.
Dolu bone blok denendi ve atıldı — gren ve tarama çizgisiyle kurulmuş bir yüzeyde
yabancı duruyor, her yerden attığımız jenerik düğmenin aynısı.

6C'den değişenler: tuval halkaları kaldırıldı (eseri alet yapan tek hamle) · mod
adları ve ikincil düğme etiketleri sans cümle düzenine geçti (Türkçe büyük harf İ/I
sorunu da böylece gidiyor) · pasif kareler %60 → %82, kıl çizgi %14 → %18 · tarama
çizgisi %22 → %10 · aktif kareye köşe çentiği eklendi, vurgu yalnız parlaklığa binmiyor.

Değişmeyenler: bone `#E8E4DC` + kozmik siyah `#08070A` · hiç hue yok · keskin köşe,
hap düğme yok · grain %14 · geniş aralıklı mono mikro etiketler · ekranda tek dolu düğme.

Pano 7B yoğunluk testi: aynı deri, İleri paneli ve Kaynak menüsü açık, 13 kaydırıcı
ve anahtar. Ses ayrımı hiyerarşiyi tek başına kuruyor; deri yoğunlukta ayakta kalıyor.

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
