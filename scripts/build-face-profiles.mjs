import {measureProfile} from '../src/engine/reconstruction/faceProfile.ts';
import {chromium} from 'playwright-core';
import {readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const base='assets/kategori/';
const files=[],seen=new Set();
for(const dir of ['portre','selfie','ayna-selfie','vucut','_aday/portre','_aday/ayna-selfie','_aday/vucut','set/portre','set/vucut']){
 for(const name of readdirSync(base+dir)){
  if(!/\.(jpe?g|png|webp)$/i.test(name)||name.includes('yerel'))continue;
  const file=base+dir+'/'+name;
  const hash=createHash('sha256').update(readFileSync(file)).digest('hex');
  if(!seen.has(hash)){seen.add(hash);files.push(file)}
 }
}
const b=await chromium.launch({channel:'chrome',headless:true,timeout:120000});
try{
 const p=await b.newPage();await p.goto(process.argv[2]||'http://127.0.0.1:4174/');
 const rows=await p.evaluate(async files=>{
 const {yuzNoktalari}=await import('/src/engine/vision/yuzTespit.ts');
 const rows=[];
 for(const file of files){
  const img=new Image();img.src='/'+file;try{await img.decode()}catch{continue}
  const w=img.naturalWidth,h=img.naturalHeight;
  let result=await yuzNoktalari(img);
  if(result){rows.push({file,w,h,pts:result.noktalar});continue}
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=512;
  const ctx=canvas.getContext('2d');
  search: for(const scale of [.65,.34]){
   const size=Math.min(w,h)*scale;
   for(const y of [0,.23,.49]) for(const x of [.5,.2,.8]){
    ctx.drawImage(img,(w-size)*x,(h-size)*y,size,size,0,0,512,512);
    result=await yuzNoktalari(canvas);
    if(result && result.noktalar.every(p=>p.x>0&&p.x<1&&p.y>0&&p.y<1)){
     rows.push({file,w:512,h:512,pts:result.noktalar});break search;
    }
   }
  }
 }
 return rows;
 },files);
 console.log('unique',files.length,'detected',rows.length);
const profiles=rows.map(({pts,w,h})=>measureProfile(pts,w/h)).filter(Boolean)
  .map(({shape,curve})=>({shape,curve}));
if(profiles.length<10) throw Error('Too few usable profiles');
writeFileSync('src/engine/reconstruction/faceProfiles.json',
  JSON.stringify(profiles,(_,v)=>typeof v==='number'?Number(v.toFixed(4)):v).replaceAll('},{','},\n{')+'\n');
}finally{await b.close()}
