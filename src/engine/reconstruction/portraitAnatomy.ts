import { TORN_GLSL } from '../../shaders/sourceColor.ts';
import type { YuzRolyefi } from './yuzRolyef.ts';

/** Recover the face mesh's proportions in the plane of the head. The input
 * relief is in source pixels, while XY shrinks along the camera ray. Keep
 * the original subject distance and avoid reintroducing depth-model edges
 * as ridges on the cheeks. Return world Z offsets only inside the face. */
export function portraitCorrection(depth: Float32Array, w: number, h: number,
  face: Pick<YuzRolyefi,'rel'|'agirlik'>, distance: number,
  mask?: Float32Array | null): Float32Array | null {
  const {rel,agirlik} = face;
  if (rel.length!==w*h || agirlik.length!==w*h || depth.length!==w*h || !(distance>1)) return null;
  const anchors: number[]=[];
  for(let i=0;i<depth.length;i++) {
    if(agirlik[i]>=.999 && Number.isFinite(depth[i]+rel[i])) anchors.push(depth[i]-rel[i]/h);
  }
  if(anchors.length<16) return null;
  anchors.sort((a,b)=>a-b);
  const center=anchors[anchors.length>>1];
  // A distant face occupies fewer depth samples. Increasing its relief
  // would also amplify steep eyelid and lip edges at this resolution.
  const scale=Math.min(1,1-(2*center-1)/distance)/h;
  const delta=new Float32Array(w*h);
  const radius = anchors.length<9000 ? 2 : 1;
  for(let i=0;i<depth.length;i++) {
    const a=agirlik[i];
    if(!(a>0) || !Number.isFinite(rel[i]+depth[i])) continue;
    const x=i%w,y=Math.floor(i/w);
    let sum=0,mass=0;
    // Smooth across tiny gaps in the facial triangulation without sampling
    // the hair, background or neck. A linear head tilt survives this kernel.
    for(let j=Math.max(0,y-radius);j<=Math.min(h-1,y+radius);j++){
      for(let k=Math.max(0,x-radius);k<=Math.min(w-1,x+radius);k++){
        const q=j*w+k;
        if(!Number.isFinite(rel[q])) continue;
        const weight=agirlik[q]*(radius+1-Math.abs(j-y))*(radius+1-Math.abs(k-x));
        sum+=rel[q]*weight; mass+=weight;
      }
    }
    const target=center+scale*sum/mass;
    const residual=depth[i]-target;
    const detail=.25*Math.tanh(residual*h)/h;
    const blend=a*a*(3-2*a);
    delta[i]=2*blend*(Math.max(0,Math.min(1,target+detail))-depth[i]);
  }
  if (mask?.length===depth.length) constrainContactPlane(delta,depth,mask,agirlik,w,h,center);
  return delta;
}

/** A narrow foreground touching a steep floor can inherit the entire floor
 * gradient. Require support on both sides of the mask over multiple rows.
 * Map the shared near tail monotonically so the floor cannot overtake fingers. */
function constrainContactPlane(delta:Float32Array, depth:Float32Array, mask:Float32Array,
  face:Float32Array,w:number,h:number,center:number) {
  let width=0, bottom=0;
  for(let y=0;y<h;y++){
    let count=0;
    for(let i=y*w;i<(y+1)*w;i++) if(face[i]>.9) count++;
    if(count) { width=Math.max(width,count); bottom=y; }
  }
  if(width<12) return;
  const span=width/h;
  const knee=center+1.15*span;
  if(knee+span>=1) return;
  let support=0, peak=knee;
  for(let y=bottom+1;y<h;y++){
    let matches=0;
    for(let i=y*w+1;i<(y+1)*w;i++){
      if((mask[i]>.5)===(mask[i-1]>.5) || depth[i]<knee || Math.abs(depth[i]-depth[i-1])>.025) continue;
      matches++;
      peak=Math.max(peak,depth[i]);
    }
    if(matches>=2) support++;
  }
  if(support<width*.22 || peak-knee<span) return;
  for(let y=bottom+1;y<h;y++){
    const t=Math.min(1,(y-bottom)/width);
    const blend=t*t*(3-2*t);
    for(let i=y*w;i<(y+1)*w;i++){
      const d=depth[i]-knee;
      if(d<=0) continue;
      const bounded=span*Math.tanh(d/span);
      delta[i]=2*blend*.8*(bounded-d);
    }
  }
}

export const PORTRAIT_POSITION = /* glsl */ `
  ${TORN_GLSL}
  uniform sampler2D uPortraitDelta;
  uniform float uPortraitWeight;
  vec4 portraitPosition(vec2 coord) {
    vec4 p = texture2D(uPositions, coord);
    if (uPortraitWeight > 0.0) p.z += texture2D(uPortraitDelta,coord).r * uPortraitWeight;
    // The cloud bridges its own small gaps, so it keeps more of the subject's side than the other modes.
    if (uReveal > 0.0 && tornAt(coord, p.z, 0.14) > 0.5) p.w = 0.0;
    return p;
  }
`;

/** ASCII and Neon: a photo's flat grid placed on the reference camera's rays, as in the point cloud,
 * so the front view is the photo itself. Zero distance (video, calibrated photos) keeps the position. */
export const PHOTO_RAY_POSITION = /* glsl */ `
  ${PORTRAIT_POSITION}
  uniform float uPhotoRayDistance;
  vec3 photoRayPosition(vec2 coord) {
    vec3 p = portraitPosition(coord).xyz;
    if (uPhotoRayDistance > 0.0) p.xy *= 1.0 - p.z / uPhotoRayDistance;
    return p;
  }
`;
