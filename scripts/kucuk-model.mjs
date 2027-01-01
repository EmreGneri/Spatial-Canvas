/** Büyük float ağırlıkları 64'lük bloklarla 8 bite yazar; tarayıcı src/kucukModel.ts ile açar. Çıktı her makinede aynıdır. */
// src/kucukModel.ts ile aynı değerler; derleme eski bir Node'da da çalışsın diye .ts içe aktarılmaz (verify-kucuk-model eşitliği denetler).
export const KUCUK_IMZA = 0x31444d4b, KUCUK_BLOK = 64;

/** Protobuf alanları: [alan no, başlangıç, bitiş] ya da varint için [alan no, değer]. */
function* alanlar(b, i, son) {
  const sayi = () => { let v = 0, k = 1, x; do { x = b[i++]; v += (x & 127) * k; k *= 128; } while (x & 128); return v; };
  while (i < son) {
    const a = sayi(), tel = a & 7;
    if (tel === 0) yield [a >>> 3, sayi()];
    else if (tel === 2) { const n = sayi(); yield [a >>> 3, i, i + n]; i += n; }
    else if (tel === 5) i += 4;
    else if (tel === 1) i += 8;
    else throw new Error(`ONNX okunamadı: tel türü ${tel}`);
  }
}

/** ModelProto.graph(7).initializer(5) içindeki büyük float32/float16 ağırlıkların dosyadaki yerleri. */
export function agirliklar(onnx, enAz = 4096) {
  const bolge = [];
  for (const [g, gBas, gSon] of alanlar(onnx, 0, onnx.length)) if (g === 7)
    for (const [t, tBas, tSon] of alanlar(onnx, gBas, gSon)) if (t === 5 && tSon) {
      let tur = 0, ham = null;
      for (const [no, x, y] of alanlar(onnx, tBas, tSon)) { if (no === 2 && y === undefined) tur = x; if (no === 9) ham = [x, y - x]; }
      const genis = tur === 1 ? 4 : tur === 10 ? 2 : 0;
      if (genis && ham && ham[1] / genis >= enAz) bolge.push([ham[0], ham[1] / genis, tur]);
    }
  return bolge;
}

function yarimOku(h) {
  const us = (h >> 10) & 31, m = h & 1023, v = us === 31 ? NaN : us ? (1 + m / 1024) * 2 ** (us - 15) : m * 2 ** -24;
  return h & 0x8000 ? -v : v;
}

export function kucult(onnx) {
  const bolge = agirliklar(onnx), olcekler = [], kisalar = [], kalan = [];
  let son = 0;
  for (const [konum, adet, tur] of bolge) {
    kalan.push(onnx.subarray(son, konum));
    const w = new Float32Array(adet), v = new DataView(onnx.buffer, onnx.byteOffset + konum);
    for (let i = 0; i < adet; i++) w[i] = tur === 1 ? v.getFloat32(i * 4, true) : yarimOku(v.getUint16(i * 2, true));
    const o = new Float32Array(Math.ceil(adet / KUCUK_BLOK)), q = new Int8Array(adet);
    for (let s = 0; s < o.length; s++) {
      const a = s * KUCUK_BLOK, b = Math.min(adet, a + KUCUK_BLOK);
      let en = 0;
      for (let i = a; i < b; i++) { if (!Number.isFinite(w[i])) throw new Error('Ağırlıkta sonlu olmayan sayı var'); en = Math.max(en, Math.abs(w[i])); }
      o[s] = en / 127;
      if (o[s]) for (let i = a; i < b; i++) q[i] = Math.max(-127, Math.min(127, Math.round(w[i] / o[s])));
    }
    olcekler.push(Buffer.from(o.buffer)); kisalar.push(Buffer.from(q.buffer));
    son = konum + adet * (tur === 1 ? 4 : 2);
  }
  kalan.push(onnx.subarray(son));
  let baslik = JSON.stringify({ boy: onnx.length, bolge });
  baslik += ' '.repeat((4 - baslik.length % 4) % 4); // ölçekler 4'e hizalı başlar
  const on = Buffer.alloc(8);
  on.writeUInt32LE(KUCUK_IMZA, 0); on.writeUInt32LE(baslik.length, 4);
  return Buffer.concat([on, Buffer.from(baslik), ...olcekler, ...kisalar, ...kalan]);
}
