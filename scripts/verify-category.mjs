import assert from 'node:assert/strict';
import {
  classifyCategory, measureCategoryEdges, maskHeightFraction, faceHeightFraction, headCropRect, VUCUT_ORANI,
} from '../src/ui/category.ts';

const N = 96;
const blank = { data: new Uint8ClampedArray(N * N * 4), width: N, height: N };
const paint = (f) => {
  const img = { ...blank, data: Uint8ClampedArray.from(blank.data) };
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const v = f(x, y) ? 255 : 0; img.data.set([v, v, v, 255], 4 * (y * N + x)); }
  return img;
};

// Abstention: no evidence → bilinmiyor; missing face evidence is not a negative detection.
assert.equal(classifyCategory({ frame: blank }).kategori, 'bilinmiyor');
assert.equal(classifyCategory({ faceDetected: false }).kategori, 'bilinmiyor');

// Facade: dense window grid (4 px lines every 8 px) → both horizontal and vertical edges.
const facade = paint((x, y) => x % 8 < 4 || y % 8 < 4);
const fe = measureCategoryEdges(facade);
assert.ok(fe.density >= 0.4 && fe.horizontalRatio >= 0.22 && fe.verticalRatio >= 0.13, JSON.stringify(fe));
assert.equal(classifyCategory({ frame: facade, faceDetected: false }).kategori, 'mimari');
// Face wins over edges.
assert.equal(classifyCategory({ frame: facade, faceDetected: true }).kategori, 'portre/selfie');

// Horizon bands: horizontal edges only → doğa/sahne, but only with a negative face result.
const horizon = paint((x, y) => Math.floor(y / 12) % 2 === 0);
assert.equal(classifyCategory({ frame: horizon, faceDetected: false }).kategori, 'doğa/sahne');
assert.equal(classifyCategory({ frame: horizon }).kategori, 'bilinmiyor', 'face not run → no scene claim');
// Diagonal texture: neither axis dominates → no scene / facade claim.
assert.equal(classifyCategory({ frame: paint((x, y) => (x + y) % 16 < 8), faceDetected: false }).kategori, 'bilinmiyor');

// Portrait vs body: face height / subject height against VUCUT_ORANI; without a mask, face share of frame.
assert.equal(classifyCategory({ faceDetected: true, faceHeight: 0.4, subjectHeight: 0.95 }).kategori, 'portre/selfie');
assert.equal(classifyCategory({ faceDetected: true, faceHeight: 0.15, subjectHeight: 0.9 }).kategori, 'vücut');
assert.equal(classifyCategory({ faceDetected: true, faceHeight: VUCUT_ORANI * 0.9 - 0.001, subjectHeight: 0.9 }).kategori, 'vücut');
assert.equal(classifyCategory({ faceDetected: true, faceHeight: VUCUT_ORANI * 0.9 + 0.001, subjectHeight: 0.9 }).kategori, 'portre/selfie');
assert.equal(classifyCategory({ faceDetected: true, faceHeight: 0.1 }).kategori, 'vücut');
assert.equal(classifyCategory({ faceDetected: true, faceHeight: 0.35 }).kategori, 'portre/selfie');
assert.equal(classifyCategory({ faceDetected: true }).kategori, 'portre/selfie', 'no size evidence keeps the old label');

// Geometry helpers.
const W = 40, H = 100;
const mask = new Float32Array(W * H);
for (let y = 20; y < 80; y++) for (let x = 10; x < 20; x++) mask[y * W + x] = 1; // subject: rows 20..79, cols 10..19
assert.equal(maskHeightFraction(mask, W, H), 0.6);
assert.equal(maskHeightFraction(new Float32Array(W * H), W, H), 0);
assert.ok(Math.abs(faceHeightFraction([{ y: 0.2 }, { y: 0.5 }, { y: 0.3 }]) - 0.3) < 1e-9);
const crop = headCropRect({ data: mask, width: W, height: H }, W / H);
assert.ok(crop, 'crop exists');
assert.ok(Math.abs(crop.h - 0.24) < 1e-9, `side = 40 % of subject height (${crop.h})`);
assert.ok(crop.y <= 0.2 && crop.y > 0.18, `crop starts at the top of the subject (${crop.y})`);
assert.ok(crop.x <= 15 / W && crop.x + crop.w >= 15 / W, 'crop is centred on the head column');
assert.ok(crop.x >= 0 && crop.x + crop.w <= 1 + 1e-9 && crop.y + crop.h <= 1 + 1e-9, 'crop inside the image');
assert.equal(headCropRect({ data: new Float32Array(W * H), width: W, height: H }, 1), null);

for (const input of [{}, { frame: blank }, { frame: facade, faceDetected: true }, { faceDetected: true, faceHeight: 0.1 }]) {
  const result = classifyCategory(input);
  assert.ok(Number.isFinite(result.guven) && result.guven >= 0 && result.guven <= 1);
  assert.equal(result.sinyaller.guvenTuru, 'heuristic-not-calibrated');
}
assert.throws(() => measureCategoryEdges({ ...blank, width: 100 }), /frame/);
console.log('PASS category: face precedence, portrait/body split, facade and horizon edges, abstention, head crop, bounds');
