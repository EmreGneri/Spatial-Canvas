import assert from 'node:assert/strict';
import { alignPresentedMask, createPresentedMaskTracker } from '../src/engine/vision/presentedMask.ts';

const width=192,height=108;
function frame(dx,dy) {
  const data=new Uint8ClampedArray(width*height*4);
  for(let y=24;y<80;y++)for(let x=40;x<96;x++){
    const i=((y+dy)*width+x+dx)*4;
    data.fill(50+(x*13+y*3)%180,i,i+3);
  }
  return {data,width,height};
}
const captured=Float32Array.from({length:width*height},(_,i)=>+(i%width>=40&&i%width<96&&(i/width|0)>=24&&(i/width|0)<80));
const source={data:captured,width,height,colorFrame:frame(0,0),mediaTime:1};
const saved=captured.slice();
for(const [dx,dy] of [[0,0],[6,2],[12,4],[18,6],[-10,-4]]){
  const shift=alignPresentedMask(source,frame(dx,dy),1.12);
  assert.ok(shift);
  assert.ok(Math.abs(shift.dx*width-dx)<=2 && Math.abs(shift.dy*height-dy)<=2);
}
assert.deepEqual(saved,captured);
assert.equal(alignPresentedMask(source,frame(0,0),.5),null);
assert.equal(alignPresentedMask(source,{...frame(0,0),data:new Uint8ClampedArray(width*height*4)},1.1),null);
let reads=0, current=source, image=frame(12,4);
const video={readyState:2,seeking:false};
const events=[];
globalThis.document={createElement:()=>({getContext:()=>({
  canvas:{},drawImage(){},getImageData(){reads++;return image;}
})})};
const update=createPresentedMaskTracker(video,()=>({...current}),(...args)=>events.push(args));
update(1.12,4);
update(1.12,4);
assert.equal(reads,1);
assert.equal(events[0][1]*width,12);
// A refreshed capture on the same decoded frame must reset the motion.
current={...source,colorFrame:image,mediaTime:1.12};
update(1.12,4);
assert.equal(events[1][1],0);
assert.equal(reads,1,'same decoded frame uses the first readback');
image=frame(18,6);
update(1.14,5);
assert.ok(Math.abs(events[2][1]*width-6)<=2);
video.seeking=true;
update(0,5);
assert.deepEqual(events[3],[null,0,0,false]);
const captures=[];
const bootstrap=createPresentedMaskTracker(video,()=>null,()=>assert.fail('no mask yet'),
  (frame,time)=>captures.push([frame,time]),()=>({width,height}));
bootstrap(1.1,6);
assert.equal(captures.length,0,'no stale worker input while seeking');
video.seeking=false;
bootstrap(1.2,7);
assert.deepEqual(captures,[[image,1.2]],'capture before depth is available');
const requests=[];
const follow=createPresentedMaskTracker(video,()=>current,()=>{},(_,t)=>requests.push(t));
follow(1.21,8);
current={...current,mediaTime:1.21};
follow(1.22,8);
follow(1.25,9);
assert.deepEqual(requests,[1.21,1.25],'a completed job must not resubmit the same decoded frame');
delete globalThis.document;
console.log('PASS delayed mask follows motion without drift, rejects future frames and lost tracks');
