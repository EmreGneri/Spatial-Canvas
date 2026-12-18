import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tarayiciOturumu } from './tarayici-oturumu.mjs';
const dir = '.bench-tmp/scene-reveal';
mkdirSync(dir,{recursive:true});
const session = await tarayiciOturumu({ chrome:true, basli:true,
  vite:{ server:{ host:'127.0.0.1',port:0,hmr:false,watch:null } } });
try {
  const { page } = session;
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if (/Shader Error|VALIDATE_STATUS|ERROR: 0:/.test(m.text())) errors.push(m.text());});
  await page.route('https://**', route=>route.abort());
  await page.goto(session.url('/?olcum=1&inference=browser'));
  const upload = page.locator('input[accept="image/*,video/*"]');
  for (const [label,file] of [['photo','assets/thumbnail.jpg'],['video','assets/test-clips/forest-3679072.mp4']]) {
    await upload.setInputFiles(file);
    if (label==='photo') {
      await page.waitForFunction(()=>window.__photoMeasurements?.some(r=>r.status==='ready'),null,{timeout:180000});
    } else {
      await page.waitForFunction(()=>window.__engine?.pointsMaterial.uniforms.uImageTexture.value?.isVideoTexture &&
        window.__engine.currentDepthTexture && window.__engine.videoElement?.currentTime>1,null,{timeout:120000});
      await page.waitForTimeout(3500);
    }
    const {stats,frames}=await page.evaluate(()=>{
      const e=window.__engine, data=e.homeTexture.image.data;
      if(e.objectSeparation || e.videoSamplingWindow) throw Error('Unexpected subject crop');
      let visible=0,min=Infinity,max=-Infinity;
      for(let i=0;i<data.length;i+=4) {
        if(data[i+3]<=0) continue;
        visible++;
        min=Math.min(min,data[i+2]); max=Math.max(max,data[i+2]);
      }
      const camera=e.camera, start=camera.position.clone(), rotation=camera.quaternion.clone();
      try {
        const frames=[0,.22,.22,-.22,.4,0].map((a,i)=>{
          camera.position.set(3.5*Math.sin(a),0,3.5*Math.cos(a));
          camera.lookAt(0,0,0);
          if (i === 2) e.revealSurface.material.visible = false;
          e.renderFrame();
          if (i === 2) e.revealSurface.material.visible = true;
          if (!!e.revealSurface?.visible !== (a !== 0)) throw Error('Incorrect fill state');
          if (!!e.occlusion?.points.visible !== (a !== 0)) throw Error('Incorrect scene occlusion state');
          return e.renderer.domElement.toDataURL('image/png').split(',')[1];
        });
        return {stats:{visible,total:data.length/4,min,max},frames};
      } finally {camera.position.copy(start);camera.quaternion.copy(rotation);}
    });
    console.log(label,JSON.stringify(stats));
    const names=['front','angle','without','left','wide','return'];
    frames.forEach((data,i)=>writeFileSync(dir+'/'+label+'-'+names[i]+'.png',Buffer.from(data,'base64')));
    assert.notEqual(frames[1],frames[2],'fill must affect exposed areas');
    assert.ok(stats.visible>stats.total*.9 && stats.max-stats.min>.15);
    if(label==='photo'){
      await page.getByTitle('Özneyi öne çıkar',{exact:true}).click();
      await page.waitForFunction(()=>window.__engine.objectSeparation);
      await page.getByTitle('Tüm sahneyi göster',{exact:true}).click();
      await page.waitForFunction(()=>!window.__engine.objectSeparation);
    }
  }
  assert.deepEqual(errors,[]);
} finally { await session.kapat(); }
