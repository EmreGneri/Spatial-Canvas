import type { MaskAnchor } from './presentedMask.ts';

// Match a newly covered patch with a vacated patch of the same foreground
// colour. Work in the capture's coordinates after removing camera/body motion.
// No persistent warping: every decoded frame starts with the model silhouette.
export function refineMovingMask(anchor: MaskAnchor, current: ImageData, dx: number, dy: number) {
  const { width: w, height: h, colorFrame, data: mask } = anchor;
  if (w !== current.width || h !== current.height || w !== colorFrame.width || h !== colorFrame.height
    || w * h > 180000 || mask.length !== w * h) return anchor;
  const sx = Math.round(dx*w), sy = Math.round(dy*h);
  const x0 = Math.max(0,-sx), x1 = Math.min(w,w-sx);
  const y0 = Math.max(0,-sy), y1 = Math.min(h,h-sy);
  const src = colorFrame.data, dst = current.data, shift = 4*(sy*w+sx);
  const radius = Math.round(Math.max(w,h)*0.18);
  const stride = Math.ceil(w/8);
  const bins = new Int32Array(stride*Math.ceil(h/8)*2);
  const changed: number[] = [];
  // The strongest change in each 8x8 cell represents the entering/leaving
  // colour. Subtle changes and video compression noise keep the original mask.
  const strength = new Uint16Array(bins.length);
  for (let y=y0; y<y1; y++) for (let x=x0; x<x1; x++) {
    const i=y*w+x, a=4*i, b=a+shift;
    const delta = Math.abs(src[a]-dst[b])+Math.abs(src[a+1]-dst[b+1])+Math.abs(src[a+2]-dst[b+2]);
    if (delta < 86) continue;
    const cell = 2*((y>>3)*stride+(x>>3)) + +(mask[i]>=0.5);
    if (delta > strength[cell]) { strength[cell]=delta; bins[cell]=i+1; }
    changed.push(i);
    if (changed.length > w*h*0.16) return matchPatches(anchor,current,sx,sy,radius);
  }
  if (changed.length < 12) return anchor;
  const candidates = new Int32Array(bins.length);
  let count=0;
  for (let i=0; i<bins.length; i++) if (bins[i]) candidates[count++]=bins[i]-1;
  // Complex motion across the whole image is better left to the next inference.
  if (count*changed.length > 1800000) return matchPatches(anchor,current,sx,sy,radius);
  const changes = new Uint8Array(w*h);
  for (const i of changed) {
    const foreground=mask[i]>=0.5, x=i%w, y=(i/w)|0;
    const a=4*i, b=a+shift;
    for (let k=0; k<count; k++) {
      const j=candidates[k];
      if ((mask[j]>=0.5)===foreground) continue;
      const u=x-j%w, v=y-((j/w)|0);
      if (u*u+v*v>radius*radius) continue;
      const c=4*j, d=c+shift;
      // Match in both directions. A hand crossing a differently coloured
      // backdrop can tolerate a larger difference on the background side.
      const oldDiff=Math.abs(src[a]-dst[d])+Math.abs(src[a+1]-dst[d+1])+Math.abs(src[a+2]-dst[d+2]);
      if (oldDiff > (foreground?68:115)) continue;
      const newDiff=Math.abs(dst[b]-src[c])+Math.abs(dst[b+1]-src[c+1])+Math.abs(dst[b+2]-src[c+2]);
      if (newDiff > (foreground?115:68) || oldDiff+newDiff>132) continue;
      changes[i]=1;
      break;
    }
  }
  let result: Float32Array | undefined;
  for (const i of changed) {
    if (!changes[i] || i<w || i>=mask.length-w || i%w===0 || i%w===w-1) continue;
    if (changes[i-1]+changes[i+1]+changes[i-w]+changes[i+w]<2) continue;
    result ??= mask.slice();
    result[i]=mask[i]>=0.5 ? 0 : 1;
  }
  return result ? {...anchor,data:result} : anchor;
}

// Larger local movements may change too much of the frame for the sparse
// colour test. Match textured patches backwards, retaining the model mask
// where motion is ambiguous. Search both axes, then refine diagonally.
function matchPatches(anchor: MaskAnchor, frame: ImageData, sx: number, sy: number, radius: number) {
  const {width:w,height:h,data:mask}=anchor;
  const src=anchor.colorFrame.data, dst=frame.data;
  const size=12, half=size/2, margin=4;
  let result: Float32Array | undefined;
  const columns=Math.ceil(w/size);
  const above=new Int32Array(columns*2);
  for(let y=half;y<h-margin;y+=size) {
    let leftX=0,leftY=0;
    for(let x=half,col=0;x<w-margin;x+=size,col+=2) {
      const tx=x+sx, ty=y+sy;
      if(tx<margin||ty<margin||tx>=w-margin||ty>=h-margin) continue;
      const center=ty*w+tx;
      let bestX=0,bestY=0,best=Infinity;
      function consider(u:number,v:number) {
        const cx=x+u,cy=y+v;
        if(cx<margin||cy<margin||cx>=w-margin||cy>=h-margin) return;
        let sum=0;
        for(let j=-4;j<=4;j+=4) {
          const a=(cy+j)*w+cx, b=center+j*w;
          for(let k=-4;k<=4;k+=4) {
            const p=4*(a+k),q=4*(b+k);
            sum+=Math.abs(src[p]-dst[q])+Math.abs(src[p+1]-dst[q+1]);
          }
          if(sum>=best) return;
        }
        if(sum<best){best=sum;bestX=u;bestY=v}
      }
      consider(0,0);
      const base=best, upX=above[col],upY=above[col+1];
      above[col]=above[col+1]=0;
      if(base<170){leftX=leftY=0;continue}
      consider(leftX,leftY);
      consider(upX,upY);
      // Seed from neighbouring flow and from axial motion; only the best
      // candidates get a full two-dimensional search.
      for(let d=2;d<=radius && best>25;d+=2){
        consider(d,0);consider(-d,0);consider(0,d);consider(0,-d);
      }
      for(const step of [4,2,1]){
        const a=bestX,b=bestY;
        for(let v=b-step;v<=b+step;v+=step)
          for(let u=a-step;u<=a+step;u+=step) consider(u,v);
      }
      if(best>180||best>base*.32){leftX=leftY=0;continue}
      above[col]=leftX=bestX;above[col+1]=leftY=bestY;
      for(let j=Math.max(y-half,-bestY,-sy);j<Math.min(y+half,h-bestY,h-sy);j++){
        for(let k=Math.max(x-half,-bestX,-sx);k<Math.min(x+half,w-bestX,w-sx);k++){
          const i=j*w+k, q=i+bestY*w+bestX;
          if((mask[i]>=.5)===(mask[q]>=.5))continue;
          const a=i*4,b=(i+sy*w+sx)*4,c=q*4;
          const improvement=Math.abs(src[a]-dst[b])+Math.abs(src[a+1]-dst[b+1])
            -Math.abs(src[c]-dst[b])-Math.abs(src[c+1]-dst[b+1]);
          if(improvement<15)continue;
          result??=mask.slice();
          result[i]=mask[q];
        }
      }
    }
  }
  return result ? {...anchor,data:result} : anchor;
}
