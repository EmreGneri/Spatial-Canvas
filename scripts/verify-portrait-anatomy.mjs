import assert from 'node:assert/strict';
import { portraitCorrection } from '../src/engine/reconstruction/portraitAnatomy.ts';
const w=120,h=80;
const depth=new Float32Array(w*h).fill(.15);
const rel=new Float32Array(w*h), agirlik=new Float32Array(w*h);
for(let y=20;y<60;y++) for(let x=30;x<90;x++){
  const i=y*w+x;
  agirlik[i]=1;
  rel[i]=7*Math.exp(-((x-60)**2+(y-40)**2)/40)+(y-40)*.08;
  depth[i]=.75+rel[i]/h;
}
const cheek=40*w+45, nose=40*w+60;
depth[cheek]+=.12;
const saved=depth.slice();
const change=portraitCorrection(depth,w,h,{rel,agirlik},3.5);
assert.deepEqual(depth,saved);
const z=i=>depth[i]+change[i]/2;
assert.ok(Math.abs(z(cheek)-z(cheek+1))<.01);
assert.ok(z(nose)-z(cheek)>.06 && z(nose)-z(cheek)<.085);
assert.ok(z(50*w+60)>z(30*w+60),'head tilt preserved');
assert.ok(change.every((v,i)=>Number.isFinite(v) && (agirlik[i]>0 || v===0)));
agirlik.fill(0);
assert.equal(portraitCorrection(depth,w,h,{rel,agirlik},3.5),null);
const mask = new Float32Array(w*h);
rel.fill(0);
for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const i=y*w+x;
  if(y>=5&&y<22&&x>=50&&x<66) agirlik[i]=1;
  if(y>40 && x>=51&&x<60) mask[i]=1;
  depth[i]=.15+Math.max(0,y-35)*.018;
}
const contact=portraitCorrection(depth,w,h,{rel,agirlik},3.5,mask);
const corrected=i=>depth[i]+contact[i]/2;
assert.ok(corrected(78*w+55)<depth[78*w+55]-.15);
for(let y=41;y<h;y++){
  const i=y*w+55;
  assert.ok(corrected(i)>corrected(i-w),'depth order preserved');
  assert.equal(corrected(i),corrected(i+6),'no seam at the mask');
}
mask.fill(0);
const isolated=portraitCorrection(depth,w,h,{rel,agirlik},3.5,mask);
assert.equal(isolated[78*w+55],0,'no correction without contact evidence');
console.log('PASS portrait proportions, cheek outlier, head tilt, background, missing face');
