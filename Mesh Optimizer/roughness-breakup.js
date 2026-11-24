export function createRoughnessBreakup(texture, ready) {
  const materialParticipation = new WeakMap();
  const uniforms = {
    uRoughnessBreakupMap: texture, uRoughnessBreakupReady: ready,
    uRoughnessBreakupBlend: { value: 0 }, uRoughnessBreakupScale: { value: 1 },
  };
  return {
    uniforms,
    update(settings) {
      uniforms.uRoughnessBreakupBlend.value = settings.enabled ? settings.blend : 0;
      uniforms.uRoughnessBreakupScale.value = settings.scale;
    },
    enable(material, enabled = true) {
      if (!material.isMeshStandardMaterial) return;
      const participation = materialParticipation.get(material);
      if (participation) { participation.value = Number(enabled); return; }
      const useGlobalRoughness = { value: Number(enabled) };
      materialParticipation.set(material, useGlobalRoughness);
      const previousCompile = material.onBeforeCompile;
      const previousKey = material.customProgramCacheKey();
      material.onBeforeCompile = function (shader, renderer) {
        previousCompile.call(this, shader, renderer);
        Object.assign(shader.uniforms, uniforms);
        shader.uniforms.uUseGlobalRoughness = useGlobalRoughness;
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vRoughnessBreakupPosition;')
          .replace('#include <project_vertex>', `#include <project_vertex>
vec4 breakupPosition = vec4(transformed, 1.0);
#ifdef USE_BATCHING
breakupPosition = batchingMatrix * breakupPosition;
#endif
#ifdef USE_INSTANCING
breakupPosition = instanceMatrix * breakupPosition;
#endif
vRoughnessBreakupPosition = (modelMatrix * breakupPosition).xyz;`);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', `#include <common>
varying vec3 vRoughnessBreakupPosition;
uniform sampler2D uRoughnessBreakupMap;
uniform float uRoughnessBreakupReady, uRoughnessBreakupBlend, uRoughnessBreakupScale, uUseGlobalRoughness;`)
          .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
if (uUseGlobalRoughness > 0.5 && uRoughnessBreakupReady > 0.5 && uRoughnessBreakupBlend > 0.0) {
  vec3 breakupPosition = vRoughnessBreakupPosition * uRoughnessBreakupScale;
  vec3 breakupWeights = pow(abs(inverseTransformDirection(normal, viewMatrix)), vec3(4.0));
  breakupWeights /= max(dot(breakupWeights, vec3(1.0)), 0.00001);
  float breakupRoughness = dot(breakupWeights, vec3(
    texture2D(uRoughnessBreakupMap, breakupPosition.yz).r,
    texture2D(uRoughnessBreakupMap, breakupPosition.xz).r,
    texture2D(uRoughnessBreakupMap, breakupPosition.xy).r));
  roughnessFactor = mix(roughnessFactor, breakupRoughness, uRoughnessBreakupBlend);
}`);
      };
      material.customProgramCacheKey = () => previousKey + '|global-roughness-breakup-v2';
      material.needsUpdate = true;
    },
  };
}
