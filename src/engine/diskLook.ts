import * as THREE from 'three';
import { createPointCloudMaterial } from '../shaders/pointCloudMaterial.ts';
import { LIVE_MASK_GLSL, SHELL_DETAIL_GLSL, SOURCE_COLOR_GLSL } from '../shaders/sourceColor.ts';
import { POINTS_DEPTH_RANGE, POSITION_TEXTURE_SIZE } from './buffers.ts';
import type { CropRect } from './reconstruction/crop.ts';
import { buildHiddenSurface, type HiddenSurfaceInput } from './reconstruction/hiddenSurface.ts';
import { PORTRAIT_POSITION } from './reconstruction/portraitAnatomy.ts';
import { boxBlur } from './reconstruction/silhouette.ts';

/**
 * Point Cloud's disc look (`uDiskLook`): sharp, opaque discs that hide what is behind them, over a dark copy of
 * the same surface. Separate draw objects, so the soft additive cloud and its brightness rules stay as they are.
 */

/** Discs along one side of the repeating layout tile. */
const TILE = 24;
/** Disc diameter in units of the mean spacing. */
const DIAMETER = 1.05;
/** Linear brightness of the dark copy, relative to the photo. */
const UNDERLAY = 0.3;
/** Distance of the flat background behind the middle of the scene (z is within ±1). */
const BACKDROP_Z = -1.2;

/** An even but irregular layout that repeats without a seam: x, y in 0..1 (z unused), one disc per unit cell. */
export function diskTile(): Float32Array {
  const count = TILE * TILE, x = new Float64Array(count), y = new Float64Array(count), radius = 1.3;
  let seed = 1;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647 * TILE;
  for (let i = 0; i < count; i++) { x[i] = random(); y[i] = random(); }
  // Random positions push each other apart until no clump or hole is left.
  for (let step = 0; step < 24; step++) for (let i = 0; i < count; i++) {
    let moveX = 0, moveY = 0;
    for (let j = 0; j < count; j++) {
      let dx = x[i] - x[j], dy = y[i] - y[j];
      if (dx > TILE / 2) dx -= TILE; else if (dx < -TILE / 2) dx += TILE;
      if (dx >= radius || dx <= -radius) continue;
      if (dy > TILE / 2) dy -= TILE; else if (dy < -TILE / 2) dy += TILE;
      const square = dx * dx + dy * dy;
      if (square >= radius * radius || square === 0) continue;
      const distance = Math.sqrt(square), push = 0.3 * (1 - distance / radius) / distance;
      moveX += dx * push; moveY += dy * push;
    }
    x[i] = (x[i] + moveX + TILE) % TILE; y[i] = (y[i] + moveY + TILE) % TILE;
  }
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) { out[i * 3] = x[i] / TILE; out[i * 3 + 1] = y[i] / TILE; }
  return out;
}

/** Discs over the picture's height. Bigger discs are farther apart; the finest still get 1.5 data samples each. */
export function diskRows(pointSize: number, aspect: number): number {
  return Math.min(Math.max(45, Math.min(256, 900 / Math.max(pointSize, 1))), 340 / aspect);
}

/** Tiles that cover the picture. */
export function diskInstances(rows: number, aspect: number): number {
  return Math.ceil(rows * aspect / TILE) * Math.ceil(rows / TILE);
}

function replaceOnce(source: string, from: string, to: string): string {
  if (source.split(from).length !== 2) throw new Error(`disk look: point-cloud shader changed near "${from}"`);
  return source.replace(from, () => to);
}

/** The point shader with its own layout, size and rim. Colour, light, AO, fog and masks stay the shared text. */
function diskMaterial(uniforms: Record<string, THREE.IUniform>) {
  const source = createPointCloudMaterial();
  let vertex = source.vertexShader, fragment = source.fragmentShader;
  source.dispose();
  vertex = replaceOnce(vertex, 'attribute vec2 aUv;', `
  /** x, y: discs over the picture's height and width. z: buffer height in pixels. w: spacing in world units. */
  uniform vec4 uDisk;
  uniform float uDiskTiles, uDiskDepth;
  varying float vDiskRim;
  vec2 aUv;`);
  vertex = replaceOnce(vertex, 'vec4 pos = portraitPosition(aUv);', `
    int across = int(uDiskTiles);
    vec2 tile = vec2(gl_InstanceID % across, gl_InstanceID / across);
    aUv = (tile + position.xy) * ${TILE}.0 / uDisk.yx;
    if (aUv.x >= 1.0 || aUv.y >= 1.0) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 1.0;
      return;
    }
    // Position and colour come from one data sample, so a disc never mixes two surfaces.
    aUv = (floor(aUv * ${POSITION_TEXTURE_SIZE}.0) + 0.5) / ${POSITION_TEXTURE_SIZE}.0;
    vec4 pos = portraitPosition(aUv);`);
  vertex = replaceOnce(vertex, 'gl_PointSize = mix(legacySize, videoSize, step(0.5, uVideoFootprint));', `
    // On the reference camera's rays every disc has the same size in the front view; uDiskDepth then grows the near ones.
    float diskRay = photoRays ? 1.0 - pos.z / uPhotoRayDistance : videoRayScale;
    float diskPixels = clamp(${DIAMETER} * uDisk.w * diskRay * exp2(uDiskDepth * (2.0 * vDepth - 1.0))
      * (1.0 + (seed - 0.5) * uSizeJitter)
      * 0.5 * uDisk.z * projectionMatrix[1][1] / max(-mv.z, 0.1), 1.5, 256.0);
    // One more pixel for the smoothed rim, so the disc keeps its diameter.
    gl_PointSize = diskPixels + 1.0;
    vDiskRim = max(2.0 / (diskPixels + 1.0), uSoftness - 0.5);`);
  fragment = replaceOnce(fragment, 'gl_FragColor = vec4(col, alpha);', `
    float cover = min((1.0 - r) / vDiskRim, 1.0);
    if (vOpacity < 0.05 || cover < 0.3) discard;
    gl_FragColor = vec4(col * vOpacity, cover);`);
  return new THREE.ShaderMaterial({
    name: 'point-cloud-disk', uniforms,
    // The point shader's gap bridging belongs to the square grid; this define leaves it out.
    defines: { VIDEO_OCCLUSION_CORE: 1 },
    vertexShader: vertex,
    fragmentShader: `varying float vDiskRim;\n${fragment}`,
    transparent: true, depthWrite: true, blending: THREE.NormalBlending,
  });
}

/** The same surface as a closed sheet, darker and slightly behind the discs. */
function underlayMaterial(uniforms: Record<string, THREE.IUniform>) {
  return new THREE.ShaderMaterial({
    name: 'point-cloud-disk-underlay', uniforms,
    vertexShader: /* glsl */ `
      uniform sampler2D uPositions;
      ${PORTRAIT_POSITION}
      ${SOURCE_COLOR_GLSL}
      ${LIVE_MASK_GLSL}
      uniform float uPhotoRayDistance, uVideoRayDistance, uVideoFootprint, uObjectSeparation;
      varying vec2 vUv;
      varying float vSupport, vShade, vDepth, vViewDepth;
      void main() {
        vec2 texel = 1.0 / vec2(textureSize(uPositions, 0));
        vUv = (floor(uv * 255.0 + 0.5) * 2.0 + 0.5) * texel;
        vec4 p = portraitPosition(vUv);
        vDepth = clamp(p.z / ${POINTS_DEPTH_RANGE.toFixed(1)} + 0.5, 0.0, 1.0);
        float opacity = presentedOpacity(vUv, p.w, 0.4);
        bool subjectOnly = uObjectSeparation > 0.5 && uVideoFootprint < 0.5;
        // The sheet stays closed across depth steps: from the front it is the photo itself, from the side a dark band
        // instead of a black hole. Where the hidden background is known, portraitPosition opens it (uReveal).
        vSupport = step(subjectOnly ? 0.5 : 0.05, opacity);
        vShade = opacity < 0.5 ? 0.4 : 1.0;
        float rayDistance = max(uPhotoRayDistance, uVideoRayDistance);
        if (rayDistance > 0.0) p.xy *= max(0.1, 1.0 - p.z / rayDistance);
        vec4 view = modelViewMatrix * vec4(p.xyz, 1.0);
        vViewDepth = -view.z;
        gl_Position = projectionMatrix * view;
        vec4 pushed = projectionMatrix * vec4(view.xy, view.z - 0.06, 1.0);
        gl_Position.z = pushed.z / pushed.w * gl_Position.w;
      }
    `,
    fragmentShader: /* glsl */ `
      ${SOURCE_COLOR_GLSL}
      ${SHELL_DETAIL_GLSL}
      uniform sampler2D uImageTexture;
      uniform float uHasImage, uUseTextureColor, uBrightness, uFogDensity;
      uniform vec3 uNearColor, uFarColor, uFogColor;
      varying vec2 vUv;
      varying float vSupport, vShade, vDepth, vViewDepth;
      void main() {
        if (vSupport < 0.92) discard;
        vec3 col = mix(uFarColor, uNearColor, vDepth);
        if (uHasImage > 0.5 && uUseTextureColor > 0.5)
          col = shellColor(vUv, decodeSourceColor(texture2D(uImageTexture, sourceColorUv(vUv))).rgb);
        col *= ${UNDERLAY} * vShade * uBrightness;
        float fog = 1.0 - exp(-uFogDensity * uFogDensity * vViewDepth * vViewDepth);
        gl_FragColor = vec4(mix(col, uFogColor, fog), 1.0);
      }
    `,
  });
}

/** Discs and dark copy for one point-cloud material. Its uniforms are shared by reference, so every slider arrives. */
export function createDiskLook(source: THREE.ShaderMaterial) {
  const uniforms: Record<string, THREE.IUniform> = {
    ...source.uniforms, uDisk: { value: new THREE.Vector4() }, uDiskTiles: { value: 1 },
  };
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(diskTile(), 3));
  const points = new THREE.Points(geometry, diskMaterial(uniforms));
  const underlay = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 255, 255), underlayMaterial(uniforms));
  points.frustumCulled = underlay.frustumCulled = false;
  return {
    source, points, underlay,
    /** aspect: of the sampled picture. pixels: buffer height. height: of the picture in world units. */
    update(pointSize: number, aspect: number, pixels: number, height: number) {
      const ratio = aspect > 0 ? aspect : 1, rows = diskRows(pointSize, ratio);
      uniforms.uDisk.value.set(rows, rows * ratio, pixels, height / rows);
      uniforms.uDiskTiles.value = Math.ceil(rows * ratio / TILE);
      geometry.instanceCount = diskInstances(rows, ratio);
    },
    dispose() {
      for (const object of [points, underlay]) {
        object.removeFromParent();
        object.geometry.dispose();
        object.material.dispose();
      }
    },
  };
}

export interface DiskBackdropInput extends HiddenSurfaceInput {
  /** Part of the photo that the subject's grid covers, in depth pixels; null: all of it. */
  rect: CropRect | null;
  worldHeight: number;
  cameraDistance: number;
}

/** Where the whole photo lies when `rect` fills the subject's grid: same framing as the photo from the front. */
export function backdropPlacement(width: number, height: number, rect: CropRect | null, worldHeight: number,
  cameraDistance: number) {
  const { x0, y0, x1, y1 } = rect ?? { x0: 0, y0: 0, x1: width, y1: height };
  const unit = worldHeight / (y1 - y0) * (1 - BACKDROP_Z / cameraDistance);
  return {
    width: width * unit, height: height * unit,
    x: (width - x0 - x1) / 2 * unit, y: -(height - y0 - y1) / 2 * unit, z: BACKDROP_Z,
  };
}

/** The photo without its subject, slightly blurred, on a flat plane behind it. Null when no subject is known. */
export function createDiskBackdrop(input: DiskBackdropInput) {
  const plate = buildHiddenSurface(input);
  if (!plate) return null;
  const { width: w, height: h, rgb } = plate;
  const radius = Math.max(1, Math.round(Math.max(w, h) / 190));
  const rgba = new Uint8Array(w * h * 4).fill(255);
  for (let c = 0; c < 3; c++) {
    const channel = new Float32Array(w * h);
    for (let i = 0; i < channel.length; i++) channel[i] = rgb[i * 3 + c];
    const soft = boxBlur(boxBlur(channel, w, h, radius), w, h, radius);
    for (let i = 0; i < soft.length; i++) rgba[i * 4 + c] = Math.round(Math.min(1, Math.max(0, soft[i])) * 255);
  }
  const map = new THREE.DataTexture(rgba, w, h);
  map.colorSpace = THREE.SRGBColorSpace;
  map.flipY = true;
  map.minFilter = map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  const at = backdropPlacement(input.width, input.height, input.rect, input.worldHeight, input.cameraDistance);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(at.width, at.height), new THREE.MeshBasicMaterial({ map }));
  mesh.position.set(at.x, at.y, at.z);
  return {
    mesh,
    dispose() {
      mesh.removeFromParent();
      mesh.geometry.dispose();
      mesh.material.dispose();
      map.dispose();
    },
  };
}
