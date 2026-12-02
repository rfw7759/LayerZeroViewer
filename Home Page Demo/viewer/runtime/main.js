// UI + live preview. The heavy lifting happens in worker.js; the preview loads the produced GLB
// through the same GLTFLoader + MeshoptDecoder stack the viewers use, with a minimal version of
// the viewer's shader (baked _BASECOLOR/_PBR per vertex, _EXPLODE slider).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { SSAOPass } from 'three/addons/postprocessing/SSAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { FXAAShader } from 'three/addons/shaders/FXAAShader.js';
import { paletteGlb } from './group-materials.js';
import { readGlbViews, writeGlbViews } from './glb-views.js';
import { getMaterialFinish } from './pipeline.js';
import { createDefaultLibrary, newLibraryMaterial, validateMaterialLibrary, libraryBindings, materialGroupName, roughnessBreakupDefaults } from './material-library.js';
import { lightingDefaults, shadowDefaults, dofDefaults, aoRangeDefaults, validateLighting, validateAnimationViews, settingsRequest } from './look-settings.js';
import { createScenePreview } from './scene-preview.js';
import { createPreviewLight } from './soft-shadows.js';
import { loadPreviewTexture, getPreviewAssetBytes, rememberPreviewAsset, setPreviewAssetSources, getPreviewAssetSources, snapshotPreviewAssets } from './preview-assets.js';
import { buildModelZip, buildSceneZip, readBundleZip, projectAssets } from './project-bundle.js';
import { createRoughnessBreakup } from './roughness-breakup.js';
import { createAnimationPreview } from './animation-preview.js';
import { DepthOfFieldPass } from './dof-preview.js';
import { createAoRange } from './ao-preview.js';
import { validateViewerOverrides, overrideViewerLighting } from './viewer-overrides.js';
import { createViewerActivity } from './viewer-activity.js';

const $ = (id) => document.getElementById(id);
let invalidatePreview = () => {};

// ---------- three.js preview ----------
const renderer = new THREE.WebGLRenderer({ antialias: false });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1;
renderer.outputColorSpace = THREE.SRGBColorSpace;
$('app').appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#1b1d22');
let environmentTarget = null;
async function loadEnvironment(throwOnError = false) {
  $('reloadEnvironment').disabled = true;
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  let hdr;
  try {
    const asset = await loadPreviewTexture(new RGBELoader(), 'light.hdr');
    hdr = asset.texture;
    const next = pmrem.fromEquirectangular(hdr);
    const previous = environmentTarget;
    environmentTarget = next;
    scene.environment = next.texture;
    rememberPreviewAsset('light.hdr', asset.bytes);
    previous?.dispose();
    $('lightingStatus').textContent = 'light.hdr lighting from ' + asset.source + ' · ACES tone mapping';
  } catch (error) {
    $('lightingStatus').textContent = 'HDR lighting failed: ' + error.message
      + (environmentTarget ? ' Keeping the previous lighting.' : '');
    log('HDR lighting failed: ' + error.message);
    if (throwOnError) throw error;
  } finally {
    if (hdr) hdr.dispose();
    pmrem.dispose();
    $('reloadEnvironment').disabled = false;
    invalidatePreview();
  }
}
$('reloadEnvironment').addEventListener('click', () => loadEnvironment());
const environmentReady = loadEnvironment();

const camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 0.01, 100);
camera.position.set(2, 1.6, 2.5);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;

const hdrRotation = { value: new THREE.Matrix3() };
const rotatedMaterials = new WeakSet();
function enableHdrRotation(mat) {
  if (!mat.isMeshStandardMaterial || rotatedMaterials.has(mat)) return;
  rotatedMaterials.add(mat);
  const previousCompile = mat.onBeforeCompile;
  const previousKey = mat.customProgramCacheKey();
  mat.onBeforeCompile = function (shader, renderer) {
    previousCompile.call(this, shader, renderer);
    shader.uniforms.uHdrRotation = hdrRotation;
    shader.fragmentShader = shader.fragmentShader.replace('#include <envmap_physical_pars_fragment>',
      'uniform mat3 uHdrRotation;\n' + THREE.ShaderChunk.envmap_physical_pars_fragment
        .replace('textureCubeUV( envMap, worldNormal,', 'textureCubeUV( envMap, uHdrRotation * worldNormal,')
        .replace('textureCubeUV( envMap, reflectVec,', 'textureCubeUV( envMap, uHdrRotation * reflectVec,'));
  };
  mat.customProgramCacheKey = () => previousKey + '|hdr-rotation';
  mat.needsUpdate = true;
}

const gl = renderer.getContext();
const supportedSamples = renderer.capabilities.isWebGL2
  ? Array.from(gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES)) : [];
for (const option of $('aaMode').options) {
  if (option.value.startsWith('msaa')) option.disabled = !supportedSamples.includes(Number(option.value.slice(4)));
}
const defaultAaMode = supportedSamples.includes(4) ? 'msaa4' : 'fxaa';
$('aaMode').value = defaultAaMode;
if (defaultAaMode === 'fxaa') $('aaHint').textContent = '4x MSAA is unavailable on this GPU; FXAA is selected. Disabled MSAA levels are unsupported.';

let composer = null, ssao = null, fxaa = null, dof = null, modelRadius = 1;
let dofSettings = { ...dofDefaults };
let aoRange = null, aoRangeSettings = { ...aoRangeDefaults };
function updateAntiAliasing() {
  if (!composer) return;
  const mode = $('aaMode').value;
  const samples = mode.startsWith('msaa') ? Number(mode.slice(4)) : 0;
  for (const target of [composer.renderTarget1, composer.renderTarget2]) if (target.samples !== samples) {
    target.dispose();
    target.samples = samples;
  }
  fxaa.enabled = mode === 'fxaa';
}
function resizePostprocessing() {
  if (!composer) return;
  composer.setSize(innerWidth, innerHeight);
  const scale = renderer.getPixelRatio() * Number($('aoQuality').value);
  ssao.setSize(Math.max(1, Math.round(innerWidth * scale)), Math.max(1, Math.round(innerHeight * scale)));
  fxaa.uniforms.resolution.value.set(1 / (innerWidth * renderer.getPixelRatio()), 1 / (innerHeight * renderer.getPixelRatio()));
}
function createPostprocessing() {
  composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  ssao = new SSAOPass(scene, camera);
  ssao.ssaoMaterial.uniforms.uAoStrength = { value: 1 };
  ssao.ssaoMaterial.fragmentShader = 'uniform float uAoStrength;\n' + ssao.ssaoMaterial.fragmentShader
    .replace('1.0 - occlusion', '1.0 - clamp(occlusion * uAoStrength, 0.0, 1.0)');
  const overrideVisibility = ssao.overrideVisibility.bind(ssao);
  ssao.overrideVisibility = () => {
    overrideVisibility();
    scene.traverse((object) => {
      if (object.isMesh && (Array.isArray(object.material) ? object.material : [object.material])
        .some((mat) => mat.transparent || mat.transmission > 0)) object.visible = false;
    });
  };
  aoRange = createAoRange(ssao, scenePreview.backdrop);
  composer.addPass(ssao);
  dof = new DepthOfFieldPass(scene, camera);
  composer.addPass(dof);
  composer.addPass(new OutputPass());
  // FXAA expects display-referred color, so it follows ACES and the sRGB output conversion.
  fxaa = new ShaderPass(FXAAShader);
  composer.addPass(fxaa);
  updateAntiAliasing();
  resizePostprocessing();
}
function updateSsao() {
  const range = camera.far - camera.near;
  ssao.kernelRadius = modelRadius * Number($('aoRadius').value) / 100;
  ssao.minDistance = modelRadius * Number($('aoBias').value) / 100 / range;
  ssao.maxDistance = modelRadius * Number($('aoDistance').value) / 100 / range;
  const uniforms = ssao.ssaoMaterial.uniforms;
  uniforms.uAoStrength.value = Number($('aoStrength').value);
  uniforms.cameraNear.value = camera.near;
  uniforms.cameraFar.value = camera.far;
  uniforms.cameraProjectionMatrix.value.copy(camera.projectionMatrix);
  uniforms.cameraInverseProjectionMatrix.value.copy(camera.projectionMatrixInverse);
  aoRange.update(aoRangeSettings, modelBox, camera, modelRadius);
}

const tabs = ['optimize', 'load', 'lighting', 'materials', 'scene', 'animation', 'export'];
function selectTab(tab) {
  for (const name of tabs) {
    const selected = name === tab;
    $(name + 'Tab').setAttribute('aria-selected', String(selected));
    $(name + 'Tab').tabIndex = selected ? 0 : -1;
    $(name + 'Panel').hidden = !selected;
  }
}
for (const name of tabs) {
  $(name + 'Tab').addEventListener('click', () => selectTab(name));
  $(name + 'Tab').addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs[tabs.length - 1]
      : tabs[(tabs.indexOf(name) + (event.key === 'ArrowLeft' ? tabs.length - 1 : 1)) % tabs.length];
    selectTab(next);
    $(next + 'Tab').focus();
  });
}
function updateLighting() {
  hdrRotation.value.setFromMatrix4(new THREE.Matrix4().makeRotationY(-THREE.MathUtils.degToRad(Number($('hdrRotation').value))));
  renderer.toneMappingExposure = Number($('exposure').value);
  for (const [id, decimals, suffix] of [
    ['hdrRotation', 0, '°'], ['exposure', 2, ''], ['aoStrength', 2, ''],
    ['aoRadius', 1, '%'], ['aoBias', 2, '%'], ['aoDistance', 1, '%'],
  ]) $(id + 'Val').textContent = Number($(id).value).toFixed(decimals) + suffix;
  for (const [id, value] of Object.entries(shadowDefaults)) {
    if (typeof value === 'number' && id !== 'shadowMapSize') {
      const decimals = id === 'shadowBias' ? 5 : ['keyAzimuth', 'keyElevation'].includes(id) ? 0
        : ['shadowContact', 'shadowStrength', 'shadowFade', 'keyIntensity'].includes(id) ? 2 : 1;
      $(id + 'Val').textContent = Number($(id).value).toFixed(decimals);
    }
  }
  previewLight.configure(readLighting().lighting);
  for (const key of Object.keys(dofDefaults)) {
    dofSettings[key] = typeof dofDefaults[key] === 'boolean' ? $(key).checked : Number($(key).value);
    if ($(key + 'Val')) $(key + 'Val').textContent = Number($(key).value).toFixed(key === 'dofMaxBlur' ? 0 : 2);
  }
  $('dofFocusDistance').disabled = dofSettings.dofAutoFocus;
  for (const [key, value] of Object.entries(aoRangeDefaults)) {
    aoRangeSettings[key] = typeof value === 'boolean' ? $(key).checked : Number($(key).value);
    if ($(key + 'Val')) $(key + 'Val').textContent = Number($(key).value).toFixed(key === 'aoFalloff' ? 0 : 2);
  }
}
for (const id of ['hdrRotation', 'exposure', 'aoStrength', 'aoRadius', 'aoBias', 'aoDistance']) {
  $(id).addEventListener('input', updateLighting);
}
$('aoQuality').addEventListener('change', resizePostprocessing);
$('aaMode').addEventListener('change', updateAntiAliasing);
for (const [id, value] of Object.entries(shadowDefaults)) {
  $(id).addEventListener(typeof value === 'boolean' || id === 'shadowMapSize' ? 'change' : 'input', updateLighting);
}
for (const [id, value] of Object.entries(dofDefaults)) {
  $(id).addEventListener(typeof value === 'boolean' ? 'change' : 'input', updateLighting);
}
for (const [id, value] of Object.entries(aoRangeDefaults)) {
  $(id).addEventListener(typeof value === 'boolean' ? 'change' : 'input', updateLighting);
}
for (const option of $('shadowMapSize').options) option.disabled = Number(option.value) > renderer.capabilities.maxTextureSize;
$('shadowMapSize').value = Math.min(shadowDefaults.shadowMapSize, renderer.capabilities.maxTextureSize);
$('resetLighting').addEventListener('click', () => {
  for (const id of ['hdrRotation', 'exposure', 'aoStrength', 'aoRadius', 'aoBias', 'aoDistance', 'aoQuality']) {
    $(id).value = $(id).tagName === 'SELECT' ? '0.5' : $(id).defaultValue;
  }
  $('ssaoEnabled').checked = false;
  $('aaMode').value = defaultAaMode;
  for (const [id, value] of Object.entries(shadowDefaults)) {
    if (typeof value === 'boolean') $(id).checked = value; else $(id).value = value;
  }
  for (const [id, value] of Object.entries(dofDefaults)) {
    if (typeof value === 'boolean') $(id).checked = value; else $(id).value = value;
  }
  for (const [id, value] of Object.entries(aoRangeDefaults)) {
    if (typeof value === 'boolean') $(id).checked = value; else $(id).value = value;
  }
  updateAntiAliasing();
  updateLighting();
  resizePostprocessing();
  lightingStatus('Lighting reset. Click Save lighting to keep these defaults.');
});
function lightingStatus(message, error = false) {
  $('lightingSaveStatus').textContent = message;
  $('lightingSaveStatus').classList.toggle('error', error);
  if (error) log(message);
}
function readLighting() {
  const lighting = {};
  for (const [key, value] of Object.entries(lightingDefaults)) {
    lighting[key] = typeof value === 'boolean' ? $(key).checked : typeof value === 'number' ? Number($(key).value) : $(key).value;
  }
  return validateLighting({ version: 1, lighting });
}
let viewerOverrides = null, viewerBaseLighting = null;
function applyLighting(saved) {
  viewerBaseLighting = validateLighting(saved);
  const lighting = overrideViewerLighting(viewerBaseLighting.lighting, viewerOverrides);
  for (const [key, value] of Object.entries(lighting)) {
    if (typeof value === 'boolean') $(key).checked = value; else $(key).value = value;
  }
  const selected = $('aaMode').selectedOptions[0];
  if (selected.disabled) {
    $('aaHint').textContent = `Saved ${selected.textContent} is unsupported on this GPU; using FXAA.`;
    $('aaMode').value = 'fxaa';
  }
  if ($('shadowMapSize').selectedOptions[0].disabled) {
    $('shadowMapSize').value = Math.min(shadowDefaults.shadowMapSize, renderer.capabilities.maxTextureSize);
    $('shadowHint').textContent = 'Saved shadow resolution is unsupported on this GPU; using ' + $('shadowMapSize').value + '.';
  }
  updateLighting();
  updateAntiAliasing();
  resizePostprocessing();
}
export function setViewerOverrides(value) {
  viewerOverrides = validateViewerOverrides(value);
  applyLighting(viewerBaseLighting || readLighting());
  invalidatePreview();
  return { aaMode: $('aaMode').value, ssaoEnabled: $('ssaoEnabled').checked, dofEnabled: $('dofEnabled').checked };
}
async function loadLighting() {
  try {
    const saved = await settingsRequest('lighting');
    if (saved.lighting !== null) applyLighting(saved);
    $('saveLighting').disabled = false;
    lightingStatus(saved.lighting === null ? 'No saved lighting yet.' : 'Saved lighting loaded.');
  } catch (error) { lightingStatus('Lighting load failed: ' + error.message, true); }
}
$('saveLighting').addEventListener('click', async () => {
  $('saveLighting').disabled = true;
  try {
    await settingsRequest('lighting', readLighting());
    lightingStatus('Lighting saved beside the executable.');
  } catch (error) { lightingStatus('Lighting save failed: ' + error.message, true); }
  finally { $('saveLighting').disabled = false; }
});

const uniforms = { uExplode: { value: 0 }, uExplodeMask: { value: new THREE.Vector3(1, 0, 1) } };
const material = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, metalness: 0, roughness: 0.5 });
material.onBeforeCompile = (sh) => {
  Object.assign(sh.uniforms, uniforms);
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', `#include <common>
attribute vec4 _basecolor; attribute vec4 _pbr; attribute vec3 _explode;
uniform float uExplode; uniform vec3 uExplodeMask; varying vec3 vBase; varying vec3 vPbr;`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>
vBase = pow(_basecolor.rgb, vec3(2.2)); vPbr = _pbr.xyz;
transformed += _explode * uExplodeMask * uExplode;`);
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vBase; varying vec3 vPbr;')
    .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb = vBase;')
    .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = vPbr.x;')
    .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = vPbr.y;');
};
const glassMaterial = new THREE.MeshStandardMaterial({ color: '#ffffff', metalness: 0, roughness: 0.08,
  side: THREE.DoubleSide, transparent: true, opacity: 0.25, depthWrite: false });
glassMaterial.onBeforeCompile = (sh) => {
  Object.assign(sh.uniforms, uniforms);
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\nattribute vec3 _explode; uniform float uExplode; uniform vec3 uExplodeMask;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed += _explode * uExplodeMask * uExplode;');
};
enableHdrRotation(material);
enableHdrRotation(glassMaterial);

const root = new THREE.Group();
scene.add(root);
const modelBox = new THREE.Box3();
const previewLight = createPreviewLight(renderer, scene, root);
const scenePreview = createScenePreview(scene, enableHdrRotation, log, previewLight.invalidate,
  { camera, controls, bindBackdrop: previewLight.bindBackdrop, onCameraEdit: () => animation.cancel(), getModelBounds: (refresh = false) => {
    if (refresh) modelBox.copy(animation.model.getBounds());
    return modelBox;
  } });
const roughnessBreakup = createRoughnessBreakup(scenePreview.uniforms.uBreakupMap, scenePreview.uniforms.uBreakupReady);
let roughnessBreakupSettings = { ...roughnessBreakupDefaults };
let mixer = null, loadedModelName = '';
const outlinerRows = new Map();
const animation = createAnimationPreview(root, uniforms, {
  controls, capture: scenePreview.captureCamera, apply: scenePreview.setCamera,
}, {
  log,
  pauseClips(paused) { if (mixer) mixer.timeScale = paused ? 0 : 1; },
  visibilityChanged() { for (const [object, row] of outlinerRows) row.classList.toggle('off', !animation.model.isVisible(object)); },
  boundsChanged() {
    invalidatePreview();
    modelBox.copy(animation.model.getBounds());
    if (!modelBox.isEmpty()) {
      modelRadius = modelBox.getBoundingSphere(new THREE.Sphere()).radius || 1;
      previewLight.setModelBounds(modelBox);
    } else previewLight.invalidate();
    scenePreview.modelChanged();
  },
});
let palette = createDefaultLibrary(getMaterialFinish);
let activeBindings = {};
const clock = new THREE.Clock();
// debug handle for the console
window.__preview = { scene, root, camera, renderer, uniforms, controls, backdrop: scenePreview,
  roughnessBreakup,
  animation,
  lighting: { hdrRotation, key: previewLight, get ssao() { return ssao; }, get dof() { return dof; }, get composer() { return composer; }, get fxaa() { return fxaa; } } };

let frameRequest = 0, drawing = false;
function syncRenderActivity() {
  if (!viewerActivity.active || document.hidden) {
    cancelAnimationFrame(frameRequest); frameRequest = 0;
    return root.children.length ? captureViewerState() : null;
  } else if (!frameRequest && !drawing) {
    clock.getDelta();
    frameRequest = requestAnimationFrame(loop);
  }
}
const viewerActivity = createViewerActivity(syncRenderActivity);
let dirty = true;
invalidatePreview = () => { dirty = true; syncRenderActivity(); };
controls.addEventListener('change', () => invalidatePreview());
for (const type of ['input', 'change', 'click']) document.addEventListener(type, () => invalidatePreview());
if (viewerActivity.managed && matchMedia('(any-pointer: coarse)').matches) {
  controls.touches.ONE = null;
  controls.touches.TWO = THREE.TOUCH.DOLLY_ROTATE;
  renderer.domElement.style.touchAction = 'pan-y';
}
addEventListener('pagehide', (event) => {
  if (!event.persisted) { renderer.dispose(); renderer.forceContextLoss(); }
});
document.addEventListener('visibilitychange', syncRenderActivity);
function loop() {
  frameRequest = 0;
  if (!viewerActivity.active || document.hidden) return;
  drawing = true; dirty = false;
  const controlsChanged = controls.update();
  if (mixer) mixer.update(clock.getDelta()); else clock.getDelta();
  animation.frame(performance.now());
  if (!composer) createPostprocessing();
  scenePreview.updateClipping(camera, modelRadius);
  previewLight.frame(!!mixer && mixer.timeScale !== 0, $('wire').checked || uniforms.uExplode.value !== 0);
  ssao.enabled = $('ssaoEnabled').checked && !$('wire').checked && uniforms.uExplode.value === 0 && Number($('aoStrength').value) > 0;
  if (ssao.enabled) updateSsao();
  dof.update(dofSettings, modelRadius, controls.target, renderer.getPixelRatio());
  if ($('wire').checked || uniforms.uExplode.value !== 0) dof.enabled = false;
  composer.render();
  if (root.children.length) viewerActivity.rendered();
  drawing = false;
  if (!viewerActivity.managed || dirty || controlsChanged || animation.transitioning || mixer && mixer.timeScale !== 0) syncRenderActivity();
  else viewerActivity.poster(renderer.domElement, captureViewerState());
}
syncRenderActivity();
addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  resizePostprocessing();
  invalidatePreview();
});

// wireframe toggle: applies to the injected shader materials and any GLTF materials in the scene
function setWireframe(on) {
  material.wireframe = on;
  glassMaterial.wireframe = on;
  root.traverse((o) => {
    if (o.isMesh && o.material) for (const m of (Array.isArray(o.material) ? o.material : [o.material])) m.wireframe = on;
  });
  previewLight.invalidate();
}

async function showGlb(buffer, modelName = srcFile.name, prepare = null) {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const gltf = await loader.parseAsync(buffer.slice(0), '');
  if (prepare) prepare(gltf);
    previewLight.clearModel();
    root.clear();
    mixer = null;
    gltf.scene.traverse((o) => {
      if (!o.isMesh) return;
      // viewer-format meshes carry baked colours -> use the injected shader; GLB repacks keep their own materials
      if (o.geometry.attributes._basecolor) {
        o.material = o.name.includes('(glass)') || o.name.includes('_(glass)') ? glassMaterial : material;
      }
      for (const mat of Array.isArray(o.material) ? o.material : [o.material]) {
        enableHdrRotation(mat);
        if (mat.userData.paletteGroup) {
          roughnessBreakup.enable(mat, mat.userData.useGlobalRoughness
            ?? palette.find((entry) => entry.name === mat.userData.paletteGroup)?.useGlobalRoughness !== false);
        }
      }
      o.frustumCulled = false;
    });
    root.add(gltf.scene);
    buildPalette();
    setWireframe($('wire').checked);
    buildOutliner(gltf.scene);
    if (gltf.animations && gltf.animations.length) {
      mixer = new THREE.AnimationMixer(gltf.scene);
      for (const clip of gltf.animations) mixer.clipAction(clip).play();
    }
    const box = new THREE.Box3().setFromObject(root);
    modelBox.copy(box);
    scenePreview.modelChanged();
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    modelRadius = sphere.radius > 0 ? sphere.radius : 1;
    previewLight.setModelBounds(box);
    animation.setModel(gltf.scene, modelName);
    scenePreview.updateClipping(camera, modelRadius);
    loadedModelName = modelName;
    $('exportProject').disabled = false;
    $('projectName').value = modelName.replace(/\.(glb|fbx|obj)$/i, '').slice(0, 80);
    $('exportStatus').textContent = 'Ready to export the current model and look.';
}

// ---------- outliner: collapsible scene hierarchy, click a name to hide/show ----------
function buildOutliner(sceneRoot) {
  const tree = $('tree');
  outlinerRows.clear();
  tree.innerHTML = '';
  const build = (obj, parentEl, depth) => {
    const kids = obj.children.filter((c) => c.isMesh || c.isGroup || c.isObject3D);
    const row = document.createElement('div');
    row.className = 'orow' + (animation.model.isVisible(obj) ? '' : ' off');
    row.style.paddingLeft = depth * 14 + 'px';
    const caret = document.createElement('button');
    caret.type = 'button';
    caret.className = 'caret' + (kids.length ? '' : ' empty');
    caret.textContent = kids.length ? '▸' : '·';
    caret.disabled = !kids.length;
    if (kids.length) {
      caret.setAttribute('aria-label', 'Expand ' + (obj.name || 'group'));
      caret.setAttribute('aria-expanded', 'false');
    }
    const name = document.createElement('span');
    name.className = 'oname' + (obj.isMesh ? ' mesh' : '');
    const tris = obj.isMesh && obj.geometry.index ? ` · ${(obj.geometry.index.count / 3).toLocaleString()}▲` : '';
    name.textContent = (obj.isMesh ? '◆ ' : '▢ ') + (obj.name || (obj.isMesh ? 'mesh' : 'group')) + tris;
    row.append(caret, name);
    parentEl.appendChild(row);
    outlinerRows.set(obj, row);
    const kidBox = document.createElement('div');
    kidBox.hidden = true;
    parentEl.appendChild(kidBox);
    let populated = false;
    const setOpen = (open) => {
      if (open && !populated) {
        for (const child of kids) build(child, kidBox, depth + 1);
        populated = true;
      }
      kidBox.hidden = !open;
      caret.textContent = open ? '▾' : '▸';
      caret.setAttribute('aria-expanded', String(open));
      caret.setAttribute('aria-label', (open ? 'Collapse ' : 'Expand ') + (obj.name || 'group'));
    };
    caret.addEventListener('click', () => { if (kids.length) setOpen(kidBox.hidden); });
    name.addEventListener('click', () => {
      animation.toggleVisibility(obj);
      previewLight.invalidate();
    });
    if (kids.length && depth === 0) setOpen(true);
  };
  for (const child of sceneRoot.children) build(child, tree, 0);
  if (!sceneRoot.children.length) build(sceneRoot, tree, 0);
  $('outliner').hidden = false;
}

// ---------- file handling ----------
let srcFile = null, srcKind = null, mtlFile = null, textureFiles = [];
let busy = false;
function takeFiles(list) {
  if (busy) {
    log('Wait for the current operation to finish before changing files.');
    return;
  }
  const selected = Array.from(list);
  const models = selected.filter((f) => /\.(obj|glb|fbx)$/i.test(f.name));
  if (models.length > 1) {
    $('stage').textContent = 'Choose one model at a time.';
    return;
  }
  if (models.length) {
    const previousKind = srcKind;
    srcFile = models[0];
    srcKind = srcFile.name.split('.').pop().toLowerCase();
    if (srcKind !== previousKind) {
      $('keep').value = srcKind === 'fbx' ? '5' : '10';
      $('errmm').value = srcKind === 'fbx' ? '3' : '1';
      $('keepVal').textContent = $('keep').value + '%';
      $('errmmVal').textContent = Number($('errmm').value).toFixed(1) + ' mm';
    }
    mtlFile = null;
    textureFiles = [];
    canRepack = false;
    $('rerun').disabled = true;
  }
  for (const f of selected) {
    const n = f.name.toLowerCase();
    if (n.endsWith('.mtl')) mtlFile = f;
    else if (!/\.(obj|glb|fbx)$/i.test(n)) textureFiles.push(f);
  }
  const drop = $('drop');
  drop.querySelector('strong').textContent = srcFile ? srcFile.name + ` (${(srcFile.size / 1e6).toFixed(1)} MB)` : 'Drop an .obj, .glb or .fbx here';
  drop.querySelector('span').textContent = srcFile
    ? (srcKind === 'glb' ? 'GLB: materials, textures, animations and skins are kept'
       : srcKind === 'fbx' ? 'FBX: source materials ignored; materials come from deepest groups'
       : mtlFile ? '+ ' + mtlFile.name : 'no .mtl — size rules will pick finishes')
    : 'Select the model and any external textures or .mtl together';
  const viewerOption = $('format').querySelector('[value="viewer"]');
  viewerOption.disabled = !!srcFile && srcKind !== 'obj';
  if (viewerOption.disabled) $('format').value = 'portable';
  drop.classList.toggle('armed', !!srcFile);
  $('run').disabled = !srcFile;
  if (srcFile) $('stage').textContent = 'Ready.';
}
$('pick').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', (e) => { takeFiles(e.target.files); e.target.value = ''; });
let depth = 0;
addEventListener('dragenter', (e) => { e.preventDefault(); if (++depth === 1) $('dropHint').hidden = false; });
addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; $('dropHint').hidden = true; } });
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => {
  e.preventDefault(); depth = 0; $('dropHint').hidden = true;
  if ($('loadTab').getAttribute('aria-selected') === 'true') loadExistingGlb(e.dataTransfer.files, e.target.closest?.('#loadSceneDrop') ? 'scene' : 'model');
  else takeFiles(e.dataTransfer.files);
});

// ---------- options ----------
$('keep').addEventListener('input', () => ($('keepVal').textContent = $('keep').value + '%'));
$('errmm').addEventListener('input', () => ($('errmmVal').textContent = (+$('errmm').value).toFixed(1) + ' mm'));
$('normalAngle').addEventListener('input', () => ($('normalAngleVal').textContent = $('normalAngle').value + '°'));
$('normals').addEventListener('change', () => ($('normalAngleRow').style.display = $('normals').value === 'keep' ? 'none' : ''));
$('wire').addEventListener('change', () => setWireframe($('wire').checked));

// ---------- run ----------
const logEl = $('log');
function log(text) { logEl.textContent += text + '\n'; logEl.scrollTop = logEl.scrollHeight; }
updateLighting();
const lightingReady = loadLighting();
const fmtM = (n) => n >= 1e6 ? (n / 1e6).toFixed(2) + ' M' : n.toLocaleString();
let worker = null, lastGlb = null, lastBin = null, resultKind = null, canRepack = false, wasRepack = false, baseName = 'model';

$('run').addEventListener('click', async () => {
  if (!srcFile) return;
  try {
    await libraryLoad;
    validateMaterialLibrary({ version: 1, materials: palette });
  } catch (error) {
    materialStatus(error.message, true);
    return;
  }
  busy = true;
  $('exportProject').disabled = true;
  $('cancel').hidden = false;
  $('run').disabled = true;
  $('results').hidden = true;
  logEl.textContent = '';
  wasRepack = false;
  baseName = srcFile.name.replace(/\.(obj|glb|fbx)$/i, '');
  const opts = currentOpts();

  if (worker) worker.terminate();
  canRepack = false;
  $('rerun').disabled = true;
  try {
    const mtlText = srcKind === 'obj' && mtlFile ? await mtlFile.text() : null;
    worker = new Worker('./worker.js', { type: 'module' });
    worker.onmessage = onWorkerMessage;
    worker.onerror = (e) => {
      $('stage').textContent = 'Worker error: ' + e.message;
      busy = false;
      $('cancel').hidden = true;
      $('run').disabled = false;
    };
    worker.postMessage({ cmd: 'run', kind: srcKind, file: srcFile, textureFiles, mtlText, opts, inBytes: srcFile.size });
  } catch (err) {
    $('stage').textContent = 'Error: ' + (err.message || String(err));
    log('Error: ' + (err.message || String(err)));
    busy = false;
    $('cancel').hidden = true;
    $('run').disabled = false;
  }
});

function currentOpts() {
  return {
    ratio: (+$('keep').value || 10) / 100,
    errorAbs: (+$('errmm').value || 1) / 1000,   // mm -> metres
    scale: +$('scale').value || 1,
    split: $('split').value,
    portable: $('format').value === 'portable',
    normalMode: $('normals').value,
    normalAngle: +$('normalAngle').value,
    lockEdges: $('edges').value === 'lock',
    materialLibrary: structuredClone(palette),
  };
}

async function onWorkerMessage(e) {
  const m = e.data;
  if (m.type === 'progress') {
    $('stage').textContent = m.stage;
    if (m.frac != null) $('fill').style.width = (m.frac * 100).toFixed(1) + '%';
  } else if (m.type === 'log') log(m.text);
  else if (m.type === 'error') {
    busy = false;
    $('cancel').hidden = true;
    $('stage').textContent = 'Error: ' + m.message;
    $('fill').style.width = '0%';
    $('run').disabled = false;
    $('rerun').disabled = !canRepack;
  } else if (m.type === 'done') {
    $('cancel').hidden = true;
    lastBin = m.piecesBin;
    resultKind = srcKind;
    activeBindings = resultKind === 'fbx' ? libraryBindings(palette) : {};
    try {
      lastGlb = lastBin ? m.glb : paletteGlb(m.glb, palette, activeBindings, resultKind === 'fbx');
    } catch (error) {
      $('stage').textContent = 'Material assignment failed: ' + error.message;
      materialStatus(error.message, true);
      busy = false;
      $('run').disabled = false;
      return;
    }
    canRepack = !!m.canRepack;
    const s = m.stats;
    $('fill').style.width = '100%';
    $('stage').textContent = 'Done.';
    $('sIn').textContent = (s.inBytes / 1e6).toFixed(1) + ' MB';
    $('sOut').textContent = (lastGlb.byteLength / 1e6).toFixed(2) + ' MB';
    $('vIn').textContent = fmtM(s.inVerts); $('vOut').textContent = fmtM(s.outVerts);
    $('tIn').textContent = fmtM(s.inTris); $('tOut').textContent = fmtM(s.outTris);
    $('pieces').textContent = s.pieces != null ? s.pieces.toLocaleString() : '— (GLB repack)';
    $('dlBin').style.display = lastBin ? '' : 'none';
    renderDetail(m.info);
    $('results').hidden = false;
    try {
      const embedded = readGlbViews(lastGlb);
      if (embedded && loadedModelName !== embedded.models[0].name) {
        animation.setViews({ version: 1, models: [
          ...animation.viewDocument.models.filter((model) => model.name.toLowerCase() !== embedded.models[0].name.toLowerCase()),
          ...embedded.models,
        ] });
      }
      await showGlb(lastGlb, embedded?.models[0].name || srcFile.name);
    }
    catch (error) {
      $('stage').textContent = 'Preview failed: ' + error.message;
      log($('stage').textContent); $('exportProject').disabled = true;
    } finally {
      busy = false; $('run').disabled = false; $('rerun').disabled = !canRepack;
    }
    wasRepack = false;
  }
}

// re-pack the cached decimated geometry with the current Normals / Output settings (fast lookdev)
$('rerun').addEventListener('click', () => {
  if (!worker || !canRepack) return;
  $('rerun').disabled = true;
  $('run').disabled = true;
  busy = true;
  $('exportProject').disabled = true;
  $('cancel').hidden = false;
  wasRepack = true;
  worker.postMessage({ cmd: 'repack', opts: currentOpts() });
});

$('cancel').addEventListener('click', () => {
  if (!busy || !worker) return;
  worker.terminate();
  worker = null;
  busy = false;
  canRepack = false;
  wasRepack = false;
  $('cancel').hidden = true;
  $('run').disabled = false;
  $('rerun').disabled = true;
  $('stage').textContent = 'Cancelled.';
  $('fill').style.width = '0%';
  log('Operation cancelled.');
});

// report: material + animation names from the run
function renderDetail(info) {
  const el = $('detail');
  const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  let html = '';
  const mats = (info && info.materials) || [];
  html += `<h2>Materials (${mats.length})</h2>`;
  html += mats.length ? `<ul>${mats.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>` : '<div class="hint">none</div>';
  const anims = (info && info.animations) || [];
  html += `<h2>Animations (${anims.length})</h2>`;
  html += anims.length
    ? `<ul>${anims.map((a) => `<li>${esc(a.name)} · ${a.duration.toFixed(2)}s</li>`).join('')}</ul>`
    : '<div class="hint">none</div>';
  el.innerHTML = html;
}

function configurePaletteMaterial(material, entry) {
  roughnessBreakup.enable(material, entry.useGlobalRoughness !== false);
  const transparent = entry.opacity < 1;
  const transmissionChanged = (material.transmission > 0) !== (entry.transmission > 0);
  const clearcoatChanged = (material.clearcoat > 0) !== (entry.clearcoat > 0);
  if (material.transparent !== transparent || transmissionChanged || clearcoatChanged) material.needsUpdate = true;
  material.color.set(entry.color);
  material.roughness = entry.roughness;
  material.metalness = entry.metalness;
  material.opacity = entry.opacity;
  material.transparent = transparent;
  material.depthWrite = !transparent;
  material.transmission = entry.transmission;
  material.clearcoat = entry.clearcoat;
}

function updatePaletteMaterial(entry) {
  root.traverse((object) => {
    if (!object.isMesh) return;
    for (const material of (Array.isArray(object.material) ? object.material : [object.material])) {
      if (material.userData.paletteGroup !== entry.name) continue;
      configurePaletteMaterial(material, entry);
    }
  });
  previewLight.syncCasters();
}

function materialStatus(text, error = false) {
  $('materialStatus').textContent = text;
  $('materialStatus').classList.toggle('error', error);
  if (error) log('Materials: ' + text);
}

function refreshRoughnessBreakup() {
  $('roughnessBreakupEnabled').checked = roughnessBreakupSettings.enabled;
  $('roughnessBreakupBlend').value = roughnessBreakupSettings.blend;
  $('roughnessBreakupBlendVal').textContent = roughnessBreakupSettings.blend.toFixed(2);
  if (document.activeElement !== $('roughnessBreakupScale')) $('roughnessBreakupScale').value = roughnessBreakupSettings.scale;
  roughnessBreakup.update(roughnessBreakupSettings);
}
for (const [id, key] of [['roughnessBreakupEnabled', 'enabled'], ['roughnessBreakupBlend', 'blend'], ['roughnessBreakupScale', 'scale']]) {
  $(id).addEventListener('input', () => {
    if (!$(id).checkValidity()) { materialStatus('Texture scale must be between 0.05 and 50.', true); return; }
    roughnessBreakupSettings[key] = key === 'enabled' ? $(id).checked : Number($(id).value);
    refreshRoughnessBreakup();
    materialStatus('Unsaved global roughness breakup. Save all materials to keep it.');
  });
}
refreshRoughnessBreakup();
$('updateMaterialBreakup').addEventListener('click', () => $('reloadBreakup').click());

function applyLibraryToPreview() {
  const materials = new Map();
  const libraryNames = new Set(palette.map((entry) => entry.name));
  root.traverse((object) => {
    if (object.isMesh) for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (material.userData.paletteGroup) materials.set(material.userData.paletteGroup, material);
    }
  });
  for (const entry of palette) {
    if (!materials.has(entry.name)) {
      const material = new THREE.MeshPhysicalMaterial();
      material.name = entry.name;
      material.userData.paletteGroup = entry.name;
      enableHdrRotation(material);
      materials.set(entry.name, material);
    }
    configurePaletteMaterial(materials.get(entry.name), entry);
    updatePaletteMaterial(entry);
  }
  root.traverse((object) => {
    if (!object.isMesh) return;
    const group = object.userData.materialGroup;
    const name = Object.hasOwn(activeBindings, group) ? activeBindings[group] : resultKind === 'fbx' ? 'Default' : null;
    if (name !== null) {
      object.material = Array.isArray(object.material) ? object.material.map(() => materials.get(name)) : materials.get(name);
    } else {
      const fallback = (material) => material.userData.paletteGroup && !libraryNames.has(material.userData.paletteGroup)
        ? materials.get('Default') : material;
      object.material = Array.isArray(object.material) ? object.material.map(fallback) : fallback(object.material);
    }
  });
  setWireframe($('wire').checked);
  previewLight.syncCasters();
}

function applyLibraryChanges() {
  if (!lastGlb) return;
  if (lastBin) throw new Error('Material assignment requires Standard GLB output, not Website viewer output.');
  lastGlb = paletteGlb(lastGlb, palette, activeBindings, resultKind === 'fbx');
  applyLibraryToPreview();
  $('sOut').textContent = (lastGlb.byteLength / 1e6).toFixed(2) + ' MB';
}

function buildPalette() {
  const container = $('palette');
  container.replaceChildren();
  for (const entry of palette) {
    const group = document.createElement('details');
    group.className = 'group';
    const title = document.createElement('summary');
    const swatch = document.createElement('span');
    swatch.className = 'material-swatch';
    swatch.style.backgroundColor = entry.color;
    title.append(swatch, document.createTextNode(entry.name));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'material-delete';
    remove.textContent = '🗑';
    remove.setAttribute('aria-label', `Delete ${entry.name}`);
    remove.disabled = entry.name === 'Default';
    remove.title = remove.disabled ? 'Default is the fallback material and cannot be deleted.' : 'Delete material';
    remove.addEventListener('click', (event) => {
      event.preventDefault(); event.stopPropagation();
      if (lastBin) { materialStatus('Switch to Standard GLB before changing material assignments.', true); return; }
      const previous = palette, bindings = activeBindings;
      palette = palette.filter((material) => material !== entry);
      activeBindings = Object.fromEntries(Object.entries(activeBindings).map(([group, name]) =>
        [group, name === entry.name ? 'Default' : name]));
      try {
        applyLibraryChanges();
        buildPalette();
        materialStatus(`Deleted ${entry.name}; assigned meshes now use Default. Save all to keep this change.`);
      } catch (error) {
        palette = previous; activeBindings = bindings;
        materialStatus(error.message, true);
      }
    });
    title.append(remove);
    group.append(title);
    for (const [key, label] of [['color', 'Color'], ['roughness', 'Roughness'], ['metalness', 'Metalness'],
      ['opacity', 'Opacity'], ['transmission', 'Transmission'], ['clearcoat', 'Clearcoat']]) {
      const row = document.createElement('label');
      row.className = 'row';
      const text = document.createElement('span');
      text.textContent = label;
      const value = document.createElement('span');
      value.className = 'val';
      const input = document.createElement('input');
      input.type = key === 'color' ? 'color' : 'range';
      input.setAttribute('aria-label', `${entry.name} ${label}`);
      if (key !== 'color') {
        input.min = '0'; input.max = '1'; input.step = '0.01';
        value.textContent = entry[key].toFixed(2);
      }
      input.value = entry[key];
      input.addEventListener('input', () => {
        entry[key] = key === 'color' ? input.value : Number(input.value);
        if (key === 'color') swatch.style.backgroundColor = entry.color;
        if (key !== 'color') value.textContent = entry[key].toFixed(2);
        updatePaletteMaterial(entry);
        materialStatus('Unsaved material changes.');
      });
      row.append(text, value, input);
      group.append(row);
    }
    const participation = document.createElement('label');
    participation.className = 'row';
    const useGlobalRoughness = document.createElement('input');
    useGlobalRoughness.type = 'checkbox';
    useGlobalRoughness.checked = entry.useGlobalRoughness !== false;
    useGlobalRoughness.setAttribute('aria-label', `${entry.name} Use global roughness`);
    useGlobalRoughness.addEventListener('change', () => {
      entry.useGlobalRoughness = useGlobalRoughness.checked;
      updatePaletteMaterial(entry);
      materialStatus('Unsaved material changes. Save all materials to keep the roughness choice.');
    });
    participation.append(document.createTextNode('Use global roughness'), useGlobalRoughness);
    group.append(participation);
    const assignment = document.createElement('label');
    assignment.className = 'row';
    assignment.append(document.createTextNode('Apply to Group name'));
    const input = document.createElement('input');
    input.type = 'text'; input.maxLength = 80; input.value = entry.groupName;
    input.setAttribute('aria-label', `${entry.name} Group name`);
    input.addEventListener('input', () => {
      entry.groupName = input.value;
      materialStatus('Unsaved group rule. Click Apply to assign it to the current model.');
    });
    assignment.append(input);
    group.append(assignment);
    const apply = document.createElement('button');
    apply.type = 'button';
    apply.textContent = 'Apply material';
    apply.setAttribute('aria-label', `Apply ${entry.name}`);
    apply.addEventListener('click', () => {
      if (!entry.groupName.trim()) { materialStatus('Enter a Group name first.', true); return; }
      if (lastBin) { materialStatus('Switch to Standard GLB before applying materials.', true); return; }
      const name = materialGroupName(entry.groupName);
      const previous = structuredClone(palette), bindings = { ...activeBindings };
      for (const other of palette) if (other !== entry && other.groupName.trim()
        && materialGroupName(other.groupName) === name) other.groupName = '';
      activeBindings[name] = entry.name;
      try {
        applyLibraryChanges();
        buildPalette();
        let count = 0;
        root.traverse((object) => { if (object.isMesh && object.userData.materialGroup === name) count++; });
        materialStatus(lastGlb ? `Applied ${entry.name} to ${count} meshes in "${name}". Save all to keep the rule.`
          : `Rule ready: "${name}" uses ${entry.name} on import. Save all to keep it.`);
      } catch (error) {
        palette = previous; activeBindings = bindings; buildPalette();
        materialStatus(error.message, true);
      }
    });
    group.append(apply);
    container.append(group);
  }
}

$('addMaterial').addEventListener('click', () => {
  const name = $('newMaterialName').value.trim();
  if (!name || palette.some((entry) => entry.name.toLowerCase() === name.toLowerCase())) {
    materialStatus('Enter a unique material name.', true); return;
  }
  if (palette.length >= 128) { materialStatus('The library is limited to 128 materials.', true); return; }
  palette.push(newLibraryMaterial(name));
  $('newMaterialName').value = '';
  buildPalette();
  materialStatus(`Added ${name}. Save all to keep it.`);
});

$('saveMaterials').addEventListener('click', async () => {
  $('saveMaterials').disabled = true;
  try {
    if (!$('roughnessBreakupScale').reportValidity()) throw new Error('Texture scale must be between 0.05 and 50.');
    const library = validateMaterialLibrary({ version: 1, materials: palette, roughnessBreakup: roughnessBreakupSettings });
    await settingsRequest('materials', library);
    materialStatus('Saved all materials to materials.json. They will load next time the app starts.');
  } catch (error) { materialStatus('Save failed: ' + error.message, true); }
  finally { $('saveMaterials').disabled = false; }
});

buildPalette();
const libraryLoad = (async () => {
  try {
    const library = await settingsRequest('materials');
    if (library.materials !== null) {
      const validated = validateMaterialLibrary(library);
      palette = validated.materials;
      roughnessBreakupSettings = validated.roughnessBreakup;
    }
    refreshRoughnessBreakup();
    buildPalette();
    materialStatus(library.materials === null ? 'Built-in library loaded. Save all to create materials.json.' : 'Saved material library loaded.');
  } catch (error) {
    materialStatus(error.message + ' Built-in defaults are shown; the saved file has not been changed.', true);
  }
})();

function download(buffer, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([buffer], { type: 'application/octet-stream' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
async function exportGlb() {
  const status = $('stage');
  status.classList.remove('error');
  try {
    if (busy) throw new Error('Wait until the current operation finishes.');
    if (!lastGlb || !animation.model.loaded) throw new Error('Load or optimize a model first.');
    await animation.waitForSave();
    const model = lastBin ? lastGlb : paletteGlb(lastGlb, palette, activeBindings, resultKind === 'fbx');
    const output = writeGlbViews(model, animation.views);
    $('sOut').textContent = (output.byteLength / 1e6).toFixed(2) + ' MB';
    download(output, baseName + (lastBin ? '-web.glb' : '-opt.glb'));
    status.textContent = `GLB downloaded with ${animation.views.models[0].views.length} saved animation views.`;
  } catch (error) {
    status.textContent = 'Export failed: ' + error.message; status.classList.add('error');
    log(status.textContent);
  }
}
$('dlGlb').addEventListener('click', exportGlb);
$('dlBin').addEventListener('click', () => lastBin && download(lastBin, baseName + '-web.pieces.bin'));

export const ready = Promise.all([environmentReady, lightingReady, libraryLoad, scenePreview.ready, animation.ready]);

async function loadExistingGlb(files, kind = 'model') {
  const status = $(kind === 'scene' ? 'loadSceneStatus' : 'loadStatus');
  if (busy) { status.textContent = 'Wait for the current operation to finish.'; return; }
  if (files.length !== 1 || !(kind === 'scene' ? /\.zip$/i : /\.(glb|zip)$/i).test(files[0].name)) {
    status.textContent = kind === 'scene' ? 'Choose exactly one scene/lighting .zip file.' : 'Choose exactly one model/animations .zip or .glb file.';
    status.classList.add('error'); return;
  }
  busy = true;
  status.classList.remove('error'); status.textContent = `Loading ${kind} bundle...`;
  $('pickGlb').disabled = $('pickScene').disabled = $('run').disabled = $('exportProject').disabled = $('exportScene').disabled = true;
  try {
    await ready;
    const file = files[0], bytes = await file.arrayBuffer();
    if (/\.zip$/i.test(file.name)) {
      await loadProjectArchive(new Uint8Array(bytes), kind);
      status.textContent = kind === 'scene'
        ? `${file.name} loaded: lighting, scene, assets and default camera updated. Model, materials and saved views unchanged.`
        : `${file.name} loaded with ${animation.views.models[0].views.length} saved views. Lighting, scene and default camera unchanged.`;
      return;
    }
    const embedded = readGlbViews(bytes);
    await showGlb(bytes, embedded?.models[0].name || file.name, (gltf) => {
      const entries = new Map(palette.map((entry) => [entry.name, { ...entry }]));
      gltf.scene.traverse((object) => {
        if (!object.isMesh) return;
        for (const mat of Array.isArray(object.material) ? object.material : [object.material]) {
          const name = mat.userData.paletteGroup;
          if (!name) continue;
          entries.set(name, { ...newLibraryMaterial(name), ...entries.get(name), color: '#' + mat.color.getHexString(),
            roughness: mat.roughness, metalness: mat.metalness, opacity: mat.opacity,
            transmission: mat.transmission || 0, clearcoat: mat.clearcoat || 0,
            useGlobalRoughness: mat.userData.useGlobalRoughness ?? entries.get(name)?.useGlobalRoughness ?? true });
        }
      });
      if (embedded) animation.setViews({ version: 1, models: [
        ...animation.viewDocument.models.filter((model) => model.name.toLowerCase() !== embedded.models[0].name.toLowerCase()),
        ...embedded.models,
      ] });
      palette = validateMaterialLibrary({ version: 1, materials: [...entries.values()], roughnessBreakup: roughnessBreakupSettings }).materials;
    });
    srcFile = file; srcKind = resultKind = 'glb'; baseName = file.name.replace(/\.glb$/i, '');
    mtlFile = null; textureFiles = [];
    $('format').value = 'portable';
    $('format').querySelector('[value="viewer"]').disabled = true;
    lastGlb = bytes; lastBin = null; activeBindings = {}; canRepack = false;
    if (worker) { worker.terminate(); worker = null; }
    $('results').hidden = true; $('rerun').disabled = true;
    $('drop').querySelector('strong').textContent = file.name;
    $('drop').querySelector('span').textContent = 'Loaded directly. Optimize only if you want to process it again.';
    status.textContent = `${file.name} loaded (${(bytes.byteLength / 1e6).toFixed(2)} MB). Geometry was not changed.`
      + (embedded ? ` Restored ${embedded.models[0].views.length} embedded animation views.` : '');
  } catch (error) {
    status.textContent = 'Load failed: ' + error.message;
    status.classList.add('error'); log(status.textContent);
  } finally {
    busy = false; $('pickGlb').disabled = $('pickScene').disabled = $('exportScene').disabled = false; $('run').disabled = !srcFile;
    $('exportProject').disabled = !animation.model.loaded;
  }
}
$('pickGlb').addEventListener('click', () => $('loadFile').click());
$('loadFile').addEventListener('change', (event) => {
  const files = Array.from(event.target.files); event.target.value = '';
  if (files.length) loadExistingGlb(files);
});
$('pickScene').addEventListener('click', () => $('loadSceneFile').click());
$('loadSceneFile').addEventListener('change', (event) => {
  const files = Array.from(event.target.files); event.target.value = '';
  if (files.length) loadExistingGlb(files, 'scene');
});

async function exportBundle(kind) {
  const status = $('exportStatus');
  $('exportProject').disabled = $('exportScene').disabled = true;
  status.classList.remove('error'); status.textContent = `Packaging ${kind} ZIP...`;
  try {
    if (busy) throw new Error('Wait until the current operation finishes.');
    if (kind === 'model' && (!lastGlb || !animation.model.loaded)) throw new Error('Load or optimize a model first.');
    if (kind === 'model' && !$('roughnessBreakupScale').reportValidity()) throw new Error('Texture scale must be between 0.05 and 50.');
    await ready;
    if (kind === 'model') await animation.waitForSave();
    const name = $(kind === 'scene' ? 'sceneBundleName' : 'projectName').value.trim();
    let zip;
    if (kind === 'model') {
      const model = writeGlbViews(lastBin ? lastGlb : paletteGlb(lastGlb, palette, activeBindings, resultKind === 'fbx'), animation.views);
      zip = buildModelZip({
        format: 'layerzero-model', version: 1, name,
        model: { name: loadedModelName, file: 'model.glb', pieces: lastBin ? 'model.pieces.bin' : null },
        materials: { version: 1, materials: structuredClone(palette), roughnessBreakup: { ...roughnessBreakupSettings } },
        animation: { current: { pose: animation.model.pose, hidden: animation.model.hidden() }, views: animation.views },
        preview: { wireframe: $('wire').checked },
      }, new Uint8Array(model), lastBin ? new Uint8Array(lastBin) : null);
    } else {
      const assets = Object.fromEntries(Object.entries(projectAssets).map(([key, path]) => [key, getPreviewAssetBytes(path.split('/').pop())]));
      zip = buildSceneZip({ format: 'layerzero-scene', version: 1, name, assets: projectAssets,
        lighting: readLighting(), scene: { current: scenePreview.settings, looks: scenePreview.presets } }, assets);
    }
    download(zip, (name.replace(/[^a-zA-Z0-9_-]+/g, '-') || 'viewer') + '-' + kind + '.zip');
    status.textContent = `${kind === 'model' ? 'Model/animations' : 'Scene/lighting'} ZIP downloaded (${(zip.byteLength / 1e6).toFixed(1)} MB). Load it independently in Mesh Optimizer or the Home Page 3D ZIP loader.`;
  } catch (error) {
    status.textContent = 'Export failed: ' + error.message; status.classList.add('error'); log(status.textContent);
  } finally { $('exportProject').disabled = !animation.model.loaded; $('exportScene').disabled = false; }
}
$('exportProject').addEventListener('click', () => exportBundle('model'));
$('exportScene').addEventListener('click', () => exportBundle('scene'));

function captureEditorLook() {
  return {
    lighting: readLighting(),
    materials: { version: 1, materials: structuredClone(palette), roughnessBreakup: { ...roughnessBreakupSettings } },
    scene: { current: scenePreview.settings, looks: scenePreview.presets },
    views: animation.viewDocument,
    current: animation.model.loaded ? { pose: animation.model.pose, hidden: animation.model.hidden() } : null,
    wireframe: $('wire').checked, name: $('projectName').value,
  };
}
function applyEditorLook(look) {
  const library = validateMaterialLibrary(look.materials);
  palette = library.materials; roughnessBreakupSettings = library.roughnessBreakup;
  refreshRoughnessBreakup(); buildPalette();
  applyLighting(look.lighting);
  scenePreview.setPresets(look.scene.looks);
  scenePreview.applySettings(look.scene.current);
  animation.setViews(look.views);
  $('wire').checked = look.wireframe; setWireframe(look.wireframe);
  $('projectName').value = look.name;
}
async function reloadProjectAssets(sources) {
  const previous = getPreviewAssetSources();
  setPreviewAssetSources(sources);
  try { await loadEnvironment(true); await scenePreview.reloadAssets(); }
  finally { setPreviewAssetSources(previous); }
}
async function loadProjectArchive(bytes, kind) {
  const archive = readBundleZip(bytes, kind);
  animation.cancel();
  const previous = {
    look: captureEditorLook(), assets: snapshotPreviewAssets(), name: loadedModelName,
    renderedModel: lastGlb && animation.model.loaded
      ? lastBin ? lastGlb : paletteGlb(lastGlb, palette, activeBindings, resultKind === 'fbx') : null,
    metadata: { srcFile, srcKind, resultKind, baseName, lastGlb, lastBin, activeBindings, canRepack },
  };
  try {
    if (kind === 'scene') {
      const sources = Object.fromEntries(Object.entries(projectAssets).map(([key, path]) => [path.split('/').pop(), archive.assets[key]]));
      await reloadProjectAssets(sources);
      applyLighting(archive.project.lighting);
      scenePreview.setPresets(archive.project.scene.looks);
      scenePreview.applySettings(archive.project.scene.current);
      $('sceneBundleName').value = archive.project.name;
    } else {
      await openProject({ ...archive.project, lighting: previous.look.lighting, scene: previous.look.scene }, archive.model, archive.pieces);
    }
  } catch (error) {
    try {
      if (kind === 'scene') await reloadProjectAssets(previous.assets);
      applyEditorLook(previous.look);
      if (kind === 'model' && previous.renderedModel) {
        await showGlb(previous.renderedModel, previous.name);
        animation.applyState(previous.look.current);
      } else if (kind === 'model') {
        previewLight.clearModel(); root.clear(); mixer = null;
        animation.setModel(new THREE.Group(), '');
        outlinerRows.clear(); $('tree').replaceChildren(); $('outliner').hidden = true;
      }
      scenePreview.applySettings(previous.look.scene.current);
      $('projectName').value = previous.look.name;
      loadedModelName = previous.name;
      ({ srcFile, srcKind, resultKind, baseName, lastGlb, lastBin, activeBindings, canRepack } = previous.metadata);
    } catch (restoreError) {
      previewLight.clearModel(); root.clear(); mixer = null;
      animation.setModel(new THREE.Group(), '');
      lastGlb = lastBin = null; $('outliner').hidden = true;
      $('exportProject').disabled = true;
      throw new Error(`${error.message} Previous project could not be fully restored: ${restoreError.message}`);
    }
    throw error;
  }
  if (kind === 'scene') return;
  if (worker) { worker.terminate(); worker = null; }
  canRepack = false; mtlFile = null; textureFiles = [];
  $('format').value = 'portable'; $('format').querySelector('[value="viewer"]').disabled = true;
  $('results').hidden = true; $('rerun').disabled = true;
  $('drop').querySelector('strong').textContent = archive.project.name;
  $('drop').querySelector('span').textContent = 'Loaded model/animations. Lighting and scene kept separately.';
}
export async function openProject(project, bytes, pieces = null) {
  await ready;
  const views = validateAnimationViews({ version: 1, models: [
    ...animation.viewDocument.models.filter((model) => model.name.toLowerCase() !== project.model.name.toLowerCase()),
    ...project.animation.views.models,
  ] });
  applyEditorLook({ lighting: project.lighting, materials: project.materials, scene: project.scene,
    views, wireframe: project.preview.wireframe, name: project.name });
  srcFile = new File([bytes], project.model.name.replace(/\.(fbx|obj)$/i, '.glb')); srcKind = resultKind = 'glb';
  lastGlb = bytes; lastBin = pieces; activeBindings = {}; baseName = project.name;
  await showGlb(bytes, project.model.name);
  applyLibraryToPreview();
  scenePreview.applySettings(project.scene.current);
  animation.applyState(project.animation.current);
  $('wire').checked = project.preview.wireframe; setWireframe(project.preview.wireframe);
  $('projectName').value = project.name;
}
export function loadProjectView(index) { animation.loadView(index); invalidatePreview(); }
export function onProjectView(callback) { animation.onViewLoaded(callback); }
function captureViewerState() {
  return { pose: animation.model.pose, hidden: animation.model.hidden(), camera: scenePreview.captureCamera() };
}
export function restoreViewerState() {
  const state = viewerActivity.resumeState;
  if (!state) return false;
  animation.applyState(state);
  scenePreview.setCamera(state.camera);
  invalidatePreview();
  return true;
}
