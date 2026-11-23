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
import { getMaterialFinish } from './pipeline.js';
import { createDefaultLibrary, newLibraryMaterial, validateMaterialLibrary, libraryBindings, materialGroupName, roughnessBreakupDefaults } from './material-library.js';
import { lightingDefaults, shadowDefaults, validateLighting, settingsRequest } from './look-settings.js';
import { createScenePreview } from './scene-preview.js';
import { createPreviewLight } from './soft-shadows.js';
import { loadPreviewTexture } from './preview-assets.js';
import { createRoughnessBreakup } from './roughness-breakup.js';

const $ = (id) => document.getElementById(id);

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
async function loadEnvironment() {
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
    previous?.dispose();
    $('lightingStatus').textContent = 'light.hdr lighting from ' + asset.source + ' · ACES tone mapping';
  } catch (error) {
    $('lightingStatus').textContent = 'HDR lighting failed: ' + error.message
      + (environmentTarget ? ' Keeping the previous lighting.' : '');
    log('HDR lighting failed: ' + error.message);
  } finally {
    if (hdr) hdr.dispose();
    pmrem.dispose();
    $('reloadEnvironment').disabled = false;
  }
}
$('reloadEnvironment').addEventListener('click', () => loadEnvironment());
loadEnvironment();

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

let composer = null, ssao = null, fxaa = null, modelRadius = 1;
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
  composer.addPass(ssao);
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
}

function selectTab(tab) {
  for (const name of ['optimize', 'lighting', 'materials', 'scene']) {
    const selected = name === tab;
    $(name + 'Tab').setAttribute('aria-selected', String(selected));
    $(name + 'Tab').tabIndex = selected ? 0 : -1;
    $(name + 'Panel').hidden = !selected;
  }
}
const tabs = ['optimize', 'lighting', 'materials', 'scene'];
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
}
for (const id of ['hdrRotation', 'exposure', 'aoStrength', 'aoRadius', 'aoBias', 'aoDistance']) {
  $(id).addEventListener('input', updateLighting);
}
$('aoQuality').addEventListener('change', resizePostprocessing);
$('aaMode').addEventListener('change', updateAntiAliasing);
for (const [id, value] of Object.entries(shadowDefaults)) {
  $(id).addEventListener(typeof value === 'boolean' || id === 'shadowMapSize' ? 'change' : 'input', updateLighting);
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
async function loadLighting() {
  try {
    const saved = await settingsRequest('lighting');
    if (saved.lighting !== null) {
      const { lighting } = validateLighting(saved);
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

const uniforms = { uExplode: { value: 0 } };
const material = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, metalness: 0, roughness: 0.5 });
material.onBeforeCompile = (sh) => {
  Object.assign(sh.uniforms, uniforms);
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', `#include <common>
attribute vec4 _basecolor; attribute vec4 _pbr; attribute vec3 _explode;
uniform float uExplode; varying vec3 vBase; varying vec3 vPbr;`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>
vBase = pow(_basecolor.rgb, vec3(2.2)); vPbr = _pbr.xyz;
transformed += _explode * uExplode;`);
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
    .replace('#include <common>', '#include <common>\nattribute vec3 _explode; uniform float uExplode;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed += _explode * uExplode;');
};
enableHdrRotation(material);
enableHdrRotation(glassMaterial);

const root = new THREE.Group();
scene.add(root);
const modelBox = new THREE.Box3();
const previewLight = createPreviewLight(renderer, scene, root);
const scenePreview = createScenePreview(scene, enableHdrRotation, log, previewLight.invalidate,
  { camera, controls, getModelBounds: (refresh = false) => {
    if (refresh) modelBox.setFromObject(root);
    return modelBox;
  } });
scenePreview.ready.then(() => previewLight.bindBackdrop(scenePreview.backdrop));
const roughnessBreakup = createRoughnessBreakup(scenePreview.uniforms.uBreakupMap, scenePreview.uniforms.uBreakupReady);
let roughnessBreakupSettings = { ...roughnessBreakupDefaults };
let mixer = null;
let palette = createDefaultLibrary(getMaterialFinish);
let activeBindings = {};
const clock = new THREE.Clock();
// debug handle for the console
window.__preview = { scene, root, camera, renderer, uniforms, controls, backdrop: scenePreview,
  roughnessBreakup,
  lighting: { hdrRotation, key: previewLight, get ssao() { return ssao; }, get composer() { return composer; }, get fxaa() { return fxaa; } } };

(function loop() {
  requestAnimationFrame(loop);
  controls.update();
  if (mixer) mixer.update(clock.getDelta()); else clock.getDelta();
  if (!composer) createPostprocessing();
  scenePreview.updateClipping(camera, modelRadius);
  previewLight.frame(!!mixer, $('wire').checked || uniforms.uExplode.value !== 0);
  ssao.enabled = $('ssaoEnabled').checked && !$('wire').checked && uniforms.uExplode.value === 0 && Number($('aoStrength').value) > 0;
  if (ssao.enabled) updateSsao();
  composer.render();
})();
addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  resizePostprocessing();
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

function showGlb(buffer) {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  loader.parse(buffer.slice(0), '', (gltf) => {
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
        if (mat.userData.paletteGroup) roughnessBreakup.enable(mat);
      }
      o.frustumCulled = false;
    });
    root.add(gltf.scene);
    buildPalette();
    setWireframe($('wire').checked);
    buildOutliner(gltf.scene);
    // explode preview only applies to viewer-format files that carry _EXPLODE
    let hasExplode = false;
    gltf.scene.traverse((o) => { if (o.isMesh && o.geometry.attributes._explode) hasExplode = true; });
    $('explode').closest('.row').style.display = hasExplode ? '' : 'none';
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
    scenePreview.updateClipping(camera, modelRadius);
  }, (err) => log('Preview failed: ' + err.message));
}

// ---------- outliner: collapsible scene hierarchy, click a name to hide/show ----------
function buildOutliner(sceneRoot) {
  const tree = $('tree');
  tree.innerHTML = '';
  let rows = 0;
  const build = (obj, parentEl, depth) => {
    if (rows++ > 2000) return;
    const kids = obj.children.filter((c) => c.isMesh || c.isGroup || c.isObject3D);
    const row = document.createElement('div');
    row.className = 'orow';
    row.style.paddingLeft = depth * 14 + 'px';
    const caret = document.createElement('button');
    caret.type = 'button';
    caret.className = 'caret' + (kids.length ? '' : ' empty');
    caret.textContent = kids.length ? '▾' : '·';
    caret.disabled = !kids.length;
    if (kids.length) {
      caret.setAttribute('aria-label', 'Collapse ' + (obj.name || 'group'));
      caret.setAttribute('aria-expanded', 'true');
    }
    const name = document.createElement('span');
    name.className = 'oname' + (obj.isMesh ? ' mesh' : '');
    const tris = obj.isMesh && obj.geometry.index ? ` · ${(obj.geometry.index.count / 3).toLocaleString()}▲` : '';
    name.textContent = (obj.isMesh ? '◆ ' : '▢ ') + (obj.name || (obj.isMesh ? 'mesh' : 'group')) + tris;
    row.append(caret, name);
    parentEl.appendChild(row);
    const kidBox = document.createElement('div');
    parentEl.appendChild(kidBox);
    caret.addEventListener('click', () => {
      if (!kids.length) return;
      const open = kidBox.style.display !== 'none';
      kidBox.style.display = open ? 'none' : '';
      caret.textContent = open ? '▸' : '▾';
      caret.setAttribute('aria-expanded', String(!open));
      caret.setAttribute('aria-label', (open ? 'Expand ' : 'Collapse ') + (obj.name || 'group'));
    });
    name.addEventListener('click', () => {
      obj.visible = !obj.visible;
      row.classList.toggle('off', !obj.visible);
      previewLight.invalidate();
    });
    for (const k of kids) build(k, kidBox, depth + 1);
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
  takeFiles(e.dataTransfer.files);
});

// ---------- options ----------
$('keep').addEventListener('input', () => ($('keepVal').textContent = $('keep').value + '%'));
$('errmm').addEventListener('input', () => ($('errmmVal').textContent = (+$('errmm').value).toFixed(1) + ' mm'));
$('normalAngle').addEventListener('input', () => ($('normalAngleVal').textContent = $('normalAngle').value + '°'));
$('normals').addEventListener('change', () => ($('normalAngleRow').style.display = $('normals').value === 'keep' ? 'none' : ''));
$('wire').addEventListener('change', () => setWireframe($('wire').checked));
$('explode').addEventListener('input', () => {
  uniforms.uExplode.value = +$('explode').value;
  $('explodeVal').textContent = (+$('explode').value).toFixed(2);
});

// ---------- run ----------
const logEl = $('log');
function log(text) { logEl.textContent += text + '\n'; logEl.scrollTop = logEl.scrollHeight; }
updateLighting();
loadLighting();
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

function onWorkerMessage(e) {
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
    busy = false;
    $('cancel').hidden = true;
    lastBin = m.piecesBin;
    resultKind = srcKind;
    activeBindings = resultKind === 'fbx' ? libraryBindings(palette) : {};
    try {
      lastGlb = lastBin ? m.glb : paletteGlb(m.glb, palette, activeBindings, resultKind === 'fbx');
    } catch (error) {
      $('stage').textContent = 'Material assignment failed: ' + error.message;
      materialStatus(error.message, true);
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
    $('run').disabled = false;
    $('rerun').disabled = !canRepack;
    showGlb(lastGlb);
    wasRepack = false;
  }
}

// re-pack the cached decimated geometry with the current Normals / Output settings (fast lookdev)
$('rerun').addEventListener('click', () => {
  if (!worker || !canRepack) return;
  $('rerun').disabled = true;
  $('run').disabled = true;
  busy = true;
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
  roughnessBreakup.enable(material);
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
    const response = await fetch('./api/materials', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(library),
    });
    if (!response.ok) throw new Error((await response.json()).error || `Save failed (${response.status}).`);
    materialStatus('Saved all materials to materials.json. They will load next time the app starts.');
  } catch (error) { materialStatus('Save failed: ' + error.message, true); }
  finally { $('saveMaterials').disabled = false; }
});

buildPalette();
const libraryLoad = (async () => {
  try {
    const response = await fetch('./api/materials');
    if (!response.ok) throw new Error(`Load failed (${response.status}). Run the standalone app to save and load materials.`);
    const library = await response.json();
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
$('dlGlb').addEventListener('click', () => {
  if (!lastGlb) return;
  try {
    const output = lastBin ? lastGlb : paletteGlb(lastGlb, palette, activeBindings, resultKind === 'fbx');
    $('sOut').textContent = (output.byteLength / 1e6).toFixed(2) + ' MB';
    download(output, baseName + (lastBin ? '-web.glb' : '-opt.glb'));
  } catch (error) {
    $('stage').textContent = 'Export failed: ' + error.message;
    log('Export failed: ' + error.message);
  }
});
$('dlBin').addEventListener('click', () => lastBin && download(lastBin, baseName + '-web.pieces.bin'));
