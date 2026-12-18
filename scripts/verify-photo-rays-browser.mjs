// Render the production point shader, including the real 512-square texture layout.
import assert from 'node:assert/strict';
import { tarayiciOturumu } from './tarayici-oturumu.mjs';
const session = await tarayiciOturumu({ chrome: true, basli: true,
  vite: { server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } } });
try {
  const { page } = session;
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && /shader/i.test(m.text())) errors.push(m.text()); });
  await page.route('**/__photo_rays', r => r.fulfill({ contentType: 'text/html', body: '<title>Photo ray test</title>' }));
  await page.goto(session.url('/__photo_rays'));
  const result = await page.evaluate(async () => {
    const { createPointCloudMaterial } = await import('/src/shaders/pointCloudMaterial.ts');
    const { createHomeTexture, createImageColorTexture, POSITION_TEXTURE_SIZE: n } = await import('/src/engine/buffers.ts');
    const T = await import('/node_modules/three/build/three.module.js');
    const size = 768, renderer = new T.WebGLRenderer({ preserveDrawingBuffer: true });
    renderer.setSize(size, size);
    const scene = new T.Scene(), camera = new T.PerspectiveCamera(60, 1, .1, 50);
    const material = createPointCloudMaterial(), u = material.uniforms;
    const home = createHomeTexture(), pos = home.image.data;
    const uv = new Float32Array(n*n*2), geo = new T.BufferGeometry();
    for (let i = 0; i < n*n; i++) {
      const x = (i%n+.5)/n, y = (Math.floor(i/n)+.5)/n;
      uv.set([x,y],2*i);
      pos.set([2*x-1,1-2*y,x<.5 ? -.2 : .2,1],4*i);
    }
    geo.setAttribute('aUv', new T.BufferAttribute(uv,2));
    geo.setAttribute('position', new T.BufferAttribute(new Float32Array(n*n*3),3));
    home.needsUpdate = true;
    u.uPositions.value = home;
    u.uHasImage.value = 1;
    u.uUseTextureColor.value = 0;
    u.uNearColor.value.setRGB(.3,.3,.3);
    u.uFarColor.value.copy(u.uNearColor.value);
    u.uViewportHeightPx.value = size;
    u.uSizeJitter.value = u.uLightStrength.value = u.uFresnelStrength.value = 0;
    const points = new T.Points(geo, material);
    points.frustumCulled = false;
    scene.add(points);
    const gl = renderer.getContext();
    function draw(angle, distance, video = 0) {
      if (u.uPhotoRayDistance) u.uPhotoRayDistance.value = distance;
      u.uVideoFootprint.value = video;
      camera.position.set(3.5*Math.sin(angle),0,3.5*Math.cos(angle));
      camera.lookAt(0,0,0);
      renderer.render(scene,camera);
      const pixels = new Uint8Array(size*4);
      gl.readPixels(0,size/2,size,1,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
      return pixels.filter((_,i)=>i%4===0);
    }
    const front = draw(0,3.5), side = draw(-.09,3.5);
    const off = draw(-.09,0);
    const video = draw(-.09,0,1), guarded = draw(-.09,3.5,1);
    const holes = row => row.slice(378,390).filter(v=>v<4).length;
    const imbalance = row => Math.abs(row.findIndex(v=>v>=4) - (size-1-row.findLastIndex(v=>v>=4)));
    const output = { frontImbalance: imbalance(front), legacyImbalance: imbalance(draw(0,0)),
      holes: holes(side), legacyHoles: holes(off), videoEqual: video.every((v,i)=>v===guarded[i]),
      center: [...side.slice(378,390)] };
    // Count the whole exposed band, not just the central twelve pixels.
    const countEmpty = row => row.slice(334,434).filter(v=>v<4).length;
    const angles = [17,30,45,60];
    const measure = () => angles.map(deg => countEmpty(draw(-deg*Math.PI/180,3.5)));
    const fullFrame = () => {
      draw(0,3.5);
      const rgba = new Uint8Array(size*size*4);
      gl.readPixels(0,0,size,size,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
      return rgba;
    };
    const colors = createImageColorTexture();
    // Red foreground, blue far surface. Give its boundary a green outlier
    // so a single stretched edge texel cannot pass the color check.
    for (let i = 0; i < n*n; i++) {
      const x = i%n;
      colors.image.data.set(x >= n/2 ? [255,0,0,255] :
        x === n/2-1 ? [0,255,0,255] : [0,0,255,255], 4*i);
    }
    colors.needsUpdate = true;
    u.uImageTexture.value = colors;
    u.uUseTextureColor.value = 1;
    const before = fullFrame();
    draw(-.6,3.5);
    const sample = new Uint8Array(4);
    gl.readPixels(size/2,size/2,1,1,gl.RGBA,gl.UNSIGNED_BYTE,sample);
    output.fillColor = [...sample];
    u.uUseTextureColor.value = 0;
    output.wide = measure();
    u.uPhotoWideFill.value = 0;
    output.previous = measure();
    u.uUseTextureColor.value = 1;
    output.frontChanges = fullFrame().reduce((sum,v,i)=>sum+Number(v!==before[i]),0);
    u.uUseTextureColor.value = 0;
    colors.dispose();
    u.uImageTexture.value = null;
    u.uPhotoWideFill.value = 1;
    output.wideHoles = holes(draw(-.30,3.5));
    u.uObjectSeparation.value = 1;
    for (let i = 0; i < n*n; i++) if (i%n >= n/2) pos[i*4+3] = .4;
    home.needsUpdate = true;
    output.maskedHoles = holes(draw(-.09,3.5));
    output.maskedWide = holes(draw(-.6,3.5));
    for (let i = 0; i < n*n; i++) {
      pos[i*4+2] = 0;
      pos[i*4+3] = 1;
    }
    home.needsUpdate = true;
    const flat = draw(.15,3.5);
    output.flatEqual = draw(.15,0).every((v,i)=>v===flat[i]);
    geo.dispose(); material.dispose(); home.dispose(); renderer.dispose();
    return output;
  });
  console.log(result);
  assert.deepEqual(errors, []);
  assert.ok(result.legacyImbalance > 8 && result.frontImbalance <= 2);
  assert.ok(result.legacyHoles >= 3 && result.holes < result.legacyHoles);
  assert.ok(result.videoEqual && result.flatEqual);
  assert.equal(result.frontChanges, 0);
  assert.ok(result.fillColor[0] === 0 && result.fillColor[2] > result.fillColor[1]);
  assert.ok(result.maskedHoles >= 8 && result.maskedWide === 12);
  assert.ok(result.wide.every((v,i)=>v < result.previous[i] * .25));
  if (process.argv.includes('--real')) {
    await page.goto(session.url('/?olcum=1&inference=browser'));
    await page.locator('input[accept="image/*,video/*"]').setInputFiles('assets/thumbnail.jpg');
    await page.waitForFunction(() => window.__photoMeasurements?.some(r => r.status === 'ready'),
      null, { timeout: 180000 });
    const actual = await page.evaluate(() => {
      // Freeze the same geometry for each comparison, without timed post effects.
      const { renderer, scene, camera, pointsMaterial } = window.__engine;
      const gl = renderer.getContext(), u = pointsMaterial.uniforms;
      const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
      const read = enabled => {
        u.uPhotoWideFill.value = enabled;
        renderer.render(scene, camera);
        const data = new Uint8Array(w*h*4);
        gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,data);
        return data;
      };
      return [0,30,-30,45,-45,60,-60].map(deg => {
        const a = deg*Math.PI/180;
        camera.position.set(3.5*Math.sin(a),0,3.5*Math.cos(a));
        camera.lookAt(0,0,0);
        const off = read(0), on = read(1);
        let changed = 0, exposed = 0, lit = 0;
        for (let i=0;i<off.length;i+=4) {
          const prev = Math.max(off[i],off[i+1],off[i+2]);
          const next = Math.max(on[i],on[i+1],on[i+2]);
          if (prev>3) lit++;
          if (prev<=3 && next>3) exposed++;
          if (off[i]!==on[i] || off[i+1]!==on[i+1] || off[i+2]!==on[i+2]) changed++;
        }
        return {deg,lit,changed,exposed};
      });
    });
    console.log('Real photo, RGB pixels before post-processing',actual);
    assert.ok(actual[0].lit > 1000 && actual[0].changed === 0);
    assert.deepEqual(errors, []);
  }
} finally { await session.kapat(); }

