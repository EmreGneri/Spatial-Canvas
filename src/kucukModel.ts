/**
 * KÜÇÜK MODEL — büyük ağırlıklar ağdan 8 bit iner, burada eski boyuna açılır.
 *
 * Her 64 ağırlık bir ölçek paylaşır: değer = 8 bitlik sayı × ölçek. Açılan dosya aslıyla AYNI ONNX'tir (aynı graf, aynı
 * sayı türü, aynı bayt uzunluğu); yalnız ağırlıkların son basamakları yuvarlanmıştır. Ekran kartı bu yüzden farklı bir
 * iş görmez, yalnız indirme küçülür. Paketi scripts/kucuk-model.mjs yazar.
 *
 * Biçim: "KMD1" | başlık uzunluğu u32 | JSON başlık | ölçekler f32 | 8 bitlik ağırlıklar | dosyanın kalanı.
 */
export const KUCUK_IMZA = 0x31444d4b; // "KMD1"
export const KUCUK_BLOK = 64;
/** ONNX veri türleri: 1 = float32, 10 = float16. */
export interface KucukBaslik { boy: number; bolge: [konum: number, adet: number, tur: 1 | 10][] }

/** float32 bitleri → float16 bitleri, en yakın çifte yuvarlama. */
export function yarimBit(b: number): number {
  const isaret = (b >>> 16) & 0x8000, us = ((b >>> 23) & 255) - 112;
  let m = b & 0x7fffff, kay = 13, h = 0;
  if (us <= 0) {
    if (us < -10) return isaret;
    m |= 0x800000; kay = 14 - us;
  } else h = us << 10;
  h += m >>> kay;
  const artan = m & ((1 << kay) - 1), yari = 1 << (kay - 1);
  if (artan > yari || (artan === yari && (h & 1))) h++;
  return isaret | h;
}

/** Paket değilse (tam model) tamponu olduğu gibi döndürür. Uzun açma işi arada tarayıcıya nefes verir. */
export async function kucukAc(paket: ArrayBuffer): Promise<ArrayBuffer> {
  if (paket.byteLength < 8 || new DataView(paket).getUint32(0, true) !== KUCUK_IMZA) return paket;
  const uzun = new DataView(paket).getUint32(4, true);
  const { boy, bolge }: KucukBaslik = JSON.parse(new TextDecoder().decode(new Uint8Array(paket, 8, uzun)));
  const blok = bolge.reduce((t, [, adet]) => t + Math.ceil(adet / KUCUK_BLOK), 0);
  const olcek = new Float32Array(paket, 8 + uzun, blok);
  let q = 8 + uzun + blok * 4, kalan = q + bolge.reduce((t, [, adet]) => t + adet, 0), s = 0, yazilan = 0, is = 0;
  const cikti = new Uint8Array(boy);
  for (const [konum, adet, tur] of bolge) {
    cikti.set(new Uint8Array(paket, kalan, konum - yazilan), yazilan);
    kalan += konum - yazilan;
    const kisa = new Int8Array(paket, q, adet), acik = new Float32Array(adet);
    for (let i = 0; i < adet; i += KUCUK_BLOK, s++) {
      const o = olcek[s], son = Math.min(adet, i + KUCUK_BLOK);
      for (let j = i; j < son; j++) acik[j] = kisa[j] * o;
    }
    let bayt: ArrayBufferView = acik;
    if (tur === 10) {
      const bit = new Uint32Array(acik.buffer), yarim = new Uint16Array(adet);
      for (let j = 0; j < adet; j++) yarim[j] = yarimBit(bit[j]);
      bayt = yarim;
    }
    cikti.set(new Uint8Array(bayt.buffer), konum);
    q += adet; yazilan = konum + bayt.byteLength;
    if ((is += adet) > 2e6) { is = 0; await new Promise(r => setTimeout(r, 0)); }
  }
  cikti.set(new Uint8Array(paket, kalan), yazilan);
  return cikti.buffer;
}
