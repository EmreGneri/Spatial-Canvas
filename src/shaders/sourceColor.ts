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
