import * as THREE from 'three';
import { buildHiddenSurface, hiddenShell, type HiddenLayer, type HiddenSurface, type HiddenSurfaceInput } from './reconstruction/hiddenSurface.ts';
import type { ShellMeshData } from './reconstruction/mesh.ts';
import { SOURCE_COLOR_GLSL } from '../shaders/sourceColor.ts';
import { splatCoverage } from '../shaders/splatMaterial.ts';

/** Splats already cover the front view. This is their lighting on a plain surface behind them. */
const splatLike = () => new THREE.ShaderMaterial({
  name: 'hidden-surface',
  uniforms: {
    uHiddenPush: { value: 0 }, uHiddenGain: { value: 1 },
    // A photo's own texture is decoded and whole; a video lends the splats' values (createVideoFill).
    uDecodeVideo: { value: 0 }, uSourceUvTransform: { value: new THREE.Vector4(0, 0, 1, 1) },
  },
  vertexShader: /* glsl */ `
    uniform float uHiddenPush;
    varying vec2 vUv;
    varying vec3 vNormalW;
    varying float vViewDepth;
    void main() {
      vUv = uv;
      vNormalW = normal;
      vec4 view = modelViewMatrix * vec4(position, 1.0);
      vViewDepth = -view.z;
      gl_Position = projectionMatrix * view;
      if (uHiddenPush > 0.0) {
        vec4 pushed = projectionMatrix * vec4(view.xy, view.z - uHiddenPush, 1.0);
        gl_Position.z = pushed.z / pushed.w * gl_Position.w;
      }
    }
  `,
  fragmentShader: /* glsl */ `
    ${SOURCE_COLOR_GLSL}
    uniform sampler2D uHiddenColor;
    uniform float uHiddenGain, uBrightness, uLightStrength, uFogDensity;
    uniform vec3 uLightDir, uFogColor;
    varying vec2 vUv;
    varying vec3 vNormalW;
    varying float vViewDepth;
    void main() {
      vec3 col = decodeSourceColor(texture2D(uHiddenColor, sourceColorUv(vUv))).rgb * uHiddenGain;
      float diff = max(dot(normalize(vNormalW), normalize(uLightDir)), 0.0);
      col *= mix(1.0, 0.35 + 0.65 * diff, uLightStrength) * uBrightness;
      float fog = 1.0 - exp(-uFogDensity * uFogDensity * vViewDepth * vViewDepth);
      gl_FragColor = vec4(mix(col, uFogColor, fog), 1.0);
    }
  `,
});

const SPLAT_KEYS = ['uBrightness', 'uLightStrength', 'uLightDir', 'uFogDensity', 'uFogColor'];
const POINT_KEYS = ['uPointSize', 'uSoftness', 'uSizeJitter', 'uPhotoEnergy', 'uViewportHeightPx', 'uDprScale',
  'uPhotoRayDistance', 'uBrightness'];

/** Behind the point cloud: the summed energy of its additive discs, as in revealSurface.ts. */
const pointLike = () => new THREE.ShaderMaterial({
  name: 'hidden-surface-points',
  uniforms: {},
  // After the depth pre-pass and the points, so it only reaches pixels they left open.
  transparent: true, depthWrite: true, blending: THREE.NoBlending,
  vertexShader: /* glsl */ `
    uniform float uPointSize, uSoftness, uSizeJitter, uPhotoEnergy, uViewportHeightPx, uDprScale;
    uniform float uHiddenAspect, uPhotoRayDistance;
    varying vec2 vUv;
    varying float vGain;
    void main() {
      vUv = uv;
      float area = 0.785398 * uPointSize * uPointSize * (1.0 + uSizeJitter*uSizeJitter/3.0)
        * (1.0 - uSoftness + 0.3*uSoftness*uSoftness);
      float density = 384.0 * uDprScale / max(1.0, projectionMatrix[1][1] * uViewportHeightPx);
      float ray = 1.0 - position.z / uPhotoRayDistance;
      vGain = min(area / uHiddenAspect * density*density * uPhotoEnergy / (ray*ray), 9.0);
      vec4 view = modelViewMatrix * vec4(position, 1.0);
      gl_Position = projectionMatrix * view;
      // The pre-pass stores surfaces a little farther than they are. Yield to them by the same amount.
      vec4 pushed = projectionMatrix * vec4(view.xy, view.z - 0.1, 1.0);
      gl_Position.z = pushed.z / pushed.w * gl_Position.w;
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D uHiddenColor;
    uniform float uBrightness;
    varying vec2 vUv;
    varying float vGain;
    void main() { gl_FragColor = vec4(texture2D(uHiddenColor, vUv).rgb * uBrightness * vGain, 1.0); }
  `,
});

/** The slow, textured estimate, made beside the page. Without a worker the quick one stays. Returns its stop. */
export function texturedHiddenSurface(input: HiddenSurfaceInput, show: (surface: HiddenSurface) => void): () => void {
  let worker: Worker | undefined;
  const stop = () => worker?.terminate();
  try {
    worker = new Worker(new URL('./vision/hiddenSurfaceWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<HiddenSurface | null>) => { stop(); if (data) show(data); };
    worker.onerror = worker.onmessageerror = stop;
    worker.postMessage(input);
  } catch { stop(); }
  return stop;
}

export interface HiddenMeshInput extends HiddenSurfaceInput {
  worldHeight: number; depthRange: number; aspect: number; cameraDistance: number;
}

const texture = (data: Uint8Array, width: number, height: number) => {
  const t = new THREE.DataTexture(data, width, height);
  t.flipY = true;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
};

const shellGeometry = (shell: ShellMeshData | null) => {
  const geometry = new THREE.BufferGeometry();
  if (shell) {
    geometry.setAttribute('position', new THREE.BufferAttribute(shell.positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(shell.normals, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(shell.uvs, 2));
    geometry.setAttribute('aShell', new THREE.BufferAttribute(shell.shell, 1));
    geometry.setIndex(new THREE.BufferAttribute(shell.indices, 1));
  }
  return geometry;
};

/** Behind a video's splats: the openings of the current depth frame, in the colours of the picture on screen. */
export function createVideoFill() {
  const material = splatLike(), mesh = new THREE.Mesh(new THREE.BufferGeometry(), material), u = material.uniforms;
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  // At the depth of the splats it would cut thin lines into the ones it runs through.
  u.uHiddenPush.value = 0.05;
  let tuned = '', coverage = 1;
  return {
    mesh,
    show(shell: ShellMeshData | null) {
      mesh.geometry.dispose();
      mesh.geometry = shellGeometry(shell);
    },
    /** `weight`: 0 is black, as if nothing were there, so that it does not appear at once while the view turns. */
    use(splats: THREE.ShaderMaterial, weight: number) {
      const from = splats.uniforms, scale = from.uSplatScale.value, opacity = from.uSplatOpacity.value;
      // Shared by reference: the next video frame and the sliders reach it by themselves.
      for (const key of [...SPLAT_KEYS, 'uDecodeVideo', 'uSourceUvTransform']) u[key] = from[key];
      u.uHiddenColor = from.uImageTexture;
      // As bright as the splats beside it, which let some of the black background through.
      if (tuned !== (tuned = `${scale} ${opacity}`)) coverage = splatCoverage(scale, opacity);
      u.uHiddenGain.value = coverage * weight;
    },
    dispose() {
      mesh.removeFromParent();
      mesh.geometry.dispose(); material.dispose();
    },
  };
}

/**
 * The photo's background, continued behind its subject, on the same camera rays as every mode. Solid and
 * Crystal draw it with their own material, so every slider reaches it.
 */
export function createHiddenSurface(input: HiddenMeshInput, surface: HiddenSurface | null = buildHiddenSurface(input)) {
  if (!surface) return null;
  const layers = [surface, surface.inner].filter(v => !!v).map(v => createLayer(input, v));
  const torn = texture(surface.edges, surface.width, surface.height), mesh = new THREE.Group();
  mesh.add(...layers.map(v => v.mesh));
  mesh.visible = false;
  return {
    mesh, torn,
    use(...args: Parameters<(typeof layers)[0]['use']>) { for (const layer of layers) layer.use(...args); },
    dispose() {
      mesh.removeFromParent();
      torn.dispose();
      for (const layer of layers) layer.dispose();
    },
  };
}

function createLayer(input: HiddenMeshInput, surface: HiddenLayer) {
  const pixels = surface.rgbWidth * surface.rgbHeight, rgba = new Uint8Array(pixels * 4).fill(255);
  for (let i = 0; i < pixels; i++) for (let c = 0; c < 3; c++) rgba[i * 4 + c] = Math.round(surface.rgb[i * 3 + c] * 255);
  const color = texture(rgba, surface.rgbWidth, surface.rgbHeight);
  color.colorSpace = THREE.SRGBColorSpace;
  const geometry = shellGeometry(hiddenShell(surface, input.worldHeight, input.depthRange, input.aspect, input.cameraDistance));
  const splats = splatLike(), points = pointLike();
  const mesh = new THREE.Mesh<THREE.BufferGeometry, THREE.Material>(geometry, splats);
  mesh.frustumCulled = false;
  // The shell material is shared with the photo mesh: lend it this colour for one draw only.
  let photo: unknown, reveal = 0, detail = 0;
  const swap = (material: THREE.Material, image: unknown, weight: number, photoDetail: number) => {
    const u = (material as THREE.ShaderMaterial).uniforms;
    u.uImageTexture.value = image;
    u.uReveal.value = weight;
    if (u.uShellDetailOn) u.uShellDetailOn.value = photoDetail;
    (material as THREE.ShaderMaterial).uniformsNeedUpdate = true;
  };
  mesh.onBeforeRender = (_r, _s, _c, _g, material) => {
    if (material === splats || material === points) return;
    const u = (material as THREE.ShaderMaterial).uniforms;
    photo = u.uImageTexture.value; reveal = u.uReveal.value; detail = u.uShellDetailOn?.value ?? 0;
    swap(material, color, 0, 0);
  };
  mesh.onAfterRender = (_r, _s, _c, _g, material) => { if (material !== splats && material !== points) swap(material, photo, reveal, detail); };
  return {
    mesh,
    use(mode: 'shell' | 'splat' | 'points' | 'disk', photo: THREE.ShaderMaterial) {
      const plain = mode === 'splat' || mode === 'disk';
      mesh.renderOrder = mode === 'points' ? 0.5 : -1;
      mesh.material = mode === 'shell' ? photo : plain ? splats : points;
      if (mode === 'shell') return;
      // The discs' dark copy lies 0.06 behind the photo. Stay behind that too.
      splats.uniforms.uHiddenPush.value = mode === 'disk' ? 0.1 : 0;
      // Shared by reference: the sliders of the photo's own material reach the estimate too.
      const u = (mesh.material as THREE.ShaderMaterial).uniforms;
      for (const key of plain ? SPLAT_KEYS : POINT_KEYS) u[key] = photo.uniforms[key];
      u.uHiddenColor ??= { value: color };
      u.uHiddenAspect ??= { value: input.aspect };
    },
    dispose() {
      geometry.dispose(); splats.dispose(); points.dispose(); color.dispose();
    },
  };
}
