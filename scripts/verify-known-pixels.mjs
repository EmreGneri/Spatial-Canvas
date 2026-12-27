// The read-back MediaPipe does right after uploading a picture is answered from that picture, and no other read is.
import assert from 'node:assert/strict';
globalThis.ImageData = class { constructor(width, height) { this.width = width; this.height = height; this.data = Uint8ClampedArray.from({ length: width * height * 4 }, (_, i) => i * 7); } };
const { answerFromKnownPixels } = await import('../src/engine/vision/knownPixels.ts');
const RGBA = 0x1908, UBYTE = 0x1401; let uploads = 0, reads = 0;
const gl = { texImage2D() { uploads++; }, readPixels(...a) { reads++; a[6]?.fill?.(1); } }; answerFromKnownPixels(gl);
const image = new ImageData(3, 2), upload = () => gl.texImage2D(3553, 0, RGBA, RGBA, UBYTE, image), heap = () => new Uint8Array(40);
{
  upload(); const to = heap(); gl.readPixels(0, 0, 3, 2, RGBA, UBYTE, to, 8);
  assert.equal(uploads, 1, 'the upload still happens'); assert.equal(reads, 0, 'no wait for the GPU');
  assert.deepEqual([...to.slice(8, 32)], [...image.data]); assert.deepEqual([...to.slice(0, 8), ...to.slice(32)], Array(16).fill(0), 'nothing outside its place');
  gl.readPixels(0, 0, 3, 2, RGBA, UBYTE, heap(), 8); assert.equal(reads, 1, 'only the read directly after the upload');
}
for (const [why, ...args] of [['another size', 0, 0, 2, 2, RGBA, UBYTE, heap(), 0], ['a part', 1, 0, 3, 2, RGBA, UBYTE, heap(), 0], ['floats', 0, 0, 3, 2, RGBA, 0x1406, new Float32Array(24), 0], ['a pixel buffer', 0, 0, 3, 2, RGBA, UBYTE, 0]]) {
  const before = reads; upload(); gl.readPixels(...args); assert.equal(reads, before + 1, `${why}: read from the GPU`);
}
{ const before = reads; upload(); gl.texImage2D(3553, 0, RGBA, 3, 2, 0, RGBA, UBYTE, null); gl.readPixels(0, 0, 3, 2, RGBA, UBYTE, heap(), 0); assert.equal(reads, before + 1, 'something else was uploaded since'); }
console.log('OK known pixels: answered from memory, other reads untouched');
