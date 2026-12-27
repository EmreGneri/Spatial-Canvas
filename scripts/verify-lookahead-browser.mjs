// node scripts/verify-lookahead-browser.mjs <dev server URL> <person video> [more videos]
// Playback events on a real page: the mask and the depth on screen must belong to the picture on
// screen after play, a seek, pause/resume, another speed, separation off/on and a loop.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
const [, , url, ...clips] = process.argv;
assert(url && clips.length, 'usage: verify-lookahead-browser.mjs <dev server URL> <person video> [...]');
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] });
let failed = 0;
try {
  for (const clip of clips) {
    const page = await browser.newPage({ viewport: { width: 1000, height: 640 } });
    page.setDefaultTimeout(45_000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (/Shader Error|VALIDATE_STATUS|hızlı maske durdu|ardışık 3|model worker unavailable/i.test(m.text())) errors.push(m.text().slice(0, 200)); });
    await page.goto(new URL('/?olcum=1&inference=browser', url).href);
    await page.waitForFunction(() => !!window.__engine);
    await page.locator('input[accept="image/*,video/*"]').setInputFiles(clip);
    await page.waitForFunction(() => !!window.__engine?.videoElement);
    await page.evaluate(async () => {
      const e = window.__engine, v = e.videoElement, s = window.__s = { mask: null, geometry: null, shown: null, depths: 0, pinned: 0 };
      v.muted = v.loop = true;
      const { LiveModelClient } = await import('/src/engine/vision/liveModelClient.ts');
      const grab = LiveModelClient.prototype.grab;
      LiveModelClient.prototype.grab = async function (frame, cuts) { const t = frame.timestamp / 1e6, out = await grab.call(this, frame, cuts); for (const i of out) i.__t = t; return out; };
      const live = e.setVideoLiveMask.bind(e), depth = e.setDepth.bind(e);
      e.setVideoLiveMask = (m, dx, dy, lost, ...rest) => { const used = live(m, dx, dy, lost, ...rest); s.mask = used && m ? m.mediaTime : null; return used; };
      e.setDepth = (...a) => { s.depths++; if (a[6]?.__t !== undefined) s.geometry = a[6].__t; s.color = a[6]; s.subject = a[3]; return depth(...a); };
      e.frameTaps.add(() => { const i = e.videoTexture?.image; s.shown = v.currentTime; if (i instanceof VideoFrame) { s.pinned++; s.shown = i.timestamp / 1e6; } });
    });
    const button = page.locator('button[title="Özneyi öne çıkar"], button[title="Tüm sahneyi göster"]');
    if (!await page.evaluate(() => window.__engine.objectSeparation)) await button.click();
    await page.waitForFunction(() => window.__s.depths > 4 && (window.__s.geometry !== null || window.__engine.videoElement.duration < 2)).catch(async e => {
      console.log('state', await page.evaluate(() => ({ ...window.__s, color: 0, subject: 0, paused: window.__engine.videoElement.paused, separation: window.__engine.objectSeparation })), errors);
      throw e;
    });
    /** Share of pictures whose mask / depth is no older than `mask` / `geometry` seconds, over 1.2 s. */
    const watch = () => page.evaluate(async () => {
      const e = window.__engine, v = e.videoElement, s = window.__s, r = { n: 0, mask: 0, geometry: 0, depths: s.depths, worst: 0 };
      const gap = (a, b) => { const d = Math.abs(a - b); return Math.min(d, Math.abs(v.duration - d)); };
      for (const end = performance.now() + 1200; performance.now() < end;) {
        await new Promise(requestAnimationFrame);
        r.n++; r.mask += +(s.mask !== null && gap(s.mask, s.shown) <= 0.13);
        const g = s.geometry === null ? 9 : gap(s.geometry, s.shown); r.geometry += +(g <= 0.35); r.worst = Math.max(r.worst, g);
      }
      return { mask: r.mask / r.n, geometry: r.geometry / r.n, worst: r.worst, depths: s.depths - r.depths, playing: !v.paused, rate: v.playbackRate, t: v.currentTime, pinned: s.pinned };
    });
    const name = clip.split(/[\\/]/).pop();
    // Too short for a copy ahead: the direct path, whose geometry carries no picture time here.
    const direct = await page.evaluate(() => window.__engine.videoElement.duration < 2);
    const step = async (label, act, { wait = 2500, person = true, still = false } = {}) => {
      await act();
      await page.waitForTimeout(wait);
      const r = await watch();
      // A still picture: the depth on screen must come from exactly this picture, with a person mask.
      const off = still ? await page.evaluate(() => {
        const { color, subject } = window.__s, v = window.__engine.videoElement;
        const ctx = Object.assign(document.createElement('canvas'), { width: color.width, height: color.height }).getContext('2d');
        ctx.drawImage(v, 0, 0, color.width, color.height);
        const now = ctx.getImageData(0, 0, color.width, color.height).data;
        let sum = 0; for (let i = 0; i < now.length; i++) sum += Math.abs(now[i] - color.data[i]);
        return { color: sum / now.length, subject: !!subject?.some(x => x > 0.5) };
      }) : null;
      if (off) console.log(`     still picture: colour difference ${off.color.toFixed(2)} of 255, person mask ${off.subject}`);
      const ok = still ? off.color < 2 && off.subject : r.playing && r.depths >= 2 && (direct || r.geometry > 0.8) && (!person || r.mask > (direct ? 0.2 : 0.8));
      if (!ok) failed++;
      console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${label}: mask on time ${(100 * r.mask).toFixed(0)}% geometry ${(100 * r.geometry).toFixed(0)}% (worst ${(1000 * r.worst).toFixed(0)} ms) depth frames ${r.depths} speed ${r.rate}`);
      return r;
    };
    const video = run => page.evaluate(run);
    const first = await step('play', async () => {}, { wait: 5000 });
    await step('seek', () => video(() => { const v = window.__engine.videoElement; v.currentTime = v.duration * 0.6; }));
    await step('pause', () => video(() => window.__engine.videoElement.pause()), { still: true });
    await step('resume', () => video(() => window.__engine.videoElement.play()));
    await step('speed 0.5', () => video(() => { window.__engine.videoElement.playbackRate = 0.5; }));
    await step('speed 1.5', () => video(() => { window.__engine.videoElement.playbackRate = 1.5; }));
    await step('speed 1', () => video(() => { window.__engine.videoElement.playbackRate = 1; }), { wait: 1500 });
    await button.click();
    await step('separation off', async () => {}, { person: false, wait: 1500 });
    await button.click();
    await step('separation on', async () => {});
    await step('loop', () => video(() => { const v = window.__engine.videoElement; v.currentTime = Math.max(0, v.duration - 2.2); }), { wait: 1700 });
    console.log(`     ${name}: VideoFrame pinned ${first.pinned > 0}, IS-Net fetched ${await page.evaluate(() => performance.getEntriesByType('resource').some(r => /isnet/i.test(r.name)))}`);
    if (errors.length) { failed++; console.log('FAIL', name, [...new Set(errors)]); }
    await page.close();
  }
} finally { await browser.close(); }
assert.equal(failed, 0, `${failed} step(s) failed`);
console.log('OK look-ahead in the browser');
