// Results computed ahead are shown with their own picture: loop wrap, order, hold time, and the
// copy's lead, verification, pause, seek and failure (src/engine/vision/lookahead.ts).
import assert from 'node:assert/strict';
import { lookaheadSupported, mediaDelta, MediaTimeline, VideoLookahead } from '../src/engine/vision/lookahead.ts';

// 1. The shorter way round on a looping clip.
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
near(mediaDelta(1.5, 1, 10, true), 0.5);
near(mediaDelta(0.2, 9.9, 10, true), 0.3);
near(mediaDelta(9.9, 0.2, 10, true), -0.3);
near(mediaDelta(0.2, 9.9, 10, false), -9.7);

// 2. Timeline: a mask only for its own picture (or a neighbour); depth from half-way to its picture.
let shown = 0;
const make = () => new MediaTimeline(time => mediaDelta(time, shown, 10, true));
{
  const t = make();
  for (const time of [0.2, 0.1, 0.3]) t.put(time, time); // workers may answer out of order
  shown = 0.1; assert.equal(t.near(0.05), 0.1);
  shown = 0.24; assert.equal(t.near(0.05), 0.2);
  shown = 0.5; assert.equal(t.near(0.05), null, 'an old mask never stays on a new picture');
  t.put(0.52, 0.52);
  assert.equal(t.near(0.05), 0.52);
  shown = 0.53; t.near(0.05); assert.equal(t.size, 1, 'passed ones are dropped');
  t.put(0.7, 0.7); shown = 0.6;
  assert.equal(t.near(0.05), null); assert.equal(t.near(0.05, 0.2), 0.52, 'between two close masks: the closer one');
  shown = 0.63; assert.equal(t.near(0.05, 0.2), 0.7);
  assert.equal(t.near(0.05, 0.1), null, 'but not across a longer gap');
  shown = 0.8; assert.equal(t.near(0.05, 0.2), null, 'nor after the last one');
}
{
  const t = make();
  shown = 9.9;
  t.put(0.05, 'after loop'); t.put(9.95, 'before loop');
  assert.equal(t.newest(), 'after loop');
  assert.equal(t.near(0.06), 'before loop');
  shown = 0.04; assert.equal(t.near(0.05), 'after loop');
}
{
  const t = make();
  t.put(1, 'a'); t.put(1.1, 'b'); t.put(1.2, 'c');
  shown = 0.7; assert.equal(t.take(null), null, 'the first one waits for its picture (0.25 s at most)');
  shown = 1; assert.equal(t.take(null), 'a');
  shown = 1.04; assert.equal(t.take(1), null);
  shown = 1.06; assert.equal(t.take(1), 'b', 'half-way to the next one');
  shown = 2; assert.equal(t.take(1.1), 'c'); assert.equal(t.size, 0);
}

// 3. The copy, on fake elements.
let now = 0, matches = true;
performance.now = () => now;
class FakeVideo {
  listeners = {}; muted = false; paused = true; seeking = false; readyState = 4; currentTime = 0; duration = 10;
  loop = true; playbackRate = 1; videoWidth = 64; videoHeight = 48; currentSrc = 'blob:x'; srcObject = null; ended = false;
  addEventListener(type, run, { signal } = {}) { (this.listeners[type] ??= []).push(run); signal?.addEventListener('abort', () => { this.listeners[type] = []; }); }
  emit(type) { for (const run of this.listeners[type] ?? []) run(); }
  play() { this.paused = false; return Promise.resolve(); }
  pause() { this.paused = true; }
  waiting = new Map(); last = 0;
  requestVideoFrameCallback(run) { this.waiting.set(++this.last, run); return this.last; }
  cancelVideoFrameCallback(id) { this.waiting.delete(id); }
  frame() { const runs = [...this.waiting.values()]; this.waiting.clear(); for (const run of runs) run(now, { mediaTime: this.currentTime, expectedDisplayTime: now }); }
  removeAttribute() {} load() {}
}
globalThis.VideoFrame = class { constructor(video) { this.timestamp = Math.round(video.currentTime * 1e6); this.displayWidth = 64; this.displayHeight = 48; this.turned = !matches; } close() {} };
globalThis.document = { createElement: kind => kind === 'video' ? new FakeVideo() : {
  getContext: () => { let v = 0; return { drawImage: s => { v = s.turned ? 200 : 50; }, getImageData: () => ({ data: new Uint8ClampedArray(24 * 24 * 4).fill(v) }) }; } } };
const start = () => { const video = new FakeVideo(); video.play(); return { video, look: new VideoLookahead(video) }; };
{
  const { video, look } = start();
  let ready = 0; look.whenVerified(() => ready++);
  assert.ok(Math.abs(look.copy.currentTime - 0.6) < 1e-9 || look.copy.currentTime === 0, 'starts by moving ahead');
  look.copy.currentTime = 0.6;
  assert.equal(look.running, false, 'not used before a picture was compared');
  assert.equal(look.source(), video, 'until then the visible video is the source');
  video.frame();
  assert.equal(ready, 1); assert.equal(look.running, true); assert.equal(look.source(), look.copy);
  look.picture(0.1); near(look.ahead(0.6), 0.5);
  now += 100; look.copy.seeking = true;
  assert.equal(look.running, false);
  look.copy.seeking = false;
  look.latency(10_000);
  video.currentTime = 1; look.picture(1); look.copy.currentTime = 0.9; now += 5000; video.frame();
  assert.ok(Math.abs(look.copy.currentTime - 1.6) < 1e-6, 'a compile is not the usual latency: the lead stays');
  look.latency(2000);
  look.copy.currentTime = 1.5; now += 5000; video.frame();
  assert.equal(look.copy.currentTime, 1.5, 'already ahead: no seek, no gap');
  assert.equal(look.copy.playbackRate, 1.25, 'it plays faster until the lead is there');
  look.copy.currentTime = 1.1; now += 5000; video.frame();
  assert.ok(Math.abs(look.copy.currentTime - 2.6) < 1e-6, `lead follows a slow device up to its limit: ${look.copy.currentTime}`);
  assert.equal(video.playbackRate, 1, 'the visible video is never slowed');
  video.pause(); video.emit('pause');
  assert.ok(look.copy.paused); assert.equal(look.source(), video, 'paused: the picture on screen');
  look.stop();
  assert.equal(look.running, false); assert.equal(video.waiting.size, 0, 'no callback left');
}
{
  matches = false;
  const { video, look } = start();
  let ready = 0; look.whenVerified(() => ready++);
  look.copy.currentTime = 0.6;
  for (let i = 0; i < 6; i++) { now += 20; video.frame(); }
  assert.equal(ready, 0); assert.equal(look.running, false, 'a turned VideoFrame: the direct path stays');
  assert.ok(look.copy.paused, 'and the copy stops decoding');
  matches = true;
}
{
  const { video, look } = start();
  video.frame(); look.copy.currentTime = 0.6; assert.equal(look.running, true);
  look.copy.emit('error');
  assert.equal(look.source(), video, 'a broken copy falls back to the visible video');
}
// 4. Where it applies.
const clip = Object.assign(new FakeVideo(), {});
assert.equal(lookaheadSupported(clip, ''), true);
assert.equal(lookaheadSupported(clip, '?onBakis=0'), false);
assert.equal(lookaheadSupported(Object.assign(new FakeVideo(), { srcObject: {} }), ''), false, 'camera');
assert.equal(lookaheadSupported(Object.assign(new FakeVideo(), { duration: 1 }), ''), false, 'too short');
assert.equal(lookaheadSupported(Object.assign(new FakeVideo(), { duration: Infinity }), ''), false, 'stream');
console.log('OK look-ahead: loop wrap, timeline order and hold, lead, verification, pause, failure');
