# UI — Yön B uygulandı

**Dal:** `claude/ui-inspo-179828736819367` · `main`'in 13 commit önünde · PR açılmadı
**Durum:** `npm run verify` exit 0 (206 OK satırı), `tsc --noEmit` temiz
**Ekranlar:** `docs/ui-inspo/ekranlar/` · **karar notu:** `docs/ui-inspo/OKU.md`

Pull edip `npm run verify` koşman, sonra birleştirme kararını vermen yeterli.

---

## Neden

Sunumdan çıkan iki cümle vardı: "ne yapacağını bilemedi" ve "kontrolün
çokluğu boğdu". Ölçtük — açılış ekranında **37 görünür kontrol** vardı,
`docs/tasarim-kurallari.md` hedefi ≤12. Preset paneli açılışta açıktı,
ekranın üçte birini kaplıyordu ve sekiz kapağın sekizinde de "önizleme yok"
yazıyordu.

> **Ölçüm notu — bu sayı önce yanlış raporlandı.** İlk sayımda 54 çıkmıştı;
> o sayaç `getBoundingClientRect()` kullanıyordu ve kapalı `<details>`
> içeriğini de sayıyordu. Modern Chromium kapalı `<details>` için
> `display:none` değil `content-visibility: hidden` kullanıyor, yani kutular
> hâlâ sıfırdan büyük ölçülüyor. `Element.checkVisibility()` ile yeniden
> ölçüldü; aşağıdaki bütün sayılar o yöntemle, önce ve sonra aynı şekilde.

## Sonuç

| | önce | sonra |
|---|---|---|
| Masaüstü (1440) görünür kontrol | 37 | 14 |
| Telefon (390) görünür kontrol | 23 | 11 |
| 32 px altı hedef (masaüstü) | 13 | 0 |
| 32 px altı hedef (telefon) | 22 | 1 (18 px onay kutusu, kuralın istisnası) |
| Alt şerit (1024–1440) | 74 px, iki satır | 64 px, tek satır |
| Telefonda sahne / ekran | %27 | %52 |
| Yatay taşma (390/600/820) | yok | yok |

---

## Ne değişti

### 1. Deri — kemik üstüne kozmik siyah, hue yok

`src/ui/tema.ts` tek kaynak olduğu için palet oradan döndü: zemin `#08070a`,
metin `#e8e4dc`. Arayüzde renk yok; tek istisna durum renkleri (iyi/uyarı/
kötü), çünkü orada renk anlam taşıyor. Yarıçap her yerde 0.

**İki ses kuralı.** Makinenin yazdığı satır mono, büyük harf, 0.18em
aralıklı (`makineSesi`); insanın okuyup bastığı her şey sans, cümle düzeni
(`insanSesi`). Hiyerarşiyi çizgi veya renk değil bu ses farkı kuruyor.

**Komut sınıfı** (`komut`) üçüncü sınıf: birincil eylem **çerçeveli, asla
dolgulu değil**, ve ekranda aynı anda **tek** tam güçte komut durur.

Gren ve tarama çizgisi `body::before/::after` ile tüm arayüzün üstünde;
`html.gren-kapali` ile kapanıyor.

### 2. İki kapı

Hiçbir düğme silinmedi — taşındı:

- **`＋ Kaynak`** (sol uç): sentetik görsel · dosya · kamera · video → 3B · 3D eğit
- **`ileri araçlar`** (sağ uç): presetler · efektler · nesne ayırma · tracker ·
  maske · sahne ayarları · splat temizleme · artıkları temizle

Preset paneli artık açılışta kapalı. Masaüstünde varsayılan açıktı; kapak
üretimi kullanıcının kendi sahnesini gerektirdiği için açılışta dolu olması
zaten mümkün değildi.

### 3. Mod şeridi — altı kelime değil altı kare

Bir modun ne yaptığını adından bilmek, o modu daha önce görmüş olmayı
gerektiriyor. Artık her mod kendi karesini gösteriyor. Kapaklar üç kaynaktan,
sırasıyla — preset kütüphanesinin dürüstlük kuralıyla aynı, **uydurma
görüntü yok**:

1. **Bu sahneden alınan kare.** Bir moda girince kapağı kendiliğinden
   oluşuyor. Preset deposunu `mod:` ön ekiyle paylaşıyorlar, yani kaynak
   başına ayrımı miras aldılar: başka görsel yüklenince gösterilmiyor, geri
   dönülünce geri geliyor.
2. **Açılış sahnesinin gömülü kareleri** (`public/mod-onizleme/`, 28 KB).
   O sahne her kullanıcıda birebir aynı, yani önceden basılabiliyor.
   `scripts/bake-mod-onizleme.mjs` gerçek motoru çalıştırıp basıyor.
   Açılışta altı modu gezmek sahneyi gözle görülür şekilde titretiyordu.
3. **Hiçbiri yoksa** kare sönük kalıyor. Boş kutu "bu mod böyle görünür"
   demiyor, "bu sahnede henüz denenmedi" diyor.

Kendi görselini yükleyen kullanıcı için `ileri araçlar`da "⟳ mod kapaklarını
üret" var; kendiliğinden çalışmıyor, çünkü altı modu gezmek sahneyi
rahatsız ediyor.

### 3b. Preset kütüphanesi de aynı mekanizmayla doldu

Kütüphane sekiz "önizleme yok" kutusuyla açılıyordu ve dolması kullanıcının
kendi sahnesini gerektirdiği için ilk açılışta dolu olması **mümkün
değildi**. Mod kapaklarının mekanizması aynen uygulandı: sekiz hazır
preset'in açılış sahnesine uygulanmış gerçek kareleri basıldı
(`scripts/bake-preset-onizleme.mjs` → `public/preset-onizleme/`, 23 KB).
Ölçüldü: açılışta 0 yer tutucu, "üret" düğmesi de çıkmıyor.

Ad eşlemesi üç yerde duruyor (`presets.ts`, `presetOnizleme.ts`, basma
betiği) ve adlar Türkçe, " · " içeriyor — biri değişip öteki unutulursa kart
sessizce yer tutucuya döner. `verify-preset-onizleme` üçünü karşılaştırıyor.

Dört kaynak bayrağı artık tek yerde (`kendiKaynagiVar`): kaynak ve çıktı
kapılarının komut gücü ile mod/preset kapaklarının geçerliliği oradan
geliyor. Üç yere kopyalanmış koşul listesi, biri güncellenmeyince sessizce
ayrışıyordu.

### 4. Hedef boyutu ve tek şerit

`dugme()` 24 px'ten 32'ye döndü. O 24, "tuval ana odak, kontroller az yer
kaplasın" gerekçesiyle indirilmişti; kontrollerin çoğu kapıların arkasına
girince gerekçe kalktı.

Şerit üç sebepten iki satıra bölünüyordu, üçü de kaldırıldı: kumanda
sütununa konmuş 800 px'lik sınır (grid'in kendi sütunu 1440'ta ~1220 px);
üst barda zaten duran mod adı + fps tekrarı (~130 px); ve bir transport
kumandası olmayan `artıkları temizle`.

### 5. Komut gücü geçişi

Kuralın yalnız yarısı bağlıymış. `＋ Kaynak` kendi görüntün yüklenince sakin
çerçeveye düşüyordu ama çıktı kapısı yerini almıyordu — o andan sonra ekranda
hiç tam güçte komut kalmıyordu. Artık ikisi birbirinin tersi.

Tarayıcıda ölçüldü: açılışta kaynak `#e8e4dc`, çıktı %26 kemik; fotoğraf
yüklendikten 10 sn sonra yer değiştiriyorlar.

Kelime işareti kalın sans'tan makine sesine geçti. **Büyük harfe
`textTransform` ile çevrilmiyor:** sayfa `lang="tr"`, tarayıcı "i" harfini
"İ" yapıyor ve ad `SPATİAL-CANVAS` çıkıyordu.

### 6. Dar ekran

Dar düzen ayrı dallardan çiziliyor, bu yüzden yukarıdakilerin hiçbiri oraya
geçmemişti. Çıktı artık orada da katlı; `ileri araçlar` her genişlikte
şeride veriliyor; `↺ · canlı · düz` onun içine taşındı (`SahneAraclari`
olarak ayrıldı).

**Tuvale taban yükseklik verildi.** Kumandaları kapıya almak sahneyi tek
başına büyütmüyor: 16/10 oranı yüksekliği **genişlikten** türetiyor, boşalan
dikey yer sayfaya gidiyor. Tabanla sahne telefon ekranının %52'si oluyor ve
dikey cihazda kadraj dikeye dönüyor; Engine konteyneri okuduğu için kamera
oranı uyuyor.

İpucu iki yerde birden çiziliyordu ve tuvalin üstündeki kopya "Shift+sürükle"
ile "hover"dan söz ediyordu — ikisi de parmakla yok. Tek kopya kaldı,
dokunmatikte "tek parmak = döndür · iki parmak = yakınlaştır" (OrbitControls
varsayılanı).

---

## Denenip geri alınanlar

- **Mod şeridinde yatay kaydırma.** 390 px'te sayfayı 86 px taşırdı: satırın
  min-content genişliği altı karenin toplamı ve üst kaplar ona göre büyüyor.
  Kazandırdığı dikey yer de tuvale gitmiyordu (yükseklik genişlikten
  türüyor), yani taban yüksekliğin yaptığı işi yapmıyordu.
- **Dolgulu birincil düğme.** Grenli yüzeyde tek başına parlıyordu ve
  ayıklamaya çalıştığımız jenerik düğmenin aynısıydı. Komut sınıfı çerçeveli
  kaldı; vurgu dolguyla değil çerçeve gücüyle veriliyor.
- **Nötr zemin + tek vurgu rengi paleti.** Projenin görsel yönüyle ilgisi
  olmayan jenerik bir palet çıktı, atıldı.

---

## Senin bilmen gerekenler

### Taze clone'da `verify` kırıktı — üçü de bizden önce (`1f2068c`)

1. `cheekSurface.ts` JSON'ı import attribute'suz alıyordu, düz Node'da
   `ERR_IMPORT_ATTRIBUTE_MISSING` veriyordu → `with { type: 'json' }`.
2. `verify-grow-region` artık var olmayan bir commit SHA'sına (`876be9e`)
   sabitlenmişti, rebase'te düşmüş. Aynı ağaca sahip `d5fabf6`'ya
   yönlendirildi.
3. `verify-sunum-modu` `nesne ayırma: {segment` etiketini arıyordu; o düğme
   kapalıyken `Tüm sahne` olarak yeniden adlandırılmış, yani test aylardır
   sessizce kırmızıymış. Artık etikete değil çağrıya bakıyor.

### İki test kaynağı birebir sabitlemişti

`verify-sunum-modu` içinde `ciktiKatlanir={sunum}` ifadesi ve `↓ çıktı`
etiketi birebir aranıyordu. Davranış doğruyken etiket değişince kırıldılar.
İkisi de davranışa bağlandı: sunumun **her hâlükârda** katlandığı, ve katlı
hâlde bloğu açan bir düğme bulunduğu.

### Yeni doğrulama scriptleri

- `verify-mod-onizleme` — altı gömülü karenin var, dolu ve **birbirinden
  farklı** olduğunu doğruluyor. Basma betiği malzemenin yeniden kurulmasını
  beklemezse altı kare de aynı çıkıyor; gözle yakalaması zor.
- `verify-komut-gucu` — iki komutun birbirinin tersi olduğunu tutuyor. Ayrı
  dosyalardalar, biri değişip öteki unutulursa ya iki tam güçte komut olur
  ya hiç.
- `verify-preset-onizleme` — sekiz gömülü karenin var, dolu ve farklı
  olduğunu, ad eşlemesinin üç yerde tuttuğunu doğruluyor.
- `verify-dar-duzen` — çıktının katlı, tuvalin tabanlı, ipucu ve araçların
  tek kopya olduğunu tutuyor.

### Bilinen eksikler

- `public/preset-onizleme/` ve `public/mod-onizleme/` birlikte 50 KB; her
  iki kapak takımı da yalnız açılış sahnesi için geçerli.
- `scripts/bake-mod-onizleme.mjs` bir geliştirme aracı: Playwright istiyor
  ve `npm run verify` içinde çalışmıyor. Kareleri yeniden basmak gerekirse
  önce `npm run dev`, sonra `node scripts/bake-mod-onizleme.mjs`.
- Gömülü kareler headless SwiftShader ile basıldı. Aynı motor ve aynı sahne,
  ama gerçek GPU'da birebir aynı pikseller çıkmayabilir.
