# Devir notu — bu oturumda yapılanlar

Dal: `claude/ui-inspo-179828736819367` · son commit `b71cbac` · `main`'in **15 commit önünde** · PR açılmadı.

```
git fetch
git checkout claude/ui-inspo-179828736819367
npm run verify      # exit 0, 206 OK satırı
npx tsc --noEmit    # temiz
```

---

## 1. Deri — uygulamanın görünümü baştan kuruldu

`src/ui/tema.ts` tek kaynak, her şey oradan geliyor.

| | değer |
|---|---|
| zemin | `#08070a` kozmik siyah |
| metin | `#e8e4dc` kemik |
| solgun / silik | `#a9a49a` / `#7a756c` |
| kenar | `rgba(232,228,220,.18)` |
| yarıçap | her yerde **0** |
| hue | **yok** — tek istisna durum renkleri (iyi/uyarı/kötü) |

Gren %14 + tarama çizgisi %10, `index.html`'de `body::before/::after`, tüm arayüzün üstünde.
`html.gren-kapali` ile kapanıyor.

### İki ses kuralı
Bu derinin asıl fikri. 6C panosu dar duruyordu çünkü mono-büyük harf-geniş aralık **her şeye** uygulanmıştı.

- **Makine sesi** — `makineSesi()`: Plex Mono · 9.5–10 px · büyük harf · 0.18em · `metinSilik`.
  Durum, bölüm başlığı, kısayol, sayı, künye. Yani makinenin yazdığı şeyler.
- **İnsan sesi** — `insanSesi()`: Plex Sans · 11.5–12.5 px · cümle düzeni · 0 aralık.
  Düğme, mod adı, ayar satırı, yönerge, menü. Okunup karar verilen her şey.
- **Komut** — `komut('tam'|'sakin'|'kapali')`: Plex Mono · 10 px · büyük harf · **çerçeveli, asla dolgulu değil.**
  Ekranda aynı anda **tek tam güçte komut** olur.

Dolu bone blok denendi ve geri alındı: grenli yüzeyde tek başına parlıyordu, jenerik duruyordu.

**Türkçe tuzağı:** `text-transform: uppercase` + `lang="tr"` → "i" harfi "İ" oluyor.
`spatial-canvas` → `SPATİAL-CANVAS`. Kelime işaretinde `textTransform:'none'` bırakıldı.

---

## 2. Kontroller iki kapının arkasına

Hiçbir düğme **silinmedi**, taşındı.

| | önce | sonra |
|---|---|---|
| masaüstü görünür kontrol | 37 | 16 |
| telefon (390 px) | 23 | 11 |
| 32 px altı hedef | 13 | 0 |
| sahne / ekran oranı (telefon) | %27 | %52 |

**Kapılar:** `＋ Kaynak` (sentetik görsel · dosya · kamera · video → 3B · 3D eğit) ve `ileri araçlar`
(presetler, sahne ayarları, maske, splat temizleme, artıkları temizle).

**Şeritte kalanlar:** ＋Kaynak · duraklat · efektler · nesne ayırma · tracker · 6 mod · ↺ · canlı · düz · dışa aktar · ileri araçlar.
Son üçü (efektler, nesne ayırma, tracker) Emre'nin isteğiyle kapıdan geri çıkarıldı (`a5ca68d`).

**Ölçüm düzeltmesi:** önce "54 kontrol" demiştim, yanlıştı. `getBoundingClientRect()` kapalı
`<details>` içeriğini de sayıyordu — Chromium artık `display:none` değil `content-visibility:hidden`
kullanıyor. `Element.checkVisibility()` ile doğru sayı **37**.

---

## 3. Önizleme kapakları — mod şeridi ve preset kütüphanesi

Mod şeridi altı kelime değil **altı gerçek kare**. Preset kütüphanesi açılışta dolu (0 yer tutucu).

Üç kaynak, bu sırayla:
1. **Bu sahneden alınan kare** — moda girince ya da preset uygulayınca kendiliğinden oluşur, localStorage'a yazılır.
2. **Gömülü kareler** — açılış sahnesi her kullanıcıda aynı olduğu için önceden basıldı.
   `public/mod-onizleme/` (6 kare, 28 KB) + `public/preset-onizleme/` (8 kare, 23 KB).
3. **Hiçbiri yoksa** kare sönük kalır. "Bu mod böyle görünür" demez, "bu sahnede denenmedi" der.

Kendi görselini yükleyen kullanıcı için `ileri araçlar`da **⟳ mod kapaklarını üret** var.
Kendiliğinden çalışmıyor: altı modu gezmek sahneyi 660 ms titretiyor.

**Basma betikleri** (geliştirme aracı, `verify` içinde koşmuyor, Playwright istiyor):
`scripts/bake-mod-onizleme.mjs` · `scripts/bake-preset-onizleme.mjs`

Kareler headless SwiftShader ile basıldı — aynı motor, ama gerçek GPU'da birebir aynı pikseller çıkmayabilir.

---

## 4. Landing page — `landing/index.html` (`b71cbac`)

Axon referansından alınan **yapı**, görüntü değil: sabit üç bölge, sayfa kaymıyor,
solda kaydırılan iş sütunu, sağda metin, `[ne] [nasıl] [duruş] [çıktı] [bağlan]` köşeli başlıklar.

Deri `tema.ts` ile birebir aynı değerlerden. Altı kart `public/mod-onizleme`'nin kopyası (`landing/kare/`).

Arka plan: **dönen nokta bulutu büst**. Dekoratif shader değil, ürünün kendi Point Cloud modunun
yankısı. 3B gövde (baş + boyun + omuz), perspektifle yansıtılıyor, derinlik hem boyutu hem
parlaklığı sürüyor. 2D canvas — landing sayfasının GPU bağlamı tutması için sebep yok.
İmleç noktaları itiyor (üründeki "hover = kuvvet"in karşılığı).

Dar ekranda sabit sütunlar normal akışa döner.

---

## 5. Testler

**Eklenenler:** `verify-mod-onizleme` · `verify-komut-gucu` · `verify-dar-duzen` · `verify-preset-onizleme`
Hepsi `package.json`'da zincirde, `verify-embed-source.mjs`'den sonra.

**Taze clone'da `verify` kırıktı, üç sebebi de bizden önceydi** (`1f2068c`):
- `cheekSurface.ts` JSON'ı import attribute'suz alıyordu, düz Node'da patlıyordu
- `verify-grow-region` artık var olmayan bir commit SHA'sına sabitlenmişti (rebase'te düşmüş)
- `verify-sunum-modu` yeniden adlandırılmış bir etiketi arıyordu — **aylardır sessizce kırmızıymış**

**Örüntü:** aynı dosyada iki test daha kaynağı birebir sabitlemişti ve davranış doğruyken kırıldılar.
İkisi de davranışa bağlandı. Test yazarken etikete değil çağrıya bak.

---

## 6. Açık duran işler

- **Dar şerit:** 1440'ta tek satır, **1280 ve 1100'de iki satır.** Sebep: mod bloğundaki
  `↺ · canlı · düz` 290 px yiyor. Çözüm (B seçeneği): onları `ileri araçlar`a almak →
  1280'e kadar tek satır, 13 kontrol. **Karar verilmedi.** Etiket kısaltmak denendi, işe
  yaramadı (1091 → 1065).
- **Vercel preview** `c1f9181` için build başarılı ama **Vercel SSO arkasında**, 302 ile giriş
  sayfasına gidiyor. Hocaya gönderilemez. Emre'nin Deployment Protection'ı kapatması gerekiyor.
  Adres: `spatial-canvas-git-claude-ui-inspo-179828-d06013-spatial-canvas.vercel.app`
- **PR açılmadı**, dal uzakta duruyor.
- Landing metinleri Türkçe. İngilizce istenirse çevrilecek.

---

## 7. Dosya haritası

```
src/ui/tema.ts                  deri jetonları — tek kaynak
src/ui/ModeSelector.tsx         mod kareleri + SahneAraclari (↺/canlı/düz)
src/ui/TransportSerit.tsx       alt şerit, komut güçleri, ipucu yuvası
src/ui/modOnizleme.ts           mod kapakları (preset deposunu 'mod:' önekiyle paylaşır)
src/ui/presetOnizleme.ts        kapak üretimi + GOMULU_PRESET_KAPAK
src/App.tsx                     seritAraclari, kaynakKapisi, kendiKaynagiVar
index.html                      gren, tarama çizgisi, kapı CSS'i
landing/index.html              landing page
docs/ui-yon-b-rapor.md          Emre için rapor
docs/ui-inspo/OKU.md            karar notu + panolar
```
