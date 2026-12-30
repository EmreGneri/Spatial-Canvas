import { PORTRAIT_POSITION } from './reconstruction/portraitAnatomy.ts';
import { LIGHT_DIRECTION_GLSL } from '../shaders/sourceColor.ts';
import * as THREE from 'three';

/** At oblique angles the additive discs spread apart on slopes and stack
 * on the opposite slope. Interpolate the original photo over continuous
 * patches only. Hard depth edges remain owned by the disocclusion pass. */
export function createPhotoSurface(uniforms: Record<string, THREE.IUniform>) {
  const material = new THREE.ShaderMaterial({
    name: 'photo-surface', uniforms, transparent: true, depthWrite: true,
    vertexShader: /* glsl */ `
      uniform sampler2D uPositions, uImageTexture;
      ${PORTRAIT_POSITION}
      uniform float uPhotoRayDistance, uPointSize, uSizeJitter, uSoftness;
      uniform float uDprScale, uViewportHeightPx, uPhotoEnergy;
      varying vec2 vUv;
      varying vec2 vGradient;
      varying float vSupport, vGain, vWeight;
      float edgeRisk(float jump, vec2 neighbour, vec3 color) {
        if (jump <= 0.075) return 0.0;
        if (jump >= 0.34) return 1.0;
        vec3 other = sqrt(texture2D(uImageTexture, neighbour).rgb);
        float contrast = length(color-other);
        // A continuous skin or fabric tone can support a steeper slope.
        // Never bridge a large depth step, even on identical colours.
        float limit = mix(0.075, 0.26, 1.0 - smoothstep(0.09,0.32,contrast));
        return smoothstep(limit,limit+0.08,jump);
      }
      void main() {
        vec2 texel = 1.0 / vec2(textureSize(uPositions, 0));
        vUv = (floor(uv * 255.0 + 0.5) * 2.0 + 0.5) * texel;
        vec4 p = portraitPosition(vUv);
        vec2 dx = vec2(2.0 * texel.x, 0.0), dy = vec2(0.0, 2.0 * texel.y);
        vec4 z = vec4(portraitPosition(vUv-dx).z, portraitPosition(vUv+dx).z,
                      portraitPosition(vUv-dy).z, portraitPosition(vUv+dy).z);
        vec4 delta = abs(z - p.z);
        float jump = max(max(delta.x,delta.y),max(delta.z,delta.w));
        vSupport = p.w;
        if (jump > 0.075) {
          vec3 color = sqrt(texture2D(uImageTexture, vUv).rgb);
          float riskX = max(edgeRisk(delta.x,vUv-dx,color),edgeRisk(delta.y,vUv+dx,color));
          float riskY = max(edgeRisk(delta.z,vUv-dy,color),edgeRisk(delta.w,vUv+dy,color));
          vSupport *= 1.0 - max(riskX,riskY);
        }
        float ray = 1.0 - p.z / uPhotoRayDistance;
        float aspect = max(0.25, abs(portraitPosition(vec2(0.999,0.5)).x));
        float density = 384.0 * uDprScale / max(1.0, uViewportHeightPx * projectionMatrix[1][1]);
        float area = 0.785398 * uPointSize*uPointSize * (1.0+uSizeJitter*uSizeJitter/3.0)
                     * (1.0-uSoftness+0.3*uSoftness*uSoftness);
        vGain = area * density*density * uPhotoEnergy / (aspect * ray*ray);
        vec2 slope = vec2((z.y-z.x)/aspect, z.w-z.z);
        // Central differences in world units. Suppress false shadows where
        // a neighbouring sample belongs to another depth layer.
        vGradient = slope * (1.0 - smoothstep(0.045,0.14,jump)) / (8.0*texel.y);
        float stretch = abs(dot(slope, cameraPosition.xy)) / (8.0*texel.y*uPhotoRayDistance);
        vWeight = smoothstep(0.02,0.14,length(cameraPosition.xy)) *
          mix(0.12, 0.98, smoothstep(0.035,0.36,stretch));
        p.xy *= ray;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p.xyz,1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uImageTexture, uPhotoDetail;
      uniform float uBrightness, uAoStrength, uLightStrength;
      ${LIGHT_DIRECTION_GLSL}
      varying vec2 vUv;
      varying vec2 vGradient;
      varying float vSupport, vGain, vWeight;
      void main() {
        vec4 src = texture2D(uImageTexture, vUv);
        vec3 detail = texture2D(uPhotoDetail, vUv).rgb;
        if (vSupport < 0.92) discard;
        src.rgb = mix(src.rgb, detail, 0.86 * smoothstep(0.92,1.0,vSupport));
        vec3 light = lightDirection();
        vec3 normal = normalize(vec3(-vGradient, 1.0));
        float relief = clamp(dot(normal,light)-light.z,-0.22,0.22);
        float diffuse = mix(1.0, 0.5 + 0.5*(light.z + relief), uLightStrength);
        float gain = min(vGain, 1.5) * diffuse * mix(1.0,src.a,uAoStrength);
        gl_FragColor = vec4(src.rgb * gain * uBrightness, vWeight);
      }
    `,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 255, 255), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  return mesh;
}
