import { EffectComposer } from './runtime/vendor/addons/postprocessing/EffectComposer.js';
import { RenderPass } from './runtime/vendor/addons/postprocessing/RenderPass.js';
import { SSAOPass } from './runtime/vendor/addons/postprocessing/SSAOPass.js';
import { OutputPass } from './runtime/vendor/addons/postprocessing/OutputPass.js';
import { ShaderPass } from './runtime/vendor/addons/postprocessing/ShaderPass.js';
import { FXAAShader } from './runtime/vendor/addons/shaders/FXAAShader.js';
import { DepthOfFieldPass } from './runtime/dof-preview.js';
import { Box3 } from './runtime/vendor/three.module.js';
import { createAoRange } from './runtime/ao-preview.js';
import { lightingDefaults } from './runtime/look-settings.js';
import { validateViewerOverrides } from './runtime/viewer-overrides.js';

export function createLegacyPostprocessing(renderer, scene, camera, configureMaterial) {
  const composer = new EffectComposer(renderer), beauty = new RenderPass(scene, camera);
  const ssao = new SSAOPass(scene, camera), dof = new DepthOfFieldPass(scene, camera);
  const fxaa = new ShaderPass(FXAAShader);
  const bounds = new Box3(), aoRange = createAoRange(ssao, null, (object) => !object.geometry.hasAttribute('_piece'));
  ssao.ssaoMaterial.uniforms.uAoStrength = { value: lightingDefaults.aoStrength };
  ssao.ssaoMaterial.fragmentShader = 'uniform float uAoStrength;\n' + ssao.ssaoMaterial.fragmentShader
    .replace('1.0 - occlusion', '1.0 - clamp(occlusion * uAoStrength, 0.0, 1.0)');
  composer.addPass(beauty); composer.addPass(ssao); composer.addPass(dof);
  composer.addPass(new OutputPass()); composer.addPass(fxaa);
  configureMaterial(ssao.normalMaterial); configureMaterial(dof.depthMaterial);
  const originalVisibility = ssao.overrideVisibility.bind(ssao);
  ssao.overrideVisibility = () => {
    originalVisibility();
    scene.traverse((object) => {
      if (object.isMesh && (Array.isArray(object.material) ? object.material : [object.material])
        .some((material) => material.transparent || material.transmission > 0)) object.visible = false;
    });
  };
  const gl = renderer.getContext();
  const samples = renderer.capabilities.isWebGL2
    ? Array.from(gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES)) : [];
  let settings = null, aaMode = 'native', currentWidth = 0, currentHeight = 0, currentRatio = renderer.getPixelRatio();
  function resize(width, height) {
    currentWidth = width; currentHeight = height;
    const ratio = renderer.getPixelRatio();
    if (ratio !== currentRatio) { currentRatio = ratio; composer.setPixelRatio(ratio); }
    composer.setSize(width, height);
    const quality = settings?.aoQuality ?? lightingDefaults.aoQuality;
    ssao.setSize(Math.max(1, Math.round(width * ratio * quality)),
      Math.max(1, Math.round(height * ratio * quality)));
    fxaa.uniforms.resolution.value.set(1 / (width * ratio), 1 / (height * ratio));
  }
  return {
    resize,
    setSettings(value) {
      settings = validateViewerOverrides(value);
      aaMode = settings.enabled ? settings.aaMode : 'native';
      if (aaMode.startsWith('msaa') && !samples.includes(Number(aaMode.slice(4)))) aaMode = 'fxaa';
      const count = aaMode.startsWith('msaa') ? Number(aaMode.slice(4)) : 0;
      for (const target of [composer.renderTarget1, composer.renderTarget2]) if (target.samples !== count) {
        target.dispose(); target.samples = count;
      }
      fxaa.enabled = aaMode === 'fxaa';
      if (currentWidth && currentHeight) resize(currentWidth, currentHeight);
      return { aaMode, ssaoEnabled: settings.enabled && settings.ssaoEnabled, dofEnabled: settings.enabled && settings.dofEnabled };
    },
    render(camera, radius, target, width, height, model) {
      if (!settings?.enabled) return false;
      beauty.camera = ssao.camera = dof.camera = camera;
      const perspective = camera.isPerspectiveCamera ? 1 : 0;
      if (ssao.ssaoMaterial.defines.PERSPECTIVE_CAMERA !== perspective) {
        ssao.ssaoMaterial.defines.PERSPECTIVE_CAMERA = perspective; ssao.ssaoMaterial.needsUpdate = true;
      }
      ssao.enabled = settings.ssaoEnabled && settings.aoStrength > 0;
      ssao.kernelRadius = radius * settings.aoRadius / 100;
      ssao.minDistance = radius * settings.aoBias / 100 / (camera.far - camera.near);
      ssao.maxDistance = radius * settings.aoDistance / 100 / (camera.far - camera.near);
      const uniforms = ssao.ssaoMaterial.uniforms;
      uniforms.uAoStrength.value = settings.aoStrength;
      uniforms.cameraNear.value = camera.near; uniforms.cameraFar.value = camera.far;
      uniforms.cameraProjectionMatrix.value.copy(camera.projectionMatrix);
      uniforms.cameraInverseProjectionMatrix.value.copy(camera.projectionMatrixInverse);
      aoRange.update(settings, bounds.setFromObject(model), camera, radius);
      dof.update(settings, radius, target, renderer.getPixelRatio());
      if (currentWidth !== width || currentHeight !== height || currentRatio !== renderer.getPixelRatio()) resize(width, height);
      composer.render();
      return true;
    },
  };
}
