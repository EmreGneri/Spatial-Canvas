import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {readFileSync} from 'node:fs';
const b=await chromium.launch({channel:'chrome',headless:true,timeout:120000});
try{
 const p=await b.newPage({viewport:{width:1000,height:680}});
 p.setDefaultTimeout(120000);
 await p.goto(new URL('/?olcum=1&inference=browser',process.argv[2]).href);
 const results=await p.evaluate(async src=>{
 const {loadPersonMaskWorker}=await import('/src/engine/vision/personMask.ts');
 const {refineMovingMask}=await import('/src/engine/vision/movingMask.ts');
 const {alignPresentedMask}=await import('/src/engine/vision/presentedMask.ts');
 const img=new Image();img.src=src;await img.decode();
 const c=document.createElement('canvas'),w=c.width=308,h=c.height=384;
 const ctx=c.getContext('2d');ctx.drawImage(img,0,0,w,h);
 const worker=await loadPersonMaskWorker('selfie');
 const colorFrame=ctx.getImageData(0,0,w,h);
 const mask=await worker.segment(colorFrame);
 const anchor={...mask,colorFrame,mediaTime:0};
 const results=[];
 // A known row-dependent translation moves the hand region, leaving the
 // face stationary. Compare to the original segmentation moved by that field.
 for(const delta of [12,-18,28,-36,48,-54]){
 const target=new ImageData(w,h),label=new Uint8Array(w*h);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
 const i=y*w+x;
 const shift=Math.round(delta*Math.min(1,Math.max(0,(y-168)/83)));
 const a=y*w+Math.max(0,Math.min(w-1,x-shift));
 target.data.set(colorFrame.data.subarray(a*4,a*4+4),i*4);
 label[i]=+(mask.data[a]>=.5);
 }
 const shift=alignPresentedMask(anchor,target,.125);
 if(!shift){results.push({delta,lost:true});continue}
 const dx=Math.round(shift.dx*w),dy=Math.round(shift.dy*h);
 const t=performance.now();
 const corrected=refineMovingMask(anchor,target,shift.dx,shift.dy);
 const ms=performance.now()-t;
 let before=0,after=0,head=0;
 for(let y=4;y<h-4;y++)for(let x=4;x<w-4;x++){
 const i=y*w+x,j=i-dx-dy*w;
 if(y<155)head+= +(label[i]!==+(corrected.data[j]>=.5));
 if(y<192)continue;
 before+= +(label[i]!==+(mask.data[j]>=.5));
 after+= +(label[i]!==+(corrected.data[j]>=.5));
 }
 results.push({delta,dx,dy,before,after,head,ms});
 }
 return results;
 },'data:image/jpeg;base64,'+readFileSync('assets/66fe398172251d12b4d08b76c6ae827f.jpg').toString('base64'));
 console.table(results);
 for(const r of results){
   assert.ok(!r.lost && r.after<r.before*.4, 'motion should improve at '+r.delta);
   assert.equal(r.head,0,'the head must remain still');
 }
}finally{await b.close()}
