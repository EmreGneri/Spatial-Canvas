import { POINTS_DEPTH_RANGE } from '../engine/buffers.ts';

/** Three uploads sRGB video into a linear-format GPU texture, so custom
 * shaders must decode it explicitly. Photo textures are decoded by sampling
 * their sRGB GPU format already. Keep alpha (AO/coverage) unchanged. */
export const SOURCE_COLOR_GLSL = /* glsl */ `
  uniform float uDecodeVideo;
  uniform vec4 uSourceUvTransform;
  vec2 sourceColorUv(vec2 uv) {
    // Standalone materials without Engine keep identity UVs.
    return uSourceUvTransform.z > 0.0 && uSourceUvTransform.w > 0.0
      ? uv * uSourceUvTransform.zw + uSourceUvTransform.xy : uv;
  }
  vec4 decodeSourceColor(vec4 texel) {
    if (uDecodeVideo > 0.5) {
      texel.rgb = mix(
        pow((texel.rgb + vec3(0.055)) / 1.055, vec3(2.4)),
        texel.rgb / 12.92,
        vec3(lessThanEqual(texel.rgb, vec3(0.04045)))
      );
    }
    return texel;
  }
`;

// Grid UVs are bottom-up, whereas decoded image rows and packed splats
// start at the top. Apply the source crop once, then subtract motion.
export const LIVE_MASK_GLSL = /* glsl */ `
  uniform sampler2D uLiveMask;
  uniform float uLiveMaskOn;
  uniform vec2 uLiveMaskOffset;
  float presentedOpacity(vec2 uv, float previous, float background) {
    if (uLiveMaskOn < 0.5) return previous;
    vec2 p = sourceColorUv(uv) - uLiveMaskOffset;
    if (any(lessThan(p,vec2(0.0))) || any(greaterThan(p,vec2(1.0)))) return background;
    return texture2D(uLiveMask,p).r >= 0.5 ? 1.0 : background;
  }
`;

// Photo samples stretched between a subject and the background behind it. The
// front view keeps them (uReveal 0); from the side hiddenSurface.ts replaces them.
export const TORN_GLSL = /* glsl */ `
  uniform sampler2D uTorn;
  uniform float uReveal;
  /** side: how much of the subject's side, in depth units, is kept before its stretched tail. */
  float tornAt(vec2 uv, float worldZ, float side) {
    if (uReveal <= 0.0) return 0.0;
    vec3 edge = texture2D(uTorn, uv).rgb;
    float depth = worldZ / ${POINTS_DEPTH_RANGE.toFixed(1)} + 0.5;
    return uReveal * max(edge.g * smoothstep(side, side * 1.4, edge.r - depth), step(depth + 0.004, edge.b));
  }
`;

/** `lightDirection()`: uLightDir, swung around the view axis by uLightMotion; at 0 exactly uLightDir. */
export const LIGHT_DIRECTION_GLSL = /* glsl */ `
  uniform vec3 uLightDir;
  uniform float uLightMotion, uTime;
  vec3 lightDirection() {
    float angle = uLightMotion * 2.2 * sin(uTime * 0.8), c = cos(angle), s = sin(angle);
    return normalize(vec3(mat2(c, s, -s, c) * uLightDir.xy, uLightDir.z));
  }
`;

// The shell of an unseparated photo covers the whole source, so it can show the photo itself
// instead of the 512² colour grid of the particles.
export const SHELL_DETAIL_GLSL = /* glsl */ `
  uniform sampler2D uShellDetail;
  uniform float uShellDetailOn;
  vec3 shellColor(vec2 uv, vec3 grid) {
    return uShellDetailOn > 0.5 ? texture2D(uShellDetail, uv).rgb : grid;
  }
`;

export const VIDEO_SPLAT_GLSL = /* glsl */ `
  ${SOURCE_COLOR_GLSL}
  ${LIVE_MASK_GLSL}
  uniform sampler2D uImageTexture;
  uniform float uVideoGrid, uObjectSeparation, uVideoRayDistance;
  vec4 videoSplat(float index, inout vec4 center, inout float opacity) {
    vec2 uv = (vec2(mod(index,uVideoGrid),floor(index/uVideoGrid)) + 0.5) / uVideoGrid;
    uv.y = 1.0 - uv.y;
    if (uObjectSeparation > 0.5) {
      opacity = presentedOpacity(uv, opacity < 0.5 ? 0.0 : opacity, 0.0);
    }
    center.xy *= max(0.1, 1.0 - center.z / uVideoRayDistance);
    return decodeSourceColor(texture2D(uImageTexture,sourceColorUv(uv)));
  }
`;
