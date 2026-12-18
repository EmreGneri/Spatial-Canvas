import {chromium} from 'playwright-core';
import {mkdirSync,writeFileSync,readdirSync} from 'node:fs';
import {createRequire} from 'node:module';
const {PNG}=createRequire(import.meta.url)('playwright-core/lib/utilsBundle');
const b=await chromium.launch({channel:'chrome',headless:true,timeout:120000});
try{
 const p=await b.newPage({viewport:{width:860,height:680}});
 p.on('console',m=>{if(/Shader Error|VALIDATE_STATUS|ERROR: 0:/.test(m.text()))console.error(m.text())});
 const errors=[];p.on('pageerror',e=>errors.push(e.message));p.on('console',m=>{if(/Shader Error|VALIDATE_STATUS|ERROR: 0:/.test(m.text())) errors.push(m.text())});
 await p.goto('http://127.0.0.1:4174/?olcum=1&inference=browser');
 const dir='.bench-tmp/profile-test/';mkdirSync(dir,{recursive:true});
 const files=['assets/AESPA-KARINA-5.webp','assets/66fe398172251d12b4d08b76c6ae827f.jpg','assets/sana.jpg','assets/kategori/manzara/'+readdirSync('assets/kategori/manzara').find(x=>x.endsWith('.jpg'))];
 for(const [index,file] of files.entries()){
  const count=await p.evaluate(()=>window.__photoMeasurements?.filter(r=>r.status==='ready').length??0);
  await p.locator('input[accept="image/*,video/*"]').setInputFiles(file);
  await p.waitForFunction(n=>window.__photoMeasurements?.filter(r=>r.status==='ready').length>n,count,{timeout:160000});
  for(const mode of ['points','ascii','neon','splat']){
  await p.evaluate(mode=>{
    const e=window.__engine;
    e.setPointsMaterial(e.renderModes.get(mode).material);
  },mode);
  await p.waitForTimeout(250);
  const results=await p.evaluate(()=>{
   const e=window.__engine,c=e.camera,m=e.cheekSurface;
   const render=()=>{
    if(e.splatObject?.mesh.visible){
     c.updateMatrixWorld();
     e.splatObject.update(c,e.splatSortModeName,e.splatMinOpacity,e.viewportPx,e.splatObject.mesh.material);
    }
    e.renderFrame();return e.renderer.domElement.toDataURL().split(',')[1]};
   return [0,.65,-.65,1,-1].map(a=>{
    c.position.set(3.5*Math.sin(a),0,3.5*Math.cos(a));c.lookAt(0,0,0);
    if(m)m.visible=false;e.cheekSurface=undefined;
    const before=render();e.cheekSurface=m;
    const after=render();
    return {a,before,after,active:m?.visible,delta:!!e.portraitDelta,face:!!e.yuzRolyefi};
   });
  });
  for(const {a,before,after,...info} of results){
   let width;
   const [old,now]=[before,after].map((s,k)=>{
    const data=Buffer.from(s,'base64');writeFileSync(dir+(mode==='points'?'':mode+'-')+index+'-'+a+'-'+k+'.png',data);
    const image=PNG.sync.read(data); width=image.width; return image.data;
   });
   let changed=0,filled=0,detached=0;
   for(let i=0;i<old.length;i+=4){
    if(Math.abs(old[i]-now[i])+Math.abs(old[i+1]-now[i+1])+Math.abs(old[i+2]-now[i+2])>3)changed++;
    if(old[i]+old[i+1]+old[i+2]<18 && now[i]+now[i+1]+now[i+2]>=18)filled++;
   }
   // A bright patch with no nearby source on the same scanline is a
   // regression even if it increases the nominal count of filled pixels.
   if(mode==='points' && index===0 && a===1){
    const rgb=(data,i)=>data[i]+data[i+1]+data[i+2];
    for(let i=0;i<old.length;i+=4){
     if(rgb(old,i)>30 || rgb(now,i)<180)continue;
     let connected=false;
     for(let dx=1;dx<=14 && dx<=(i/4)%width;dx++){
      if(rgb(old,i-4*dx)>180){connected=true;break}
     }
     if(!connected)detached++;
    }
    if(detached>3)throw Error('Detached cheek pixels: '+detached);
   }
   console.log(mode,index,a,info.active,changed,filled,detached);
   if(errors.length) throw Error(errors.join(' '));
   if((!a||index===3)&&!old.equals(now))throw Error('Unexpected foreground or landscape change');
   if(mode==='points' && index===0 && a===1 && !filled)throw Error('No cheek coverage');
  }
 }
  }
}finally{await b.close()}
