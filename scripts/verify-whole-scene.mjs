// Three independent objects and a background plane must all survive the default scene.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { Vector3 } from 'three';
registerHooks({resolve(s,c,next) {
  if (s.startsWith('.') && !/\.(ts|js|mjs|json)$/.test(s)) {
    try { return next(s+'.ts',c); } catch { /* regular resolution */ }
  }
  return next(s,c);
}});
const { Engine } = await import('../src/engine/Engine.ts');
const {createHomeTexture,createImageColorTexture,POSITION_TEXTURE_SIZE:n} = await import('../src/engine/buffers.ts');
const width=128, height=72, depth=new Float32Array(width*height).fill(.2);
const mask=new Float32Array(depth.length);
for (let i=0;i<depth.length;i++) {
  const x=i%width, y=Math.floor(i/width);
  if (y<12 || y>=60) continue;
  if (x>=4 && x<28) depth[i]=.4;
  if (x>=48 && x<80) { depth[i]=.8; mask[i]=1; }
  if (x>=100 && x<124) depth[i]=.6;
}
const saved=depth.slice();
const results=[];
for (const video of [false,true]) {
  const engine=Object.assign(Object.create(Engine.prototype), {
    objectSeparation:false, layerGap:0, layerVisible:new Vector3(1,1,1),
    layers:null, layerTexture:null, layerInput:null, homeTexture:createHomeTexture(),
    videoTexture:video ? {image:{videoWidth:width,videoHeight:height}} : null,
    photoData:video ? null : new Float32Array(depth.length*3).fill(.5),
    photoWidth:width,photoHeight:height,imageColorTexture:createImageColorTexture(),
    camera:{fov:60,aspect:1.5}, simulation:{seedFrom(){},setHome(){}},
    renderModeName:'points', gaussianSource:'point-cloud',setShellGeometry(){},refreshGaussians(){},
  });
  if (!video) engine.setSahneDerinligi(depth);
  engine.setDepth(video?depth:new Float32Array(depth.length).fill(.99),width,height,video?undefined:mask,width,height);
  const pos=engine.homeTexture.image.data;
  const probes=[1,16,112,64].map(x=>pos[4*(n*n/2+Math.floor((x+.5)*n/width))+2]);
  let opaque=0;
  for(let k=0;k<pos.length;k+=4) if(pos[k+3]===1) opaque++;
  results.push({video,opaque,probes});
  assert.deepEqual(depth,saved);
}
console.log(results);
for (const {opaque,probes} of results) {
  assert.equal(opaque,n*n);
  for(let i=1;i<4;i++) assert.ok(probes[i]-probes[i-1]>.4,'each depth plane has distinct relief');
}
assert.deepEqual(results[0].probes,results[1].probes);

