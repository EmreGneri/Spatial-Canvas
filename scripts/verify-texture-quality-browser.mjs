// Evaluate the actual point shader before post effects, on a fixed plane.
// Flat patch variation, subpixel shimmer and line contrast are independent gates.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tarayiciOturumu } from './tarayici-oturumu.mjs';
const session = await tarayiciOturumu({ chrome:true, basli:true,
  vite:{ server:{ host:'127.0.0.1',port:0,hmr:false,watch:null } } });
try {
  const { page } = session;
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/__texture_quality', r=>r.fulfill({contentType:'text/html',body:'<title>Point quality</title>'}));
  await page.goto(session.url('/__texture_quality'));
  const stats = await page.evaluate(async () => {
    const { createPointCloudMaterial } = await import('/src/shaders/pointCloudMaterial.ts');
    const { createHomeTexture, createImageColorTexture, POSITION_TEXTURE_SIZE:n } = await import('/src/engine/buffers.ts');
    const T = await import('/node_modules/three/build/three.module.js');
    const size = 768, renderer = new T.WebGLRenderer();
    renderer.setSize(size,size);
    const scene = new T.Scene(), cam = new T.PerspectiveCamera(60,1,.1,50);
    const mat = createPointCloudMaterial(), u = mat.uniforms;
    const home = createHomeTexture(), colors = createImageColorTexture();
    const geo = new T.BufferGeometry(), uv = new Float32Array(n*n*2);
    for (let i=0;i<n*n;i++) {
      const x=(i%n+.5)/n, y=(Math.floor(i/n)+.5)/n;
      uv.set([x,y],2*i);
      home.image.data.set([2*x-1,1-2*y,0,1],4*i);
      // Flat left half and 6-texel bars on the right.
      const v = x<.5 ? 76 : (Math.floor(i%n/6)%2 ? 106 : 48);
      colors.image.data.set([v,v,v,255],4*i);
    }
    geo.setAttribute('aUv',new T.BufferAttribute(uv,2));
    geo.setAttribute('position',new T.BufferAttribute(new Float32Array(n*n*3),3));
    const points = new T.Points(geo,mat); points.frustumCulled = false; scene.add(points);
    u.uPositions.value=home; u.uImageTexture.value=colors; u.uHasImage.value=1;
    u.uViewportHeightPx.value=size;
    u.uLightStrength.value=u.uFresnelStrength.value=0;
    const gl = renderer.getContext();
    const read = (x) => {
      cam.position.set(x,0,3.5);
      renderer.render(scene,cam);
      const data = new Uint8Array(96*96*4);
      gl.readPixels(size/2-120,size/2-48,96,96,gl.RGBA,gl.UNSIGNED_BYTE,data);
      return data.filter((_,i)=>i%4===0);
    };
    const mean=a=>a.reduce((s,v)=>s+v,0)/a.length;
    const test=(video,jitter,softness=.5)=>{
      u.uBrightness.value=video ? .22 : 1;
      u.uSoftness.value=softness;
      u.uPointSize.value=6;
      u.uVideoFootprint.value=video;
      u.uSizeJitter.value=jitter;
      const a=read(0), m=mean(a), b=read(.002);
      const cv=Math.sqrt(mean(Array.from(a,v=>(v-m)**2)))/m;
      const shimmer=mean(Array.from(a,(v,i)=>Math.abs(v-b[i])))/m;
      const bars = new Uint8Array(96*96*4);
      gl.readPixels(size/2+24,size/2-48,96,96,gl.RGBA,gl.UNSIGNED_BYTE,bars);
      const columns=Array.from({length:96},(_,x)=>mean(Array.from({length:96},(_,y)=>bars[(y*96+x)*4]))).sort((x,y)=>x-y);
      return {video,jitter,softness,mean:m,cv,shimmer,contrast:(columns[85]-columns[10])/(columns[85]+columns[10])};
    };
    const output = [0,1].map(video=>{
      u.uTextureQuality.value=0;
      const previous=test(video,.3);
      u.uTextureQuality.value=1;
      return [previous,test(video,.3)];
    });
    // A depth discontinuity at the center used to make upper/lower
    // silhouette edges jump even with a stationary, frontal camera.
    u.uVideoFootprint.value=1;
    u.uBrightness.value=.22;
    u.uTextureQuality.value=1;
    for (let i=0;i<n*n;i++) home.image.data[i*4+2] = i%n<n/2 ? -.8 : .8;
    home.needsUpdate = true;
    const edgeShift = distance=>{
      u.uVideoRayDistance.value=distance;
      read(0);
      const top = x=>{
        const data = new Uint8Array(size*4);
        gl.readPixels(x,0,1,size,gl.RGBA,gl.UNSIGNED_BYTE,data);
        return data.findIndex((v,i)=>i%4===0 && v>3)/4;
      };
      return Math.abs(top(300)-top(470));
    };
    const edges=[edgeShift(0),edgeShift(3.5)];
    home.dispose(); colors.dispose(); geo.dispose(); mat.dispose(); renderer.dispose();
    return { output, edges };
  });
  console.log(JSON.stringify(stats));
  assert.deepEqual(errors,[]);
  assert.ok(stats.edges[0]>30 && stats.edges[1]<=1);
  for (const row of stats.output) {
    const old=row[0], current=row.at(-1);
    assert.ok(current.cv < old.cv*.8 && current.shimmer < old.shimmer*.85);
    assert.ok(Math.abs(current.mean/old.mean-1)<.06 && current.contrast>old.contrast*.95);
  }
  if (process.argv.includes('--real')) {
    const dir = '.bench-tmp/texture-comparison';
    mkdirSync(dir,{recursive:true});
    await page.route('https://**', route=>route.abort());
    await page.goto(session.url('/?olcum=1&inference=browser'));
    const upload = page.locator('input[accept="image/*,video/*"]');
    for (const [label,file] of [['photo','assets/thumbnail.jpg'],['video','assets/test-clips/forest-3679072.mp4']]) {
      if (label==='photo' && process.argv.includes('--clip-only')) continue;
      await upload.setInputFiles(file);
      if (label==='photo') {
        await page.waitForFunction(()=>window.__photoMeasurements?.some(r=>r.status==='ready'),null,{timeout:180000});
      } else {
        await page.waitForFunction(()=>window.__engine?.pointsMaterial.uniforms.uImageTexture.value?.isVideoTexture &&
          window.__engine?.currentDepthTexture && window.__engine.videoElement?.currentTime>1,null,{timeout:120000});
        await page.waitForTimeout(3000);
      }
      const captures = await page.evaluate(()=>{
        const engine=window.__engine;
        const u=engine.pointsMaterial.uniforms;
        if (u.uTextureQuality.value!==1) throw Error('Quality path inactive');
        const canvas=engine.renderer.domElement;
        const distance=u.uVideoRayDistance.value;
        return [0,1].map(enabled=>{
          u.uVideoRayDistance.value=distance*enabled;
          u.uTextureQuality.value=enabled;
          engine.renderFrame();
          return canvas.toDataURL('image/png').split(',')[1];
        });
      });
      captures.forEach((data,i)=>writeFileSync(dir+'/'+label+'-'+i+'.png',Buffer.from(data,'base64')));
      console.log('Captured',label);
    }
    assert.deepEqual(errors,[]);
  }
} finally { await session.kapat(); }

