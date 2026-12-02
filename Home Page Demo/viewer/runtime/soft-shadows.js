import * as THREE from './vendor/three.module.js';
import { shadowDefaults } from './look-settings.js';

// The original viewer's blocker search and distance-dependent penumbra, on a separate shadow layer.
const SOFT_SHADOW_GLSL = `
uniform float uSoftLight, uShadowFade, uFadeDist, uShadowW, uShadowH, uShadowRange, uContactRadius;
float softDepth(vec2 uv) {
#if NUM_DIR_LIGHT_SHADOWS > 0
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return 1.0;
#if __VERSION__ >= 300
  return unpackRGBAToDepth(textureLod(directionalShadowMap[0], uv, 0.0));
#else
  return unpackRGBAToDepth(texture2D(directionalShadowMap[0], uv));
#endif
#else
  return 1.0;
#endif
}
float softShadowMask() {
#if NUM_DIR_LIGHT_SHADOWS > 0
  vec3 sc = vDirectionalShadowCoord[0].xyz / vDirectionalShadowCoord[0].w;
  if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0 || sc.z < 0.0 || sc.z > 1.0) return 1.0;
  float zR = sc.z + directionalLightShadows[0].shadowBias;
  float spin = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831853;
  vec2 size = vec2(uShadowW, uShadowH);
  vec2 searchUV = max(uSoftLight * zR * uShadowRange, uContactRadius) / size;
  float sum = 0.0, count = 0.0;
  for (int i = 0; i < 20; i++) {
    float a = float(i) * 2.399963 + spin, r = sqrt((float(i) + 0.5) / 20.0);
    float d = softDepth(sc.xy + vec2(cos(a), sin(a)) * r * searchUV);
    if (d < zR) { sum += d; count += 1.0; }
  }
  if (count < 1.5) return 1.0;
  float dist = max(0.0, (zR - sum / count) * uShadowRange);
  vec2 penumbra = max(uSoftLight * dist, uContactRadius) / size;
  float lit = 0.0;
  for (int i = 0; i < 28; i++) {
    float a = float(i) * 2.399963 + spin, r = sqrt((float(i) + 0.5) / 28.0);
    if (zR <= softDepth(sc.xy + vec2(cos(a), sin(a)) * r * penumbra)) lit += 1.0;
  }
  return mix(lit / 28.0, 1.0, uShadowFade * smoothstep(0.0, uFadeDist, dist));
#else
  return 1.0;
#endif
}`;

export function createPreviewLight(renderer, scene, root) {
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  const light = new THREE.DirectionalLight();
  light.name = 'Preview key light';
  scene.add(light, light.target);
  const uniforms = {
    uSoftLight: { value: 0 }, uShadowFade: { value: 0 }, uFadeDist: { value: 1 },
    uShadowW: { value: 1 }, uShadowH: { value: 1 }, uShadowRange: { value: 1 }, uContactRadius: { value: 0.001 },
  };
  const shadowMaterial = new THREE.ShadowMaterial({
    opacity: 0.5, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
  shadowMaterial.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <shadowmask_pars_fragment>', '#include <shadowmask_pars_fragment>\n' + SOFT_SHADOW_GLSL)
      .replace('( 1.0 - getShadowMask() )', '( 1.0 - softShadowMask() )');
  };
  shadowMaterial.customProgramCacheKey = () => 'preview-contact-soft-shadows-v1';
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), shadowMaterial);
  floor.name = 'Preview shadow floor (not exported)';
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);
  const bounds = new THREE.Box3(new THREE.Vector3(-0.5, 0, -0.5), new THREE.Vector3(0.5, 1, 0.5));
  const center = new THREE.Vector3(), corner = new THREE.Vector3(), sphere = new THREE.Sphere();
  const layers = [];
  const opacityCasters = new WeakMap();
  let settings = { ...shadowDefaults }, radius = 1, backdrop = null, fitDirty = true, suspended = false;

  function invalidate() { renderer.shadowMap.needsUpdate = true; }
  function fit() {
    bounds.getBoundingSphere(sphere);
    radius = Math.max(sphere.radius, 0.0001);
    center.copy(sphere.center);
    const az = THREE.MathUtils.degToRad(settings.keyAzimuth), el = THREE.MathUtils.degToRad(settings.keyElevation);
    light.target.position.copy(center);
    light.position.set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).multiplyScalar(radius * 8).add(center);
    light.updateMatrixWorld();
    light.target.updateMatrixWorld();
    const camera = light.shadow.camera;
    camera.position.copy(light.position);
    camera.lookAt(center);
    camera.updateMatrixWorld();
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < 8; i++) {
      corner.set(i & 1 ? bounds.max.x : bounds.min.x, i & 2 ? bounds.max.y : bounds.min.y, i & 4 ? bounds.max.z : bounds.min.z)
        .applyMatrix4(camera.matrixWorldInverse);
      minX = Math.min(minX, corner.x); maxX = Math.max(maxX, corner.x);
      minY = Math.min(minY, corner.y); maxY = Math.max(maxY, corner.y);
    }
    const span = Math.max(maxX - minX, maxY - minY), margin = span * 0.05 + radius * (0.025 + settings.shadowSoft * 0.003);
    Object.assign(camera, { left: minX - margin, right: maxX + margin, bottom: minY - margin, top: maxY + margin, near: radius * 0.05, far: radius * 40 });
    camera.updateProjectionMatrix();
    const texel = Math.max(camera.right - camera.left, camera.top - camera.bottom) / settings.shadowMapSize;
    light.shadow.normalBias = texel * settings.shadowNormalBias;
    light.shadow.bias = settings.shadowBias;
    light.shadow.radius = Math.min(3, settings.shadowSoft);
    uniforms.uShadowW.value = camera.right - camera.left;
    uniforms.uShadowH.value = camera.top - camera.bottom;
    uniforms.uShadowRange.value = camera.far - camera.near;
    uniforms.uSoftLight.value = settings.shadowSoft * 0.006;
    uniforms.uContactRadius.value = Math.max(radius * settings.shadowContact / 100, texel * 0.25);
    uniforms.uFadeDist.value = radius * settings.shadowFadeDistance;
    floor.position.set(center.x, bounds.min.y - radius * 0.0005, center.z);
    floor.scale.setScalar(radius * 50);
    fitDirty = false;
    invalidate();
  }
  function releaseCaster(object) {
    const entry = opacityCasters.get(object);
    if (!entry) return;
    object.geometry.removeEventListener('dispose', entry.dispose);
    object.customDepthMaterial = entry.previousDepth;
    object.onBeforeShadow = entry.beforeShadow;
    entry.depth.dispose();
    opacityCasters.delete(object);
  }
  function syncCasters() {
    root.traverse((object) => {
      if (!object.isMesh) return;
      object.castShadow = true;
      object.receiveShadow = true;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) material.shadowSide = THREE.DoubleSide;
      if (!opacityCasters.has(object)) {
        const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, alphaHash: true });
        depth.onBeforeCompile = (shader) => {
          shader.fragmentShader = shader.fragmentShader
            .replace('#if DEPTH_PACKING == 3200\n\tuniform float opacity;\n#endif', 'uniform float opacity;')
            .replace('vec4 diffuseColor = vec4( 1.0 );', 'vec4 diffuseColor = vec4( 1.0, 1.0, 1.0, opacity );');
        };
        depth.customProgramCacheKey = () => 'preview-opacity-shadows-v1';
        const previousDepth = object.customDepthMaterial;
        object.customDepthMaterial = depth;
        const beforeShadow = object.onBeforeShadow;
        object.onBeforeShadow = function (renderer, object, camera, shadowCamera, geometry, depthMaterial, group) {
          beforeShadow.call(this, renderer, object, camera, shadowCamera, geometry, depthMaterial, group);
          const source = Array.isArray(this.material) ? this.material[group.materialIndex] : this.material;
          if (depthMaterial.opacity !== source.opacity) {
            depthMaterial.opacity = source.opacity;
            depthMaterial.needsUpdate = true;
          }
        };
        const dispose = () => releaseCaster(object);
        object.geometry.addEventListener('dispose', dispose);
        opacityCasters.set(object, { depth, previousDepth, beforeShadow, dispose });
      }
    });
    invalidate();
  }
  function setModelBounds(box) {
    if (!box.isEmpty()) bounds.copy(box);
    syncCasters();
    fitDirty = true;
  }
  function configure(lighting) {
    settings = Object.fromEntries(Object.keys(shadowDefaults).map((key) => [key, lighting[key]]));
    light.visible = settings.keyEnabled;
    light.color.set(settings.keyColor);
    light.intensity = settings.keyIntensity;
    if (light.shadow.mapSize.x !== settings.shadowMapSize) {
      light.shadow.map?.dispose();
      light.shadow.map = null;
      light.shadow.mapSize.set(settings.shadowMapSize, settings.shadowMapSize);
    }
    shadowMaterial.opacity = settings.shadowStrength;
    uniforms.uShadowFade.value = settings.shadowFade;
    fitDirty = true;
    invalidate();
  }
  function bindBackdrop(group) {
    for (const layer of layers) layer.removeFromParent();
    layers.length = 0;
    backdrop = group;
    const meshes = [];
    group.traverse((object) => { if (object.isMesh) meshes.push(object); });
    for (const mesh of meshes) {
      mesh.receiveShadow = false;
      const layer = new THREE.Mesh(mesh.geometry, shadowMaterial);
      layer.name = 'Preview soft-shadow receiver';
      layer.receiveShadow = true;
      layer.renderOrder = 1;
      mesh.add(layer);
      layers.push(layer);
    }
    invalidate();
  }
  return {
    light, floor, uniforms, shadowMaterial, layers, configure, invalidate, syncCasters, setModelBounds, bindBackdrop,
    clearModel() { root.traverse(releaseCaster); },
    frame(animated, suspend) {
      if (suspended !== suspend) { suspended = suspend; invalidate(); }
      const enabled = settings.keyEnabled && settings.shadowsEnabled && !suspended && settings.keyIntensity > 0;
      light.castShadow = enabled;
      floor.visible = enabled && root.children.length > 0 && !backdrop?.visible;
      for (const layer of layers) layer.visible = enabled;
      if (animated && enabled) {
        root.traverse((object) => { if (object.isSkinnedMesh) object.computeBoundingBox(); });
        const box = new THREE.Box3().setFromObject(root);
        if (!box.isEmpty()) bounds.copy(box);
        fitDirty = true;
      }
      if (fitDirty) fit();
    },
  };
}
