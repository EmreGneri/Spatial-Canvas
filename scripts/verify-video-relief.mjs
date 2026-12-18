import assert from 'node:assert/strict';
import { videoRelief } from '../src/engine/reconstruction/videoRelief.ts';

const w=192,h=120,n=w*h;
const plane=Float32Array.from({length:n},(_,i)=>.2+.002*(i%w)+.001*Math.floor(i/w));
assert.deepEqual(videoRelief(plane,w,h),plane);
const edge=Float32Array.from(plane,(_,i)=>i%w<96?.2:.8);
assert.deepEqual(videoRelief(edge,w,h),edge);
const dome=Float32Array.from(plane,(_,i)=>.5+.15*Math.exp(-((i%w-96)**2+(Math.floor(i/w)-60)**2)/64));
const saved=dome.slice(), out=videoRelief(dome,w,h);
assert.deepEqual(dome,saved);
const mid=60*w+96;
assert.ok(out[mid]>dome[mid]+.01);
assert.ok(out.every((v,i)=>Math.abs(v-dome[i])<.01501 && v>=0 && v<=1));
console.log('PASS plane, step, bounded curvature, immutable source',dome[mid],out[mid]);
