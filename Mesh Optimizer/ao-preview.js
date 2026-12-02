import * as THREE from './vendor/three.module.js';

export function createAoRange(pass, backdrop, isBackdrop = (object) => {
  for (let node = object; node; node = node.parent) if (node === backdrop) return true;
  return false;
}) {
  const uniforms = {
    uAoApplyRange: { value: false }, uAoRangeEnabled: { value: false }, uAoFloorOnly: { value: false },
    uAoDepth: { value: pass.normalRenderTarget.depthTexture }, uAoNormal: { value: pass.normalRenderTarget.texture },
    uAoCameraWorld: { value: new THREE.Matrix4() }, uAoInverseProjection: { value: new THREE.Matrix4() },
    uAoBoundsMin: { value: new THREE.Vector3() }, uAoBoundsMax: { value: new THREE.Vector3() },
    uAoMaxDistance: { value: 1 }, uAoFalloff: { value: 0.5 },
  };
  pass.normalMaterial.dispose();
  // Keep a backdrop marker in alpha without changing Three's normal RGB channels.
  const normalMaterial = new THREE.ShaderMaterial({
    name: 'AO receiver normals',
    uniforms: THREE.UniformsUtils.clone(THREE.ShaderLib.normal.uniforms),
    vertexShader: THREE.ShaderLib.normal.vertexShader,
    fragmentShader: THREE.ShaderLib.normal.fragmentShader.replace('gl_FragColor.a = 1.0;', 'gl_FragColor.a = opacity;'),
    blending: THREE.NoBlending,
  });
  pass.normalMaterial = normalMaterial;
  normalMaterial.onBeforeRender = function (renderer, scene, camera, geometry, object, group) {
    this.uniforms.opacity.value = Number(isBackdrop(object));
    this.uniformsNeedUpdate = true;
  };
  Object.assign(pass.copyMaterial.uniforms, uniforms);
  pass.copyMaterial.fragmentShader = `
    #include <packing>
    uniform bool uAoApplyRange, uAoRangeEnabled, uAoFloorOnly;
    uniform sampler2D uAoDepth, uAoNormal;
    uniform mat4 uAoCameraWorld, uAoInverseProjection;
    uniform vec3 uAoBoundsMin, uAoBoundsMax;
    uniform float uAoMaxDistance, uAoFalloff;
    float aoReceiverWeight(vec2 uv) {
      if (!uAoRangeEnabled && !uAoFloorOnly) return 1.0;
      float depth = texture2D(uAoDepth, uv).x;
      if (depth >= 1.0) return 0.0;
      vec4 viewPosition = uAoInverseProjection * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
      vec3 worldPosition = (uAoCameraWorld * vec4(viewPosition.xyz / viewPosition.w, 1.0)).xyz;
      float weight = 1.0;
      if (uAoRangeEnabled) {
        vec3 outside = max(max(uAoBoundsMin - worldPosition, worldPosition - uAoBoundsMax), vec3(0.0));
        float distanceFromModel = length(outside);
        weight = uAoFalloff > 0.0
          ? 1.0 - smoothstep(uAoMaxDistance * (1.0 - uAoFalloff), uAoMaxDistance, distanceFromModel)
          : float(distanceFromModel < uAoMaxDistance);
      }
      vec4 normalSample = texture2D(uAoNormal, uv);
      if (uAoFloorOnly && normalSample.a > 0.5) {
        vec3 worldNormal = mat3(uAoCameraWorld) * unpackRGBToNormal(normalSample.rgb);
        weight *= smoothstep(0.5, 0.95, normalize(worldNormal).y);
      }
      return weight;
    }
  ` + pass.copyMaterial.fragmentShader.replace('gl_FragColor = opacity * texel;',
    'if (uAoApplyRange) texel.rgb = mix(vec3(1.0), texel.rgb, aoReceiverWeight(vUv));\n gl_FragColor = opacity * texel;');
  pass.copyMaterial.needsUpdate = true;
  const renderPass = pass.renderPass;
  pass.renderPass = function (renderer, material, ...args) {
    uniforms.uAoApplyRange.value = material === this.copyMaterial
      && material.uniforms.tDiffuse.value === this.blurRenderTarget.texture;
    if (material === this.copyMaterial) material.uniformsNeedUpdate = true;
    return renderPass.call(this, renderer, material, ...args);
  };
  return {
    uniforms,
    update(settings, bounds, camera, radius) {
      uniforms.uAoRangeEnabled.value = settings.aoRangeEnabled && !bounds.isEmpty();
      uniforms.uAoFloorOnly.value = settings.aoBackdropFloorOnly;
      if (!bounds.isEmpty()) {
        uniforms.uAoBoundsMin.value.copy(bounds.min);
        uniforms.uAoBoundsMax.value.copy(bounds.max);
      }
      uniforms.uAoMaxDistance.value = settings.aoMaxDistance * radius;
      uniforms.uAoFalloff.value = settings.aoFalloff / 100;
      camera.updateMatrixWorld();
      uniforms.uAoCameraWorld.value.copy(camera.matrixWorld);
      uniforms.uAoInverseProjection.value.copy(camera.projectionMatrixInverse);
    },
  };
}
