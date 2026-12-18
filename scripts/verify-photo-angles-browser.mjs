import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tarayiciOturumu } from './tarayici-oturumu.mjs';
import { createRequire } from 'node:module';
const { PNG } = createRequire(import.meta.url)('playwright-core/lib/utilsBundle');

const files = process.argv.slice(2).filter(f=>!f.startsWith('--'));
assert.ok(files.length, 'Pass one or more local photo paths');
const anatomy = process.argv.includes('--anatomy');
const root = process.env.PHOTO_VERIFY_ROOT ?? (anatomy ? '.bench-tmp/photo-anatomy' : '.bench-tmp/photo-angles');
const baseline = process.argv.includes('--baseline');
const dir = root + (baseline ? '/before' : '/after');
mkdirSync(dir,{recursive:true});
const session = await tarayiciOturumu({chrome:true,basli:true,
  vite:{server:{host:'127.0.0.1',port:0,hmr:false,watch:null}}});
try {
  const {page} = session;
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if (/Shader Error|VALIDATE_STATUS|ERROR: 0:/.test(m.text())) errors.push(m.text());});
  await page.route('https://**',route=>route.abort());
  await page.goto(session.url('/?olcum=1&inference=browser'));
  for (const [index,file] of files.entries()) {
    const count = await page.evaluate(()=>window.__photoMeasurements?.filter(r=>r.status==='ready').length ?? 0);
    await page.locator('input[accept="image/*,video/*"]').setInputFiles(file);
    await page.waitForFunction(n=>window.__photoMeasurements?.filter(r=>r.status==='ready').length>n,count,{timeout:180000});
    const frames = await page.evaluate((anatomy)=>{
      const e = window.__engine, c = e.camera;
      if (e.objectSeparation || e.videoTexture) throw Error('Expected full photo');
      const start=c.position.clone(), rotation=c.quaternion.clone();
      try {
        return [0,.22,-.22,.4,0,...(anatomy ? [-.4,.6,-.6] : [])].map(a=>{
          c.position.set(3.5*Math.sin(a),0,3.5*Math.cos(a));
          c.lookAt(0,0,0);
          e.renderFrame();
          if (!!e.revealSurface?.visible !== (a!==0)) throw Error('Incorrect fill state');
          return e.renderer.domElement.toDataURL('image/png').split(',')[1];
        });
      } finally {c.position.copy(start);c.quaternion.copy(rotation);}
    },anatomy);
    if (anatomy) console.log('Face geometry',await page.evaluate(async ()=>{
      const e=window.__engine, r=e.yuzRolyefi, d=e.layerInput;
      if(!r || !d) return null;
      const {width:w,height:h,depth}=d;
      const delta=e.portraitDelta ? (await import('/src/engine/reconstruction/portraitAnatomy.ts'))
        .portraitCorrection(depth,w,h,r,3.5,e.lastFgMask) : null;
      const z=i=>depth[i]+(delta?.[i]??0)/2;
      let count=0,steps=0,peak=0,mean=0,energy=0;
      for(let i=1;i<depth.length-1;i++) {
        if(r.agirlik[i]<.9 || r.agirlik[i-1]<.9 || r.agirlik[i+1]<.9) continue;
        count++; mean+=z(i);
        const slope=Math.abs(z(i)-z(i-1))*h;
        if(slope>2) steps++;
        peak=Math.max(peak,slope);
        energy+=Math.abs(z(i-1)+z(i+1)-2*z(i))*h;
      }
      return {w,h,count,steps,peak,mean:mean/count,roughness:energy/count};
    }));
    const names=['front','right','left','wide','return','wide-left','far-right','far-left'];
    if (anatomy && process.argv.includes('--inspect')) {
      const samples=await page.evaluate(()=>{
        const e=window.__engine,d=e.layerInput;
        const bytes=a=>{
          let s='';
          for(let i=0;i<a.length;i+=16384) s+=String.fromCharCode(...a.subarray(i,i+16384));
          return btoa(s);
        };
        return {depth:bytes(Uint8Array.from(d.depth,x=>Math.round(x*255))),
          mask:e.lastFgMask ? bytes(Uint8Array.from(e.lastFgMask,x=>Math.round(x*255))) : null,
          face:bytes(Uint8Array.from(e.yuzRolyefi.agirlik,x=>Math.round(x*255)))};
      });
      for(const [key,data] of Object.entries(samples)) if(data)
        writeFileSync(dir+'/'+index+'-'+key+'.bin',Buffer.from(data,'base64'));
    }
    frames.forEach((data,i)=>writeFileSync(dir+'/'+index+'-'+names[i]+'.png',Buffer.from(data,'base64')));
    const pixels = i=>PNG.sync.read(Buffer.from(frames[i],'base64')).data;
    const front=pixels(0), returned=pixels(4);
    assert.ok(front.every((v,i)=>Math.abs(v-returned[i])<=1),'front changed after orbit');
    assert.notEqual(frames[1],frames[2],'expected parallax');
    const ref=root+'/before/'+index+'-front.png';
    if (!baseline && existsSync(ref)) {
      const original=PNG.sync.read(readFileSync(ref)).data;
      assert.equal(original.length,front.length);
      const maxError=front.reduce((m,v,i)=>Math.max(m,Math.abs(v-original[i])),0);
      console.log('Front maximum channel difference',maxError);
      assert.ok(maxError<=1);
    }
    console.log('Captured photo',index);
  }
  assert.deepEqual(errors,[]);
} finally {await session.kapat();}
