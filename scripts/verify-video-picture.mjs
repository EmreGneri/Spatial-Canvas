// A picture must carry its own media time in every browser. Firefox stamps VideoFrames in whole seconds,
// calls back for only some pictures, sometimes before the picture is shown, and counts on through loops.
import assert from 'node:assert/strict';
let now = 1000, open = 0;
performance.now = () => now;
class FakeVideo {
  shown = 0; count = 0; lag = 0; duration = 4; stamp = t => t * 1e6; waiting = []; get currentTime() { return Math.max(0, this.shown - this.lag); }
  requestVideoFrameCallback(run) { this.waiting.push(run); return 1; }
  getVideoPlaybackQuality() { return { totalVideoFrames: this.count }; }
  show(time) { this.shown = time; this.count++; }
  call(mediaTime = this.shown, early = 0) { for (const run of this.waiting.splice(0)) run(now, { mediaTime, expectedDisplayTime: now + early }); }
}
globalThis.VideoFrame = class { constructor(video, init) { open++; this.picture = video.shown; this.timestamp = init?.timestamp ?? Math.trunc(video.stamp(video.shown)); } close() { open--; } };
const label = (m, video) => { const f = m.takePicture(video); f.close(); assert.equal(f.picture, video.shown, 'always the picture on screen'); return f.timestamp / 1e6; };
{
  const m = await import('../src/engine/vision/videoPicture.ts?exact'), video = new FakeVideo();
  m.followPictures(video, new AbortController().signal);
  video.call(); assert.equal(video.waiting.length, 1, 'the first picture tells nothing');
  video.show(0.2); video.call(); assert.equal(video.waiting.length, 0, 'good stamps: no callback goes on');
  video.show(0.3); assert.equal(label(m, video), 0.3);
}
{
  const m = await import('../src/engine/vision/videoPicture.ts?seconds'), video = new FakeVideo(), copy = new FakeVideo(), stop = new AbortController();
  video.stamp = copy.stamp = t => t; video.lag = copy.lag = 0.03; // Firefox: 1.3 s -> 1; its clock moves in steps
  m.followPictures(video, stop.signal); m.followPictures(copy, stop.signal);
  video.show(1.2); video.call(); assert.equal(label(m, video), 1.17, 'one callback gives no rate: the element clock');
  video.show(1.24); video.show(1.28); video.call(); assert.equal(label(m, video), 1.28);
  video.show(1.32); assert.equal(label(m, video), 1.32, 'no callback for this picture: counted');
  video.show(1.36); assert.equal(label(m, video), 1.36);
  video.call(1.4, 5); assert.equal(label(m, video), 1.36, 'called before the picture is there: the one before keeps its label');
  video.show(1.4); assert.equal(label(m, video), 1.4);
  copy.show(2.1); copy.call(); copy.show(2.2); copy.call(); copy.show(2.3); assert.equal(label(m, copy), 2.3); assert.equal(label(m, video), 1.4, 'one count per video');
  video.show(3.2); assert.equal(label(m, video), 3.17, 'a seek: the element clock until the next callback'); video.call(); assert.equal(label(m, video), 3.2);
  video.count = 100; video.show(3.92); video.call(); video.show(3.96); video.call(); video.show(0); assert.equal(label(m, video), 0, 'counted across the loop');
  video.show(0.04); video.call(4.04); assert.equal(label(m, video), 0.04, 'the callback after a loop counts on: 4.04');
  video.call(4.5); assert.equal(label(m, video), 0.04, 'a callback far from the clock is ignored');
  stop.abort(); video.call(); assert.equal(video.waiting.length, 0, 'no callback left');
}
{
  const { callbackTime } = await import('../src/engine/vision/videoPicture.ts?loop'), at = (mediaTime, duration) => +callbackTime({ duration }, { mediaTime }).toFixed(4);
  assert.equal(at(1.3, 4), 1.3); assert.equal(at(9.3, 4), 1.3, 'Firefox counts on through the loops of a clip');
  assert.equal(at(7.99999, 4), 0, 'rounding at the seam is the first picture'); assert.equal(at(9.3, Infinity), 9.3, 'a camera has no loop'); assert.equal(at(9.3, NaN), 9.3);
}
assert.equal(open, 0, 'every picture closed');
{ // Safari: every picture of a camera calls back with mediaTime 0. The live loop skips a picture whose time did not change.
  const { callbackTime } = await import('../src/engine/vision/videoPicture.ts?safari');
  const camera = { srcObject: {}, duration: Infinity, currentTime: 3.1 };
  assert.equal(callbackTime(camera, { mediaTime: 0 }), 3.1);
  camera.currentTime = 3.14;
  assert.equal(callbackTime(camera, { mediaTime: 0 }), 3.14, 'the next picture has another time');
  assert.equal(callbackTime(camera, { mediaTime: 3.12 }), 3.12, 'a camera with real times keeps them');
  assert.equal(callbackTime({ srcObject: null, duration: 4, currentTime: 2 }, { mediaTime: 0 }), 0, 'the start of a clip stays 0');
}
console.log('OK video picture: exact stamps, stamps in seconds, counted pictures, early callbacks, seek, loop, Safari camera');
