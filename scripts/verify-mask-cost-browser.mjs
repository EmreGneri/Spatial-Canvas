// Fixed input, real browser primitives. Time medians are observations, not pass criteria.
import assert from 'node:assert/strict';
import { tarayiciOturumu } from './tarayici-oturumu.mjs';

// Independent reference for edge widths, narrow masks and internal holes.
const { fillSoftMaskInterior } = await import('../src/depth.ts');
for (const [w,h] of [[1,1],[12,30],[13,13],[14,21],[39,19],[61,53]]) {
  const input = Float32Array.from({length:w*h}, (_,i) =>
    w > 20 && (i%w===17 || i===31*w+38) ? .49 : .5 + .01*(i%21));
  const original = input.slice();
  const expected = input.slice();
  const interior = new Uint8Array(w*h);
  for (let y=6;y<h-6;y++) for (let x=6;x<w-6;x++) {
    let valid = true;
    for (let dy=-6;dy<=6;dy++) for (let dx=-6;dx<=6;dx++) {
      if (input[(y+dy)*w+x+dx]<.5) valid=false;
    }
    interior[y*w+x] = Number(valid);
  }
  for (let y=3;y<h-3;y++) for (let x=3;x<w-3;x++) {
    let sum = 0;
    for (let dy=-3;dy<=3;dy++) {
      let row = 0;
      for (let dx=-3;dx<=3;dx++) row += interior[(y+dy)*w+x+dx];
      sum += Math.fround(row/7);
    }
    expected[y*w+x] = Math.max(input[y*w+x],sum/7);
  }
  assert.deepEqual(fillSoftMaskInterior(input,w,h),expected);
  assert.deepEqual(input,original);
}

const session = await tarayiciOturumu({ chrome: true, basli: true,
  vite: { server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } } });
try {
  const { page } = session;
  await page.route('**/__mask_cost', r => r.fulfill({ contentType: 'text/html', body: '<title>Mask pipeline</title>' }));
  await page.goto(session.url('/__mask_cost'));
  const result = await page.evaluate(async () => {
    const { Engine } = await import('/src/engine/Engine.ts');
    const { fillSoftMaskInterior } = await import('/src/depth.ts');
    const { estimateMaskShift } = await import('/src/engine/vision/liveMask.ts');
    function median(fn, batch = 4) {
      const times = [];
      for (let i=0;i<14;i++) {
        const start = performance.now();
        for (let j=0;j<batch;j++) fn();
        if (i>=3) times.push((performance.now()-start)/batch);
      }
      return times.sort((a,b)=>a-b)[5];
    }
    const w = 518, h = 388;
    const mask = Float32Array.from({length:w*h}, (_,i) => {
      const x = i%w, y = Math.floor(i/w);
      return Math.hypot((x-251)/187,(y-180)/153) < 1 && i%5003 !== 0 ? .55+(i%41)/100 : .15;
    });
    const engine = Object.assign(Object.create(Engine.prototype), {
      photoWidth: 1280, photoHeight: 960, photoData: new Float32Array(1280*960*3).fill(.42),
      scene: { add() {} },
    });
    const backdropMs = median(()=>engine.updatePhotoBackdrop(mask,w,h,mask),1);
    const maskMs = median(()=>fillSoftMaskInterior(mask,w,h));
    const bytes = await crypto.subtle.digest('SHA-256',fillSoftMaskInterior(mask,w,h));
    const hash = Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
    const frame = shift => ({width:192,height:108,data:Uint8ClampedArray.from({length:192*108*4},
      (_,i)=>{const x=(i>>2)%192-shift, y=Math.floor(i/768); return (x*x+13*y+7*x*y)&255;})});
    const a=frame(0), b=frame(0), c=frame(8);
    const anchor = {width:w,height:h,data:mask};
    const stationaryMs = median(()=>estimateMaskShift(anchor,a,b));
    const movingMs = median(()=>estimateMaskShift(anchor,a,c));
    return {backdropMs, allocated: Boolean(engine.photoBackdrop), maskMs, hash, stationaryMs, movingMs,
      stationary:estimateMaskShift(anchor,a,b), moving:estimateMaskShift(anchor,a,c)};
  });
  console.log(result);
  assert.equal(result.stationary.dx,0);
  assert.equal(result.stationary.dy,0);
  assert.equal(result.moving.dx,8/192);
  assert.equal(result.moving.dy,0);
  assert.equal(result.hash, '36d0cfe81f625995d67477dfc0ab66c8fafeb805d9dfbadce4491e62b495ab26');
  assert.equal(result.allocated,false);
} finally { await session.kapat(); }

