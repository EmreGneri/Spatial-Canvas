// node scripts/verify-fast-action-browser.mjs <local video> [dev server URL]
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';

const [, , videoPath, url = 'http://127.0.0.1:4174/'] = process.argv;
assert(videoPath, 'Supply a recording of rapid motion');
const browser = await chromium.launch({ channel: 'chrome', headless: true, timeout: 120000 });
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 680 } });
  page.setDefaultTimeout(90000);
  await page.route('**/personMaskWorker.ts*', async route => {
    const response = await route.fetch();
    let body = await response.text();

    body = body.replace(/(const result = )?segmenter\.segment\(/, 'const start = performance.now(); $&')
      .replace(/type: ["']mask["'],\s*id:/, 'type: "mask", elapsed: performance.now()-start, id:');
    await route.fulfill({response, body});
  });
  await page.addInitScript(() => {
    window.infer = [];
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', ({data}) => {
          if (data?.elapsed && data.type === 'mask') window.infer.push(data.elapsed);
        });
      }
    };
  });
  page.on('pageerror', err => console.error(err.message));
  await page.goto(url + '?olcum=1&inference=browser');
  await page.waitForFunction(() => !!window.__engine);
  await page.locator('input[accept="image/*,video/*"]').setInputFiles(videoPath);
  await page.waitForFunction(() => !!window.__engine?.videoElement);
  await page.evaluate(async () => {
    const v = window.__engine.videoElement;
    v.muted = v.loop = true;
    await v.play();
    const { PersonMaskWorker } = await import('/src/engine/vision/personMask.ts');
    const segment = PersonMaskWorker.prototype.segment;
    window.jobs = [];
    PersonMaskWorker.prototype.segment = async function (frame) {
      const start = performance.now();
      const mask = await segment.call(this, frame);
      if (mask) window.jobs.push(performance.now() - start);
      return mask;
    };
    // Pictures read ahead of the visible video go straight from the element to the worker.
    const stream = PersonMaskWorker.prototype.stream;
    PersonMaskWorker.prototype.stream = function (...args) {
      const start = performance.now(), job = stream.apply(this, args);
      job?.mask.then(mask => { if (mask) window.jobs.push(performance.now() - start); }, () => {});
      return job;
    };
  });
  await page.locator('button[title="Özneyi öne çıkar"]').click();
  const stats = await page.evaluate(async () => {
    const e = window.__engine, v = e.videoElement;
    const original = e.setVideoLiveMask.bind(e);
    let ages = [], motion = [], lost = 0, times = [], last, unique = 0;
    e.setVideoLiveMask = (a, x, y, failed) => {
      const used = original(a, x, y, failed);
      if (failed) lost++;
      if (a && used && v.currentTime >= a.mediaTime) {
        ages.push((v.currentTime - a.mediaTime) * 1000);
        if (v.currentTime >= 1 && v.currentTime <= 2.6) motion.push(ages.at(-1));
        if (last !== a.data) unique++;
        last = a.data;
      }
      return used;
    };
    const wait = ms => new Promise(r => setTimeout(r, ms));
    await wait(8500);
    const results = [];
    const quantiles = a => {
      a.sort((x,y) => x-y);
      return [.5,.95].map(q => Math.round(a[Math.floor(q*a.length)]*10)/10);
    };
    for (const name of ['points','splat','crystal']) {
      e.setPointsMaterial(e.renderModes.get(name).material);
      e.selectRenderMode(name);
      await new Promise(resolve => {
        v.addEventListener('seeked', resolve, {once:true});
        v.currentTime = 0;
      });
      await v.play();
      await wait(450);
      motion = [];
      window.jobs = []; window.infer = []; ages = []; times = []; unique = lost = 0;
      let prev = performance.now(), id;
      function tick(now) { times.push(now-prev); prev = now; id = requestAnimationFrame(tick); }
      id = requestAnimationFrame(tick);
      await wait(6000);
      cancelAnimationFrame(id);
      results.push({ name, jobs: window.jobs.length, infer: quantiles(window.infer), roundTrip: quantiles(window.jobs),
        age: quantiles(ages), motion: quantiles(motion), samples: motion.length, frames: ages.length, unique, lost, raf: quantiles(times) });
    }
    return results;
  });
  console.table(stats);
  assert(stats.every(s => s.jobs && Number.isFinite(s.infer[0]) && s.frames && s.unique > 1), 'Expected active live segmentation');
} finally {
  await browser.close();
}

