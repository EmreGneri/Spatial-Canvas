// Fotoğrafın yakın kolu doğrusal kalır; canlı videonun eski eğrisi korunur.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyForegroundStretch } from '../src/depth.ts';
const raw = Float32Array.from({ length: 1000 }, (_, i) => 0.35 + 0.3 * i / 999);
const mask = new Float32Array(raw.length).fill(1);
const photo = Float32Array.from(raw);
applyForegroundStretch(photo, mask, 1000, 1, undefined, undefined, true, 1.3);
const gain = (photo[999] - photo[0]) / (raw[999] - raw[0]);
assert.ok(gain <= 1.30001 && gain >= 1, `fotoğraf kazancı: ${gain}`);
const near = photo[990] - photo[950], middle = photo[540] - photo[500];
assert.ok(Math.abs(near / middle - 1) < 0.001, 'yakın kuyruk doğrusal; raf yok');
const empty = Float32Array.from(raw);
applyForegroundStretch(empty, new Float32Array(raw.length), 1000, 1, undefined, undefined, true, 1.3);
assert.deepEqual(empty, raw, 'boş maske değişmez');
const flat = new Float32Array(1000).fill(0.4);
applyForegroundStretch(flat, mask, 1000, 1, undefined, undefined, true, 1.3);
assert.ok(flat.every(v => Math.abs(v - 0.4) < 1e-6), 'düz özne değişmez');
const wide = Float32Array.from(raw, (_, i) => i / 999);
applyForegroundStretch(wide, mask, 1000, 1, undefined, undefined, true, 1.3);
assert.ok(wide.every(v => Number.isFinite(v) && v >= 0 && v <= 1));
// Narrow subject (body): interior span 0.15, soft fringe (mask 0.2) at background depth 0.05.
// The fringe must not set the gain; the interior gets the full cap, stays linear and inside [0,1].
const N = 1000;
const body = new Float32Array(N), bodyMask = new Float32Array(N);
for (let i = 0; i < N; i++) {
  if (i < 100) { body[i] = 0.05; bodyMask[i] = 0.2; } // fringe
  else { body[i] = 0.5 + 0.15 * (i - 100) / (N - 101); bodyMask[i] = 1; }
}
const bodyRaw = Float32Array.from(body);
applyForegroundStretch(body, bodyMask, N, 1, undefined, undefined, true, 3);
const bodyGain = (body[N - 1] - body[100]) / (bodyRaw[N - 1] - bodyRaw[100]);
assert.ok(Math.abs(bodyGain - 3) < 1e-3, `soft fringe must not cap the interior gain: ${bodyGain}`);
const bn = body[N - 1] - body[N - 41], bm = body[560] - body[520];
assert.ok(Math.abs(bn / bm - 1) < 1e-3, 'interior near tail stays linear when it fits (no shelf)');
assert.ok(body.every((v) => v >= 0 && v <= 1), 'output stays in 0..1');
// A near outlier (hand toward the camera, top 1 %) must not cap the body's gain, and is folded
// into the headroom in order (monotonic, never a flat clipped shelf).
const hand = Float32Array.from({ length: N }, (_, i) => (i < N - 10 ? 0.4 + 0.1 * i / (N - 11) : 0.9 + 0.01 * (i - (N - 10))));
const handRaw = Float32Array.from(hand);
applyForegroundStretch(hand, new Float32Array(N).fill(1), N, 1, undefined, undefined, true, 3);
const handGain = (hand[600] - hand[400]) / (handRaw[600] - handRaw[400]);
assert.ok(handGain > 2.9, `near outlier must not cap the body gain: ${handGain}`);
for (let i = 1; i < N; i++) assert.ok(hand[i] > hand[i - 1], `monotonic, no shelf at ${i}`);
assert.ok(hand.every((v) => v >= 0 && v <= 1), 'folded tail stays in 0..1');
const big = Float32Array.from({ length: N }, (_, i) => 0.2 + 0.6 * i / (N - 1));
applyForegroundStretch(big, new Float32Array(N).fill(1), N, 1, undefined, undefined, true, 3);
assert.ok(big[0] >= 0 && big[N - 1] <= 1 && big[0] < 0.05 && big[N - 1] > 0.95, `wide subject spans 0..1: ${big[0]} ${big[N - 1]}`);
assert.ok((big[N - 1] - big[N - 41]) / (big[540] - big[500]) > 0.3, 'near end keeps slope (no shelf)');
const source = readFileSync(new URL('../src/depth.ts', import.meta.url), 'utf8');
assert.match(source, /applyForegroundStretch\(normalized,[^;]*PHOTO_STRETCH_MAX_GAIN\)/, 'fotoğraf çağrısı kazanç sınırını kullanır');
// Separation off draws the whole frame at a fixed scale: it must use the un-stretched depth
// (the stretched subject jumped out of the scene there).
assert.match(source, /germeOncesi = stretchEnabled \? Float32Array\.from\(normalized\)/, 'pre-stretch copy is kept');
const engineSource = readFileSync(new URL('../src/engine/Engine.ts', import.meta.url), 'utf8');
assert.match(engineSource, /fullPhotoScene && this\.sahneDerinligi\?\.length === data\.length/, 'separation-off path uses the scene depth');
for (const f of ['../src/App.tsx', '../src/embed.ts']) {
  assert.match(readFileSync(new URL(f, import.meta.url), 'utf8'), /setSahneDerinligi\(depth\.sahneDerinligi \?\? null\)/, `${f} passes the scene depth`);
}
console.log('verify-photo-stretch OK');
