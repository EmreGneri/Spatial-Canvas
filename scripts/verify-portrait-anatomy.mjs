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

// bodyProportions: the depth model stretches a person before a wall; the face mesh says by how much.
{
  const { bodyProportions } = await import('../src/engine/reconstruction/bodyProportions.ts');
  const W = 100, H = 200, n = W * H, stretch = 5;
  const wall = 0.1, subject = new Float32Array(n), scene = new Float32Array(n).fill(wall);
  const mesh = { rel: new Float32Array(n), agirlik: new Float32Array(n) };
  for (let y = 20; y < 180; y++) for (let x = 30; x < 70; x++) {
    const i = y * W + x, round = 12 * Math.sqrt(1 - ((x - 49.5) / 20.5) ** 2); // true relief, pixels
    subject[i] = 1;
    // Stretched five times, and leaning back from the feet to the head.
    scene[i] = 0.3 + stretch * round / H + 0.2 * (y - 20) / 160;
    if (y < 60) { mesh.agirlik[i] = 1; mesh.rel[i] = round; }
  }
  const input = scene.slice(), at = (x, y) => y * W + x;
  const out = bodyProportions(scene, W, H, subject, mesh);
  assert.deepEqual(scene, input, 'the input stays');
  const thick = (d, y) => (d[at(50, y)] - d[at(31, y)]) * H, real = thick(mesh.rel, 40) / H;
  assert.ok(thick(scene, 120) > 4.5 * real && thick(out, 120) < 1.4 * real && thick(out, 120) > real, 'the body follows the face');
  assert.ok(Math.abs(out[at(50, 179)] - scene[at(50, 179)]) < 0.06, 'the feet stay on the floor');
  assert.ok(out[at(50, 25)] - scene[at(50, 25)] > 0.1, 'the head comes up over the feet');
  assert.equal(out[at(5, 100)], scene[at(5, 100)], 'the background stays');
  assert.ok(out.every((v, i) => !subject[i] || v > wall + 0.1), 'nobody sinks into the wall');
  // The mask is soft at the outline: its pixels on the subject's surface move along, those on the wall stay.
  const soft = subject.slice(), rim = scene.slice();
  for (let y = 20; y < 180; y++) { soft[at(70, y)] = soft[at(71, y)] = 0.3; rim[at(70, y)] = rim[at(69, y)]; }
  const cut = bodyProportions(rim, W, H, soft, mesh);
  assert.ok(Math.abs(cut[at(70, 30)] - cut[at(69, 30)]) < 1e-6, 'no teeth at the outline');
  assert.equal(cut[at(71, 30)], rim[at(71, 30)], 'the wall beside the outline stays');

  // True or flatter: nothing to correct. No face: only the implausible is reduced.
  const flat = scene.map((v, i) => subject[i] ? 0.4 + mesh.rel[i] / H : v);
  assert.equal(bodyProportions(flat, W, H, subject, mesh), flat);
  assert.equal(bodyProportions(flat, W, H, subject, null), flat);
  const deep = scene.map((v, i) => subject[i] ? 0.3 + (v - 0.3) * 1.6 : v), alone = bodyProportions(deep, W, H, subject, null);
  assert.ok(thick(alone, 120) < 0.8 * thick(deep, 120));
  assert.equal(bodyProportions(scene, W, H, new Float32Array(n), mesh), scene, 'no subject');
}
// Only a head that stands impossibly far before its neck is pulled back; any other head keeps its depth.
{
  const { bodyProportions } = await import('../src/engine/reconstruction/bodyProportions.ts');
  const S = 200, n = S * S, tall = 0.2, at = (x, y) => y * S + x;
  const person = (ahead, bottom = 180) => {
    const subject = new Float32Array(n), depth = new Float32Array(n).fill(0.1);
    const face = { rel: new Float32Array(n), agirlik: new Float32Array(n), eksen: [0.5, 0.1, 0.5, 0.3, tall] };
    const put = (x0, x1, y0, y1, value) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { subject[at(x, y)] = 1; depth[at(x, y)] = value(x); } };
    const round = x => 8 * Math.sqrt(1 - ((x - 99.5) / 20.5) ** 2);
    put(60, 140, 60, bottom, () => 0.3);
    put(10, 20, 20, 100, () => 0.3); // a raised arm beside the head
    put(80, 120, 20, 60, x => 0.3 + ahead * tall + (round(x) - 6) / S);
    for (let y = 20; y < 60; y++) for (let x = 80; x < 120; x++) { face.agirlik[at(x, y)] = 1; face.rel[at(x, y)] = round(x); }
    return { subject, depth, face, run: f => bodyProportions(depth, S, S, subject, f ?? face) };
  };
  const stands = d => (d[at(100, 40)] - d[at(100, 68)]) / tall;
  for (const ahead of [0.3, 0.6, 0.85]) { const p = person(ahead); assert.equal(p.run(), p.depth, `a head ${ahead} face heights ahead stays`); }
  const far = person(1.3), back = far.run();
  assert.ok(stands(far.depth) > 1.3 && stands(back) < 0.65 && stands(back) > 0.35, 'the head comes back over the shoulders');
  assert.ok(Math.abs(back[at(15, 40)] - 0.3) < 1e-6, 'the raised arm stays');
  assert.ok(Math.abs(back[at(100, 150)] - 0.3) < 1e-6, 'the chest stays');
  assert.equal(back[at(100, 5)], far.depth[at(100, 5)], 'the background stays');
  assert.equal(far.run({ ...far.face, digerleri: [far.face] }), far.depth, 'two faces: nobody is bent');
  // No chest in the picture: the subject thins as a whole, the head is not bent.
  const cut = person(1.3, 86), whole = cut.run(), share = i => (whole[i] - 0.3) / (cut.depth[i] - 0.3);
  assert.ok(stands(whole) < 0.85 && Math.abs(share(at(100, 40)) - share(at(85, 25))) < 1e-4, 'a bust keeps its shape');
}
console.log('verify-portrait-anatomy: body proportions ok');
// The separated subject takes the measured thickness when its silhouette guessed far too little, and only then.
{
  const { separatedSpan } = await import('../src/engine/reconstruction/bodyProportions.ts');
  const S = 200, n = S * S, tall = 0.2, at = (x, y) => y * S + x;
  /** Face at 0.4, chest behind it, and a part of `share` of the subject `reach` face heights before the face. */
  const person = (reach, share, width = 80) => {
    const subject = new Float32Array(n), scene = new Float32Array(n), agirlik = new Float32Array(n);
    for (let y = 20; y < 180; y++) for (let x = 60; x < 60 + width; x++) {
      const i = at(x, y); subject[i] = 1;
      scene[i] = y < 60 ? 0.4 : 0.32;
      if (y < 60) agirlik[i] = 1;
      if (y >= 180 - 160 * share) scene[i] = 0.4 + reach * tall;
    }
    const inside = scene.filter((_, i) => subject[i]), low = Math.min(...inside), high = Math.max(...inside);
    return { subject, scene, depth: scene.map((v, i) => subject[i] ? (v - low) / (high - low) : 0), face: { agirlik, eksen: [0.5, 0.1, 0.5, 0.3, tall] }, real: 2 * (high - low) };
  };
  const span = (p, before, face = p.face) => separatedSpan(before, p.depth, p.scene, S, S, p.subject, face);
  const arm = person(2.5, 0.08);
  assert.ok(Math.abs(span(arm, 0.6) - arm.real) < 1e-3, 'an arm to the camera gets its measured depth');
  assert.equal(span(arm, 0.6, null), 0.6, 'without a face there is nothing to judge by');
  assert.equal(span(arm, arm.real / 1.3), arm.real / 1.3, 'nearly right stays');
  assert.equal(span(arm, 1.7), 1.7, 'never thinner');
  assert.equal(span(person(6, 0.08), 0.6), 1.8, 'limited');
  assert.equal(span(person(1.5, 0.3), 0.3), 0.3, 'a chest pushed forward by the model is no evidence');
}
console.log('verify-portrait-anatomy: separated thickness ok');
