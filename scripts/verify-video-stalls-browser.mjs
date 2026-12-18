import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

// Run against the local Vite dev server. Compare the worker to the synchronous
// path before exercising the actual decoder, model and Splat renderer.
const browser = await chromium.launch({channel:'chrome', headless:true, timeout:120000});
try {
  const page = await browser.newPage({viewport:{width:900,height:600}});
  page.setDefaultTimeout(120000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(new URL('/?olcum=1&inference=browser',process.argv[2]).href);
  const parity = await page.evaluate(async()=>{
    const {createDepthFilter}=await import('/src/engine/vision/depthFilter.ts');
    const {depthResultFromTensor,resetLiveDepthState,depthGeneration}=await import('/src/engine/vision/liveDepth.ts');
    const filter=createDepthFilter();
    let max=0;
    try {
      for(let k=0;k<10;k++){
        if(k===0 || k===6) resetLiveDepthState();
        const w=84,h=56;
        const raw=Float32Array.from({length:w*h},(_,i)=>4+.8*Math.sin(i/31+k*.04));
        const mask=Float32Array.from(raw,(_,i)=>+(i%w>12&&i%w<73));
        const lum=Float32Array.from(raw,d=>(d-3)*.4+(k===4?.55:0));
        const args=[[h,w],raw,k<6?mask:null,lum,null,k/24];
        const generation=depthGeneration();
        const result=await filter.run({generation,args});
        if(!result) throw Error('worker unavailable');
        const expected=depthResultFromTensor(...args);
        if(result.reset!==(generation!==depthGeneration())) throw Error('reset mismatch');
        for(let i=0;i<raw.length;i++) max=Math.max(max,Math.abs(expected.data[i]-result.result.data[i]));
      }
    } finally {filter.stop();resetLiveDepthState()}
    return max;
  });
  assert.equal(parity,0);
  await page.locator('input[accept="image/*,video/*"]').setInputFiles('assets/test-clips/forest-3679072.mp4');
  await page.waitForFunction(()=>!!window.__engine?.videoElement);
  const stats=await page.evaluate(async()=>{
    const e=window.__engine, video=e.videoElement;
    video.muted=true;video.loop=true;
    await video.play();
    e.setPointsMaterial(e.renderModes.get('splat').material);
    await new Promise(r=>setTimeout(r,6500));
    const times=[];
    let updates=0;
    const setDepth=e.setDepth.bind(e);
    e.setDepth=(...args)=>{ updates++;return setDepth(...args) };
    const start=performance.now();
    let t=start;
    while(t-start<10000){
      await new Promise(requestAnimationFrame);
      const end=performance.now();
      times.push(end-t);
      t=end;
    }
    times.sort((a,b)=>a-b);
    return {updates,frames:times.length,p95:times[Math.floor(times.length*.95)],
      over60:times.filter(ms=>ms>60).length,over100:times.filter(ms=>ms>100).length};
  });
  console.log({parity,...stats});
  assert.ok(stats.updates>0 && stats.frames>0);
  assert.deepEqual(errors,[]);
} finally { await browser.close(); }
