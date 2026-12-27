import { PORTRAIT_POSITION } from './reconstruction/portraitAnatomy.ts';
import * as THREE from 'three';
import { SOURCE_COLOR_GLSL } from '../shaders/sourceColor.ts';

/** A coarse camera-ray mesh bounds the newly exposed area. The depth-only
 * point pass owns visible surfaces. EqualDepth at the clear value limits
 * reconstruction to uncovered pixels, even on a black foreground object. */
export function createRevealSurface(uniforms: Record<string, THREE.IUniform>) {
  const material = new THREE.ShaderMaterial({
    name: 'disocclusion-fill', uniforms, transparent: true,
    side: THREE.FrontSide, depthFunc: THREE.EqualDepth, depthWrite: false,
    vertexShader: /* glsl */ `
      uniform sampler2D uPositions;
      ${PORTRAIT_POSITION}
      uniform float uPhotoRayDistance, uVideoRayDistance;
      varying vec2 vUv;
      varying float vZ, vConfidence, vGain;
      uniform float uPointSize, uSoftness, uSizeJitter, uPhotoEnergy, uViewportHeightPx, uDprScale;
      void main() {
        vUv = uv;
        vec4 p = portraitPosition(uv);
        vConfidence = p.w;
        vZ = p.z;
        // Match the integrated energy of the additive point discs. A single
        // textured triangle otherwise appears too dim next to overlapping video points.
        float area = 0.785398 * uPointSize * uPointSize * (1.0 + uSizeJitter*uSizeJitter/3.0)
          * (1.0 - uSoftness + 0.3*uSoftness*uSoftness);
        float aspect = max(0.25, abs(portraitPosition(vec2(0.999, 0.5)).x));
        float density = 384.0 * uDprScale / max(1.0, projectionMatrix[1][1] * uViewportHeightPx);
        vGain = area / aspect * uPhotoEnergy * (uVideoRayDistance > 0.0 ? 1.0 : density*density);
        p.xy *= 1.0 - p.z / max(0.1, max(uPhotoRayDistance, uVideoRayDistance));
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p.xyz, 1.0);
        gl_Position.z = gl_Position.w;
      }
    `,
    fragmentShader: /* glsl */ `
      ${SOURCE_COLOR_GLSL}
      uniform sampler2D uPositions, uImageTexture;
      ${PORTRAIT_POSITION}
      uniform float uBrightness, uPhotoRayDistance;
      varying vec2 vUv;
      varying float vZ, vConfidence, vGain;
      vec3 rgb(vec2 p) {
        return decodeSourceColor(texture2D(uImageTexture, sourceColorUv(p))).rgb;
      }
      void main() {
        if (vConfidence < 0.8) discard;
        // Look behind the edge along the opening. Search in source UVs so
        // that the support follows the frame, independent of screen DPI.
        vec2 dir = normalize(cameraPosition.xy + vec2(1e-7));
        vec2 stepUv = dir / vec2(textureSize(uPositions, 0));
        vec2 anchor = vUv;
        float farZ = 2.0, nearZ = -2.0;
        for (int i = -2; i <= 5; ++i) {
          vec2 t = vUv + float(i) * 4.0 * stepUv;
          if (any(lessThan(t, vec2(0.0))) || any(greaterThan(t, vec2(1.0)))) continue;
          vec4 p = portraitPosition(t);
          if (p.w < 0.8) continue;
          nearZ = max(nearZ, p.z);
          if (i >= 0 && p.z < farZ - 0.04) { farZ = p.z; anchor = t; }
        }
        if (nearZ - farZ < 0.14) discard;
        float amount = clamp((vZ - farZ) / (nearZ - farZ), 0.0, 1.0);
        // Continue a narrow strip of real texture, rejecting samples on
        // another depth plane. Soft averages suppress isolated edge noise.
        vec3 sum = vec3(0.0);
        float weight = 0.0;
        for (int j = 0; j < 4; ++j) {
          vec2 t = anchor + stepUv * (2.0 + amount * 11.0 + float(j));
          if (any(lessThan(t, vec2(0.0))) || any(greaterThan(t, vec2(1.0)))) continue;
          vec4 p = portraitPosition(t);
          if (p.w < 0.8 || abs(p.z - farZ) > 0.16) continue;
          sum += rgb(t);
          weight += 1.0;
        }
        vec3 col = weight > 0.0 ? sum / weight : rgb(anchor);
        float ray = uPhotoRayDistance > 0.0 ? 1.0 - farZ / uPhotoRayDistance : 1.0;
        gl_FragColor = vec4(col * uBrightness * min(vGain / (ray*ray), 9.0), smoothstep(0.14, 0.32, nearZ - farZ));
      }
    `,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 128, 128), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  return mesh;
}
