import assert from 'node:assert/strict';
import { refineMovingMask } from '../src/engine/vision/movingMask.ts';
import { alignPresentedMask } from '../src/engine/vision/presentedMask.ts';

const width=384,height=216;
function pose(lift,pan=0) {
  const data=new Float32Array(width*height), rgba=new Uint8ClampedArray(data.length*4);
  for(let i=0;i<data.length;i++){
    const x=i%width-pan, y=Math.floor(i/width);
    const body=x>92&&x<201&&y>31&&y<202;
    const arm=x>=201&&x<304&&Math.abs(y-120+lift*(x-201)/103)<8;
    const hand=(x-304)**2+(y-120+lift)**2<14**2;
    data[i]=+(body||arm||hand);
    const t=(x*7+y*3)%17;
    rgba.set(body?[58+t,86+t,112+t,255]:arm||hand?[206+t,148+t,101+t,255]:[33,34,38,255],i*4);
  }
  return {data,width,height,colorFrame:{width,height,data:rgba},mediaTime:0};
}
const source=pose(0), saved=source.data.slice();
for(const [lift,pan] of [[24,0],[-36,0],[48,8],[-54,-8]]){
  const target=pose(lift,pan);
  const shift=alignPresentedMask(source,target.colorFrame,.08);
  assert.ok(shift,'body tracking lost');
  const move=Math.round(shift.dx*width);
  const out=refineMovingMask(source,target.colorFrame,shift.dx,shift.dy);
  let errors=0,before=0,bodyErrors=0;
  for(let i=0;i<source.data.length;i++){
    if(i%width<40 || i%width>350)continue;
    before+=+(source.data[i]!==target.data[i+move]);
    errors+=+(out.data[i]!==target.data[i+move]);
    if(i%width<200)bodyErrors+=+(out.data[i]!==source.data[i]);
  }
  console.log({lift,pan,move,before,errors,bodyErrors});
  assert.ok(errors<before*.2);
  assert.equal(bodyErrors,0);
}
assert.equal(refineMovingMask(source,source.colorFrame,0,0),source);
assert.deepEqual(source.data,saved);
