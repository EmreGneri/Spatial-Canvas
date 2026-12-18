import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({channel:'chrome',headless:true,timeout:120000});
try {
  const page = await browser.newPage({viewport:{width:800,height:540}});
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(/Shader Error|VALIDATE_STATUS|ERROR: 0:/.test(m.text())) errors.push(m.text());});
  await page.goto(new URL('?olcum=1&inference=browser',process.argv[2]).href,{timeout:180000});
  await page.waitForFunction(()=>!!window.__engine,null,{timeout:120000});
  const modes = await page.evaluate(async()=>{
    const e=window.__engine, v=document.createElement('video');
    v.src='/assets/test-clips/forest-3679072.mp4';
    v.muted=true; v.loop=true; await v.play();
    e.setVideoSource(v); e.setRealtimeVideoColor(true); e.setObjectSeparation(true);
    const w=160,h=90;
    const depth=Float32Array.from({length:w*h},(_,i)=>.55+.25*Math.sin(i%w/35));
    const mask=Float32Array.from(depth,(_,i)=>+(i%w>30 && i%w<130));
    const frame={width:w,height:h,data:new Uint8ClampedArray(w*h*4).fill(127)};
    const tick=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    const results=[];
    const stop=e.followVideoMask(v,()=>{});
    for(const [name,{material}] of e.renderModes){
      e.setPointsMaterial(material);
      const costs=[], times=[];
      const start=v.currentTime;
      for(let k=0;k<16;k++){
        const t=performance.now();
        if(k%4===0){
          e.setDepth(depth,w,h,mask,w,h,frame);
          costs.push(performance.now()-t);
        }
        e.setVideoLiveMask({width:w,height:h,data:mask},k/500,0);
        await tick();
        times.push(performance.now()-t);
      }
      const m=e.splatObject?.mesh.visible ? e.splatObject.mesh.material : material;
      const u=m.uniforms;
      results.push({name,playing:v.currentTime!==start,live:u.uImageTexture?.value===e.videoTexture,
        mask:u.uLiveMaskOn?.value,offset:u.uLiveMaskOffset?.value.x,grid:u.uVideoGrid?.value,
        instances:e.splatObject?.mesh.visible?e.splatObject.count:0,
        updateMs:costs.sort((a,b)=>a-b)[2],frameMs:times.sort((a,b)=>a-b)[8]});
    }
    stop();v.pause();e.setVideoSource(null);
    return results;
  });
  console.table(modes);
  assert.deepEqual(errors,[]);
  assert.ok(modes.some(m=>m.name==='crystal'&&m.grid===256&&m.instances===65536));
  assert.ok(modes.some(m=>m.name==='splat'&&m.grid===256&&m.instances===65536));
  for(const m of modes) assert.ok(m.playing&&m.live&&m.mask===1&&m.offset===.03,m.name);
} finally {await browser.close();}

