import * as THREE from 'three';
import type { YuzSonucu } from './vision/yuzTespit.ts';
import { cheeks, matchProfile, measureProfile } from './reconstruction/faceProfile.ts';
import bank from './reconstruction/faceProfiles.json' with { type: 'json' };
import { PORTRAIT_POSITION } from './reconstruction/portraitAnatomy.ts';

/** Project a conservative search area. Only extend colour from a connected
 * run of visible cheek pixels in the current view, never paint a second face. */
export function createCheekSurface(face: YuzSonucu) {
  const p = face.noktalar, aspect = face.genislik / face.yukseklik;
  const profile = measureProfile(p, aspect);
  if (!profile || Math.abs(profile.yaw) > .82) return;
  const curve = matchProfile(profile, bank);
  if (!curve) return;
  const positions: number[] = [], tex: number[] = [], weights: number[] = [], indices: number[] = [];
  const anchors: number[] = [];
  const columns = 13;
  for (const [side, edge] of cheeks.entries()) {
    const skin = p[side ? 425 : 205];
    const sign = side ? 1 : -1;
    for (let i=0; i<edge.length; i++) {
      const a = p[edge[i]], b = p[cheeks[1-side][i]];
      const fade = Math.max(0,Math.min(1, (i-1)/3, (edge.length-2-i)/3));
      const dz = (a.z-b.z)*.5 + curve[i]*profile.width;
      for (let j=0; j<columns; j++) {
        // The inner band overlaps the observed cheek. Turn the outer band
        // gradually toward the back of the head, tapering into the jaw.
        const t = Math.max(0,(j-8)/4), inside = Math.max(0,1-j/8);
        const inset = .32*inside + .085*t*t;
        const sample = .32*inside + (1-inside)*.15;
        const z = dz*(1-.57*inside) + profile.width*curve[i]*.24*t*fade;
        const n = positions.length/3;
        positions.push(a.x+(b.x-a.x)*inset, 1-a.y-(b.y-a.y)*inset, z*2*aspect);
        const blend = (1-inside)*(.48+.38*t);
        const x = a.x+(b.x-a.x)*sample, y = a.y+(b.y-a.y)*sample;
        tex.push(x+(skin.x-x)*blend, 1-y-(skin.y-y)*blend);
        anchors.push(p[1].x,1-p[1].y,aspect);
        weights.push(sign, fade*Math.min(1,j/3)*(1-t*t), profile.width*aspect);
        if (i && j) indices.push(n-columns-1,n-columns,n, n-columns-1,n,n-1);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  geometry.setAttribute('uv',new THREE.Float32BufferAttribute(tex,2));
  geometry.setAttribute('support',new THREE.Float32BufferAttribute(weights,3));
  geometry.setAttribute('anchor',new THREE.Float32BufferAttribute(anchors,3));
  geometry.setIndex(indices);
  let frame: THREE.FramebufferTexture | undefined;
  const snapshot = { value: null as THREE.FramebufferTexture | null };
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uScene: snapshot, uHasScene: {value:false}, uStyle: {value:0},
      uPositions: {value:null}, uPortraitDelta: {value:null}, uPortraitWeight: {value:0},
      uAtlas: {value:null}, uCharSet: {value:1}, uGlyphSize: {value:1}, uFirstVisibleGlyph: {value:0},
    },
    name: 'cheek-continuation', transparent: true, side: THREE.DoubleSide,
    depthWrite: false, depthTest: false, forceSinglePass: true,
    vertexShader: /* glsl */ `
      uniform sampler2D uPositions;
      uniform float uPhotoRayDistance;
      uniform int uStyle;
      ${PORTRAIT_POSITION}
      attribute vec3 anchor;
      attribute vec3 support;
      varying vec2 vUv;
      varying float vWeight, vSide;
      void main(){
        float nose = portraitPosition(anchor.xy).z;
        float z = nose-position.z*(1.0-nose/uPhotoRayDistance);
        vec2 xy = (position.xy*2.0-1.0)*vec2(anchor.z,1.0);
        if (uStyle==0) {
          xy *= 1.0-z/uPhotoRayDistance;
        } else {
          // These modes use the original unprojected positions. Follow the
          // inner cheek rather than hair/background at the outer contour.
          vec3 cheek = texture2D(uPositions,uv).xyz;
          z = mix(z,cheek.z,.65);
        }
        vUv = uv;
        vSide = support.x * support.z * projectionMatrix[1][1] / uPhotoRayDistance;
        vWeight = support.y*smoothstep(.12,.55,support.x*normalize(cameraPosition).x);
        gl_Position = projectionMatrix*modelViewMatrix*vec4(xy,z,1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uImageTexture, uScene;
      uniform bool uHasScene;
      uniform int uStyle;
      uniform sampler2D uAtlas;
      uniform float uCharSet, uGlyphSize, uFirstVisibleGlyph;
      uniform float uBrightness;
      varying vec2 vUv;
      varying float vWeight, vSide;
      void main(){
        if(!uHasScene || vWeight<=0.0 || any(lessThan(vUv,vec2(0.0))) || any(greaterThan(vUv,vec2(1.0)))) discard;
        vec2 size = vec2(textureSize(uScene,0));
        vec2 at = gl_FragCoord.xy/size;
        vec3 current = texture2D(uScene,at).rgb;
        vec3 ref = texture2D(uImageTexture,vUv).rgb*uBrightness;
        float intensity = dot(ref,vec3(.299,.587,.114));
        // A wire can cross a gap only when both ends agree in colour and
        // direction. Averaging a neighbourhood would turn glow into fog.
        if(uStyle==2){
          float reach = clamp(abs(vSide)*size.y*.025,1.0,4.0);
          vec3 wire = vec3(0.0);
          float best = .0;
          for(int i=0;i<4;i++){
            float angle = float(i)*.78539816;
            vec2 stepUv = vec2(cos(angle),sin(angle))*reach/size;
            vec3 a = texture2D(uScene,at-stepUv).rgb;
            vec3 b = texture2D(uScene,at+stepUv).rgb;
            vec3 link = min(a,b);
            float strength = dot(link,vec3(.299,.587,.114));
            float agreement = dot(normalize(a+.0001),normalize(b+.0001));
            if(strength>best && agreement>.93){
              best = strength;
              wire = link;
            }
          }
          if(best<.008) discard;
          gl_FragColor = vec4(max(current,wire),.45*vWeight);
          return;
        }
        bool sparse = uStyle==1;
        if(!sparse && intensity < .015) discard;
        if(sparse) intensity = 1.0;
        float value = dot(current,vec3(.299,.587,.114));
        if(value >= intensity*.75) discard;
        // Search toward the centre. Reject isolated glints, hair and clothing.
        float radius = clamp(abs(vSide)*size.y*.20,2.0,32.0);
        // A fan of rays smooths sharp steps in the contour. Require support
        // on the same scanline so a nearby hand cannot start a new island.
        vec3 sum = vec3(0.0);
        float mass = 0.0, centre = 0.0;
        for(int row=-2;row<=2;row++){
          float y = float(row);
          float rowWeight = (3.0-abs(y))/9.0;
          vec2 offset = vec2(0.0,y*.22*radius)/size;
          for(int i=1;i<=10;i++){
            float t = float(i)/10.0;
            vec2 q = at+offset-vec2(sign(vSide)*radius*t/size.x,0.0);
            if(any(lessThanEqual(q,vec2(0.0))) || any(greaterThanEqual(q,vec2(1.0)))) continue;
            vec3 sampleColor = texture2D(uScene,q).rgb;
            float luma = dot(sampleColor,vec3(.299,.587,.114));
            float matchColor = 1.0-smoothstep(.12,.36,length(normalize(sampleColor+.0001)-normalize(ref)));
            float valid = matchColor*smoothstep(.22,.65,luma/intensity)*(1.0-smoothstep(1.6,2.8,luma/intensity));
            if(sparse) valid = smoothstep(.006,.09,luma);
            float weight = valid*(1.0-smoothstep(.0,1.0,t));
            if(row==0) centre += weight;
            sum += sampleColor*weight*rowWeight;
            mass += weight*rowWeight;
          }
        }
        if(mass<.25 || centre<.1) discard;
        vec3 edge = sum/mass;
        float blend = smoothstep(.25,3.4,mass)*smoothstep(.1,1.1,centre)*vWeight;
        if(uStyle==1){
          // Carry glyphs from the selected atlas, preserving blank cells.
          vec2 cell = fract(gl_FragCoord.xy/max(2.0,uGlyphSize));
          float index = clamp(floor(dot(edge,vec3(.299,.587,.114))*uCharSet),uFirstVisibleGlyph,uCharSet-1.0);
          float glyph = texture2D(uAtlas,vec2((index+cell.x)/uCharSet,cell.y)).r;
          blend *= glyph;
        }
        gl_FragColor = vec4(max(current,edge),blend*(1.0-smoothstep(.2,.75,value/intensity)));
      }
    `,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.visible = mesh.frustumCulled = false;
  mesh.renderOrder = 11; // After the Gaussian pass (10), including splat mode.
  mesh.onBeforeRender = (renderer, _scene, camera) => {
    const target = renderer.getRenderTarget();
    const active = !!target && Math.abs(camera.position.x) > .12*camera.position.length();
    material.uniforms.uHasScene.value = active;
    if (!target || !active) return;
    const {width,height,texture} = target;
    if (!frame || frame.image.width !== width || frame.image.height !== height || frame.type !== texture.type) {
      frame?.dispose();
      frame = new THREE.FramebufferTexture(width,height);
      frame.type = texture.type;
      frame.minFilter = frame.magFilter = THREE.LinearFilter;
    }
    renderer.copyFramebufferToTexture(frame);
    snapshot.value = frame;
  };
  material.addEventListener('dispose',()=>frame?.dispose());
  return mesh;
}
