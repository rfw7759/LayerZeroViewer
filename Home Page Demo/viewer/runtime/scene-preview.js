import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { sceneDefaults, sceneRanges, validateSceneSettings, validateScenePresets, validateCameraSettings, settingsRequest } from './look-settings.js';
import { loadPreviewTexture, loadPreviewFbx, rememberPreviewAsset } from './preview-assets.js';

const $ = (id) => document.getElementById(id);

export function createScenePreview(scene, enableHdrRotation, log, onChange, cameraTools) {
  const { camera, controls, getModelBounds, bindBackdrop } = cameraTools;
  const backdrop = new THREE.Group();
  backdrop.name = 'Preview backdrop (not exported)';
  scene.add(backdrop);
  let settings = { ...sceneDefaults }, presetDocument = { version: 1, selected: null, presets: [] };
  let loaded = false, persistenceReady = false, saving = false;
  let breakupReady = false;
  let applyingCamera = false;
  const placeholder = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
  placeholder.needsUpdate = true;
  const bounds = new THREE.Box3();
  const worldBounds = new THREE.Box3(), sphere = new THREE.Sphere();
  const modelCenter = new THREE.Vector3();
  const uniforms = {
    uBackdropInverse: { value: new THREE.Matrix4() },
    uBackdropMin: { value: new THREE.Vector3() }, uBackdropSize: { value: new THREE.Vector3(1, 1, 1) },
    uColorA: { value: new THREE.Color() }, uColorB: { value: new THREE.Color() }, uColorC: { value: new THREE.Color() },
    uGradientType: { value: 0 }, uMapping: { value: 0 }, uRepeat: { value: 0 },
    uCenter: { value: new THREE.Vector2() }, uAngle: { value: 0 }, uSize: { value: 1 }, uAspect: { value: 1 },
    uOffset: { value: 0 }, uFalloff: { value: 1 }, uSmoothness: { value: 1 }, uMiddle: { value: 0.5 },
    uReverse: { value: 0 }, uStrength: { value: 1 }, uGlow: { value: 0 },
    uBreakupMap: { value: placeholder }, uBreakupReady: { value: 0 },
    uBreakupEnabled: { value: 0 }, uBreakupCoordinates: { value: 0 },
    uBreakupScale: { value: new THREE.Vector2(1, 1) }, uBreakupOffset: { value: new THREE.Vector2() },
    uBreakupRotation: { value: 0 }, uBreakupDistance: { value: 0 }, uBreakupContrast: { value: 1 },
    uBreakupSteps: { value: 8 }, uBreakupStepBlend: { value: 0 }, uBreakupStepSoftness: { value: 0 },
  };
  const material = new THREE.MeshPhysicalMaterial({ side: THREE.DoubleSide });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
uniform mat4 uBackdropInverse;
varying vec3 vBackdropPosition;
varying vec2 vBackdropUv;`)
      .replace('#include <project_vertex>', `#include <project_vertex>
vBackdropPosition = (uBackdropInverse * modelMatrix * vec4(transformed, 1.0)).xyz;
vBackdropUv = uv;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vBackdropPosition;
varying vec2 vBackdropUv;
uniform vec3 uBackdropMin, uBackdropSize, uColorA, uColorB, uColorC;
uniform vec2 uCenter;
uniform float uGradientType, uMapping, uRepeat, uAngle, uSize, uAspect, uOffset;
uniform float uFalloff, uSmoothness, uMiddle, uReverse, uStrength, uGlow;
uniform sampler2D uBreakupMap;
uniform vec2 uBreakupScale, uBreakupOffset;
uniform float uBreakupEnabled, uBreakupCoordinates, uBreakupRotation, uBreakupDistance, uBreakupContrast;
uniform float uBreakupSteps, uBreakupStepBlend, uBreakupStepSoftness;
vec3 backdropGradient() {
  vec3 position = (vBackdropPosition - uBackdropMin) / max(uBackdropSize, vec3(0.00001));
  vec2 mapped = position.xy;
  if (uMapping > 2.5) mapped = vBackdropUv;
  else if (uMapping > 1.5) mapped = position.yz;
  else if (uMapping > 0.5) mapped = position.xz;
  vec2 p = (mapped - uCenter) / uSize;
  p.x /= uAspect;
  float c = cos(uAngle), s = sin(uAngle);
  p = mat2(c, -s, s, c) * p;
  float t = p.x + 0.5;
  if (uGradientType > 1.5) t = atan(p.y, p.x) / 6.28318530718 + 0.5;
  else if (uGradientType > 0.5) t = length(p) * 2.0;
  t += uOffset;
  if (uBreakupEnabled > 0.5) {
    vec2 breakupUv = (uBreakupCoordinates > 0.5 ? mapped : vBackdropUv) - 0.5;
    float bc = cos(uBreakupRotation), bs = sin(uBreakupRotation);
    breakupUv = (mat2(bc, -bs, bs, bc) * breakupUv) * uBreakupScale + 0.5 + uBreakupOffset;
    float noise = texture2D(uBreakupMap, breakupUv).r;
    float displacement = clamp((noise - 0.5) * uBreakupContrast, -0.5, 0.5) * 2.0;
    t += displacement * uBreakupDistance;
  }
  if (uRepeat > 1.5) t = 1.0 - abs(mod(t, 2.0) - 1.0);
  else if (uRepeat > 0.5) t = fract(t);
  t = clamp(t, 0.0, 1.0);
  if (uReverse > 0.5) t = 1.0 - t;
  t = pow(t, uFalloff);
  if (uBreakupEnabled > 0.5) {
    float levels = uBreakupSteps - 1.0, band = t * levels;
    float edge = max(0.001, uBreakupStepSoftness * 0.5);
    float stepped = (floor(band) + smoothstep(0.5 - edge, 0.5 + edge, fract(band))) / levels;
    t = mix(t, stepped, uBreakupStepBlend);
  }
  float blend = t < uMiddle ? t / uMiddle : (t - uMiddle) / (1.0 - uMiddle);
  blend = mix(blend, smoothstep(0.0, 1.0, blend), uSmoothness);
  return t < uMiddle ? mix(uColorA, uColorB, blend) : mix(uColorB, uColorC, blend);
}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
vec3 backdropColor = mix(vec3(1.0), backdropGradient(), uStrength);
diffuseColor.rgb *= backdropColor;`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
totalEmissiveRadiance += backdropColor * diffuse * uGlow;`);
  };
  material.customProgramCacheKey = () => 'backdrop-gradient-breakup-v2';
  enableHdrRotation(material);

  function status(message, error = false) {
    $('sceneSaveStatus').textContent = message;
    $('sceneSaveStatus').classList.toggle('error', error);
    if (error) log(message);
  }
  function buttons() {
    for (const id of ['saveSceneAs', 'scenePreset', 'scenePresetName']) $(id).disabled = !persistenceReady || saving;
    for (const id of ['loadScenePreset', 'saveScenePreset']) {
      $(id).disabled = !persistenceReady || saving || !$('scenePreset').value;
    }
  }
  function cameraSettings() {
    return {
      cameraSaved: true, cameraFov: camera.fov,
      cameraX: camera.position.x, cameraY: camera.position.y, cameraZ: camera.position.z,
      targetX: controls.target.x, targetY: controls.target.y, targetZ: controls.target.z,
      cameraAutoClip: settings.cameraAutoClip, cameraNear: camera.near, cameraFar: camera.far,
    };
  }
  function applyCamera() {
    applyingCamera = true;
    const damping = controls.enableDamping;
    controls.enableDamping = false;
    controls.update();
    camera.fov = settings.cameraFov;
    camera.position.set(settings.cameraX, settings.cameraY, settings.cameraZ);
    camera.near = settings.cameraNear;
    camera.far = settings.cameraFar;
    controls.target.set(settings.targetX, settings.targetY, settings.targetZ);
    camera.updateProjectionMatrix();
    controls.update();
    controls.enableDamping = damping;
    applyingCamera = false;
    for (const input of $('sceneControls').querySelectorAll('input[id^="scene-camera"], input[id^="scene-target"]')) input.setCustomValidity('');
  }
  function apply() {
    backdrop.visible = settings.visible;
    backdrop.position.set(settings.positionX, settings.positionY, settings.positionZ);
    backdrop.rotation.set(...['rotationX', 'rotationY', 'rotationZ'].map((key) => THREE.MathUtils.degToRad(settings[key])));
    backdrop.scale.set(settings.scaleX, settings.scaleY, settings.scaleZ);
    backdrop.updateMatrixWorld(true);
    uniforms.uBackdropInverse.value.copy(backdrop.matrixWorld).invert();
    material.color.set(settings.tint);
    material.roughness = settings.roughness;
    material.metalness = settings.metalness;
    if ((material.clearcoat > 0) !== (settings.clearcoat > 0)) material.needsUpdate = true;
    material.clearcoat = settings.clearcoat;
    material.envMapIntensity = settings.envIntensity;
    for (const key of ['colorA', 'colorB', 'colorC']) uniforms['u' + key[0].toUpperCase() + key.slice(1)].value.set(settings[key]);
    uniforms.uGradientType.value = ['linear', 'radial', 'conic'].indexOf(settings.type);
    uniforms.uMapping.value = ['xy', 'xz', 'yz', 'uv'].indexOf(settings.mapping);
    uniforms.uRepeat.value = ['clamp', 'repeat', 'mirror'].indexOf(settings.repeat);
    uniforms.uCenter.value.set(settings.centerX, settings.centerY);
    uniforms.uAngle.value = THREE.MathUtils.degToRad(settings.angle);
    for (const key of ['size', 'aspect', 'offset', 'falloff', 'smoothness', 'middle', 'strength', 'glow']) {
      uniforms['u' + key[0].toUpperCase() + key.slice(1)].value = settings[key];
    }
    uniforms.uReverse.value = Number(settings.reverse);
    uniforms.uBreakupEnabled.value = Number(settings.breakupEnabled && breakupReady);
    uniforms.uBreakupCoordinates.value = Number(settings.breakupCoordinates === 'projection');
    uniforms.uBreakupScale.value.set(settings.breakupScaleU, settings.breakupScaleV);
    uniforms.uBreakupOffset.value.set(settings.breakupOffsetU, settings.breakupOffsetV);
    uniforms.uBreakupRotation.value = THREE.MathUtils.degToRad(settings.breakupRotation);
    for (const key of ['breakupDistance', 'breakupContrast', 'breakupSteps', 'breakupStepBlend', 'breakupStepSoftness']) {
      uniforms['u' + key[0].toUpperCase() + key.slice(1)].value = settings[key];
    }
    onChange();
  }

  const fields = [], cameraFields = [];
  function section(title, open = false) {
    const details = document.createElement('details');
    details.className = 'group';
    details.open = open;
    const summary = document.createElement('summary');
    summary.textContent = title;
    details.appendChild(summary);
    $('sceneControls').appendChild(details);
    return details;
  }
  function field(parent, key, title, type = 'range', options = null, step = 0.01) {
    const isCamera = key.startsWith('camera') || key.startsWith('target');
    const row = document.createElement('div'), label = document.createElement('label');
    row.className = 'row';
    label.htmlFor = 'scene-' + key;
    label.textContent = title + ' ';
    const input = document.createElement(options ? 'select' : 'input');
    input.id = label.htmlFor;
    let value;
    if (options) for (const [option, text] of options) input.add(new Option(text, option));
    else {
      input.type = type;
      if (sceneRanges[key]) {
        [input.min, input.max] = sceneRanges[key];
        input.step = step;
      }
      if (type === 'range') {
        value = document.createElement('span');
        value.className = 'val';
        label.appendChild(value);
      }
    }
    const refresh = () => {
      if (key === 'cameraNear' || key === 'cameraFar') input.disabled = settings.cameraAutoClip;
      if (!isCamera || document.activeElement !== input) {
        if (type === 'checkbox') input.checked = settings[key]; else input.value = settings[key];
      }
      if (value) value.textContent = String(Number(Number(settings[key]).toFixed(3)));
    };
    input.addEventListener(type === 'range' || type === 'color' ? 'input' : 'change', () => {
      const next = { ...settings, ...(key === 'cameraAutoClip' ? cameraSettings() : {}), [key]: type === 'checkbox' ? input.checked
        : sceneRanges[key] ? input.valueAsNumber : input.value };
      if (isCamera) next.cameraSaved = true;
      try {
        const validated = validateSceneSettings(next);
        input.setCustomValidity('');
        if (isCamera) cameraTools.onCameraEdit?.();
        settings = validated;
        if (isCamera) {
          applyCamera();
          for (const refresh of cameraFields) refresh();
        } else apply();
        refresh();
        status('Unsaved scene changes.');
      } catch (error) {
        input.setCustomValidity(error.message);
        input.reportValidity();
        status(error.message, true);
      }
    });
    row.append(label, input);
    parent.appendChild(row);
    fields.push(refresh);
    if (isCamera) cameraFields.push(refresh);
  }
  const cameraSection = section('Camera', true);
  field(cameraSection, 'cameraFov', 'Field of view (deg)', 'range', null, 1);
  field(cameraSection, 'cameraAutoClip', 'Auto clipping', 'checkbox');
  field(cameraSection, 'cameraNear', 'Near plane', 'number', null, 'any');
  field(cameraSection, 'cameraFar', 'Far plane', 'number', null, 'any');
  for (const [prefix, title] of [['camera', 'Position'], ['target', 'Orbit target']]) {
    for (const axis of ['X', 'Y', 'Z']) field(cameraSection, prefix + axis, title + ' ' + axis, 'number', null, 0.01);
  }
  const frameButton = document.createElement('button');
  frameButton.id = 'frameModel';
  frameButton.type = 'button';
  frameButton.textContent = 'Frame model';
  frameButton.disabled = true;
  frameButton.addEventListener('click', () => {
    const box = getModelBounds(true);
    if (box.isEmpty()) { status('Import a model before framing.', true); return; }
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const vertical = THREE.MathUtils.degToRad(camera.fov);
    const fov = Math.min(vertical, 2 * Math.atan(Math.tan(vertical / 2) * camera.aspect));
    const direction = camera.position.clone().sub(controls.target).normalize();
    const position = direction.multiplyScalar(Math.max(sphere.radius, 0.0001) * 1.05 / Math.sin(fov / 2)).add(sphere.center);
    Object.assign(settings, { cameraSaved: true, cameraX: position.x, cameraY: position.y, cameraZ: position.z,
      targetX: sphere.center.x, targetY: sphere.center.y, targetZ: sphere.center.z });
    applyCamera();
    for (const refresh of cameraFields) refresh();
    status('Model framed. Save the scene look to keep this shot.');
  });
  cameraSection.appendChild(frameButton);
  const cameraHint = document.createElement('div');
  cameraHint.className = 'hint';
  cameraHint.textContent = 'Orbit/zoom also updates these controls. Imports keep the current shot; Frame model fits the model when needed. Camera settings save with each scene look.';
  cameraSection.appendChild(cameraHint);
  field($('sceneControls'), 'visible', 'Show backdrop', 'checkbox');
  const rotation = section('Backdrop rotation', true);
  for (const axis of ['X', 'Y', 'Z']) field(rotation, 'rotation' + axis, 'Rotation ' + axis + ' (deg)', 'range', null, 1);
  const gradient = section('Gradient', true);
  field(gradient, 'type', 'Type', 'select', [['linear', 'Linear'], ['radial', 'Radial'], ['conic', 'Conic']]);
  field(gradient, 'mapping', 'Mapping', 'select', [['xy', 'XY (height)'], ['xz', 'XZ (floor)'], ['yz', 'YZ (side)'], ['uv', 'Original UVs']]);
  for (const [key, title] of [['colorA', 'Start color'], ['colorB', 'Middle color'], ['colorC', 'End color']]) field(gradient, key, title, 'color');
  field(gradient, 'middle', 'Middle stop');
  field(gradient, 'strength', 'Gradient strength');
  field(gradient, 'angle', 'Angle', 'range', null, 1);
  field(gradient, 'centerX', 'Center X');
  field(gradient, 'centerY', 'Center Y');
  field(gradient, 'size', 'Size');
  field(gradient, 'aspect', 'Aspect');
  field(gradient, 'offset', 'Offset');
  field(gradient, 'falloff', 'Falloff');
  field(gradient, 'smoothness', 'Smoothness');
  field(gradient, 'reverse', 'Reverse', 'checkbox');
  field(gradient, 'repeat', 'Outside range', 'select', [['clamp', 'Clamp'], ['repeat', 'Repeat'], ['mirror', 'Mirror']]);
  const breakup = section('Gradient breakup', true);
  const breakupStatus = document.createElement('div');
  breakupStatus.id = 'breakupStatus';
  breakupStatus.className = 'hint';
  breakupStatus.setAttribute('role', 'status');
  breakupStatus.textContent = 'Loading breakup.jpg...';
  breakup.appendChild(breakupStatus);
  const reloadBreakup = document.createElement('button');
  reloadBreakup.id = 'reloadBreakup';
  reloadBreakup.type = 'button';
  reloadBreakup.textContent = 'Update breakup texture';
  reloadBreakup.disabled = true;
  reloadBreakup.addEventListener('click', () => loadBreakup());
  breakup.appendChild(reloadBreakup);
  field(breakup, 'breakupEnabled', 'Enable breakup', 'checkbox');
  field(breakup, 'breakupCoordinates', 'Coordinates', 'select', [['uv', 'Original UVs'], ['projection', 'Gradient projection']]);
  field(breakup, 'breakupScaleU', 'UV scale U', 'number', null, 0.05);
  field(breakup, 'breakupScaleV', 'UV scale V', 'number', null, 0.05);
  field(breakup, 'breakupOffsetU', 'UV offset U');
  field(breakup, 'breakupOffsetV', 'UV offset V');
  field(breakup, 'breakupRotation', 'UV rotation (deg)', 'range', null, 1);
  field(breakup, 'breakupDistance', 'Breakup distance');
  field(breakup, 'breakupContrast', 'Texture contrast', 'range', null, 0.1);
  field(breakup, 'breakupSteps', 'Breakup steps', 'range', null, 1);
  field(breakup, 'breakupStepBlend', 'Stepped blend');
  field(breakup, 'breakupStepSoftness', 'Step edge softness');
  const breakupHint = document.createElement('div');
  breakupHint.className = 'hint';
  breakupHint.textContent = 'Higher UV scale repeats the texture more. Distance shifts transitions by up to that fraction of the gradient span (0.1 = 10%). Steps sets the number of tonal levels; blend 0 is smooth distortion, 1 is stepped. Distance 0 gives clean bands. All settings save with the scene look.';
  breakup.appendChild(breakupHint);
  const finish = section('Backdrop material');
  field(finish, 'tint', 'Diffuse tint', 'color');
  for (const [key, title] of [
    ['roughness', 'Roughness'], ['metalness', 'Metalness'], ['clearcoat', 'Clearcoat'],
    ['envIntensity', 'HDR intensity'], ['glow', 'Gradient emission'],
  ]) field(finish, key, title);
  const transform = section('Backdrop position & scale');
  for (const [prefix, title, step] of [['position', 'Position', 0.1], ['scale', 'Scale', 0.01]]) {
    for (const axis of ['X', 'Y', 'Z']) field(transform, prefix + axis, title + ' ' + axis, 'number', null, step);
  }
  const refresh = () => {
    apply();
    if (settings.cameraSaved) applyCamera();
    Object.assign(settings, cameraSettings());
    for (const update of fields) update();
  };
  controls.addEventListener('change', () => {
    if (applyingCamera) return;
    Object.assign(settings, cameraSettings());
    for (const update of cameraFields) update();
    status('Unsaved camera changes.');
  });
  function refreshPresets() {
    $('scenePreset').replaceChildren();
    if (!presetDocument.presets.length) $('scenePreset').add(new Option('No saved looks', ''));
    for (const preset of presetDocument.presets) $('scenePreset').add(new Option(preset.name, preset.name));
    $('scenePreset').value = presetDocument.selected || '';
    buttons();
  }
  async function save(next, message, afterSave) {
    saving = true;
    buttons();
    try {
      if (['cameraNear', 'cameraFar'].some((key) => $('scene-' + key).validity.customError)) throw new Error('Correct the camera near/far values before saving.');
      const validated = validateScenePresets(next);
      await settingsRequest('scene', validated);
      presetDocument = validated;
      if (afterSave) afterSave();
      refreshPresets();
      status(message);
    } catch (error) { status('Scene save failed: ' + error.message, true); }
    finally { saving = false; buttons(); }
  }
  $('scenePreset').addEventListener('change', buttons);
  $('saveSceneAs').addEventListener('click', () => {
    const name = $('scenePresetName').value.trim();
    save({ ...presetDocument, selected: name, presets: [...presetDocument.presets, { name, settings: { ...settings, ...cameraSettings() } }] },
      'Saved new look: ' + name, () => { $('scenePresetName').value = ''; });
  });
  $('saveScenePreset').addEventListener('click', () => {
    const name = $('scenePreset').value;
    save({ ...presetDocument, selected: name, presets: presetDocument.presets.map((preset) => preset.name === name ? { name, settings: { ...settings, ...cameraSettings() } } : preset) },
      'Saved changes: ' + name);
  });
  $('loadScenePreset').addEventListener('click', () => {
    const name = $('scenePreset').value;
    save({ ...presetDocument, selected: name }, 'Loaded look: ' + name, () => {
      settings = { ...presetDocument.presets.find((preset) => preset.name === name).settings };
      refresh();
    });
  });
  $('resetScene').addEventListener('click', () => {
    settings = { ...sceneDefaults, cameraSaved: true };
    refresh();
    status('Scene and camera reset to defaults. Not saved.');
  });
  refresh();

  function disposeBackdropGeometry(object) {
    const geometries = new Set();
    object.traverse((mesh) => { if (mesh.isMesh) geometries.add(mesh.geometry); });
    for (const geometry of geometries) geometry.dispose();
  }
  $('updatePsych').addEventListener('click', () => loadBackdrop());
  async function loadBackdrop(throwOnError = false) {
    $('updatePsych').disabled = true;
    let object;
    try {
      const loader = new FBXLoader();
      loader.ignoreMaterials = true;
      const asset = await loadPreviewFbx(loader, 'psych.fbx');
      object = asset.object;
      const oldMaterials = new Set();
      object.traverse((mesh) => {
        if (!mesh.isMesh) return;
        for (const original of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) oldMaterials.add(original);
        mesh.geometry.deleteAttribute('color');
        mesh.material = material;
      });
      for (const original of oldMaterials) original.dispose();
      // Measure the imported coordinates before applying the user's outer transform.
      object.updateMatrixWorld(true);
      const nextBounds = new THREE.Box3().setFromObject(object);
      if (nextBounds.isEmpty() || ![...nextBounds.min.toArray(), ...nextBounds.max.toArray()].every(Number.isFinite)) {
        throw new Error('psych.fbx contains no valid renderable geometry.');
      }
      const previous = [...backdrop.children];
      backdrop.clear();
      backdrop.add(object);
      bounds.copy(nextBounds);
      backdrop.updateMatrixWorld(true);
      bounds.getSize(uniforms.uBackdropSize.value);
      uniforms.uBackdropMin.value.copy(bounds.min);
      apply();
      bindBackdrop(backdrop);
      for (const old of previous) disposeBackdropGeometry(old);
      loaded = true;
      rememberPreviewAsset('psych.fbx', asset.bytes);
      $('backdropStatus').textContent = 'psych.fbx loaded from ' + asset.source + ' at original position and scale.';
      $('backdropStatus').classList.remove('error');
    } catch (error) {
      if (object && object.parent !== backdrop) disposeBackdropGeometry(object);
      $('backdropStatus').textContent = 'Backdrop failed: ' + error.message
        + (loaded ? ' Keeping the previous backdrop.' : '');
      $('backdropStatus').classList.add('error');
      log($('backdropStatus').textContent);
      if (throwOnError) throw error;
    } finally { $('updatePsych').disabled = false; }
  }
  async function loadPresets() {
    try {
      presetDocument = validateScenePresets(await settingsRequest('scene'));
      if (presetDocument.selected) settings = { ...presetDocument.presets.find((preset) => preset.name === presetDocument.selected).settings };
      persistenceReady = true;
      refresh();
      refreshPresets();
      status(presetDocument.selected ? 'Loaded look: ' + presetDocument.selected : 'No saved scene looks yet.');
    } catch (error) { status('Scene looks load failed: ' + error.message, true); }
  }
  async function loadBreakup(throwOnError = false) {
    reloadBreakup.disabled = true;
    $('updateMaterialBreakup').disabled = true;
    try {
      const { texture, source, bytes } = await loadPreviewTexture(new THREE.TextureLoader(), 'breakup.jpg');
      texture.colorSpace = THREE.NoColorSpace;
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
      const previous = uniforms.uBreakupMap.value;
      uniforms.uBreakupMap.value = texture;
      breakupReady = true;
      uniforms.uBreakupReady.value = 1;
      apply();
      previous.dispose();
      rememberPreviewAsset('breakup.jpg', bytes);
      breakupStatus.textContent = 'breakup.jpg loaded from ' + source + '.';
      breakupStatus.classList.remove('error');
    } catch (error) {
      breakupStatus.textContent = 'Breakup texture failed: ' + error.message
        + (breakupReady ? ' Keeping the previous texture.' : ' Breakup is unavailable.');
      breakupStatus.classList.add('error');
      log(breakupStatus.textContent);
      if (throwOnError) throw error;
    } finally {
      $('materialBreakupStatus').textContent = breakupStatus.textContent;
      $('materialBreakupStatus').classList.toggle('error', breakupStatus.classList.contains('error'));
      reloadBreakup.disabled = false;
      $('updateMaterialBreakup').disabled = false;
    }
  }
  const ready = Promise.all([loadBackdrop(), loadPresets(), loadBreakup()]);
  return {
    backdrop, material, uniforms, ready,
    captureCamera: cameraSettings,
    setCamera(shot) {
      settings = { ...settings, ...validateCameraSettings(shot) };
      applyCamera();
      for (const refresh of cameraFields) refresh();
    },
    get settings() { return { ...settings, ...cameraSettings() }; },
    get presets() { return structuredClone(presetDocument); },
    setPresets(value) {
      presetDocument = validateScenePresets(value);
      persistenceReady = true; refreshPresets();
    },
    async reloadAssets() { await loadBackdrop(true); await loadBreakup(true); },
    applySettings(value) {
      settings = validateSceneSettings(value);
      refresh();
    },
    modelChanged() { frameButton.disabled = getModelBounds().isEmpty(); },
    updateClipping(camera, modelRadius) {
      if (!settings.cameraAutoClip) return;
      const modelBounds = getModelBounds();
      if (modelBounds.isEmpty()) modelCenter.copy(controls.target); else modelBounds.getCenter(modelCenter);
      const distance = camera.position.distanceTo(modelCenter);
      let far = Math.max(modelRadius * 100, distance + modelRadius * 1.1);
      if (loaded && backdrop.visible) {
        worldBounds.copy(bounds).applyMatrix4(backdrop.matrixWorld).getBoundingSphere(sphere);
        far = Math.max(far, camera.position.distanceTo(sphere.center) + sphere.radius * 1.1);
      }
      const near = Math.max(0.000001, Math.min(modelRadius / 100, distance / 100));
      if (Math.abs(far - camera.far) > far * 0.01 || Math.abs(near - camera.near) > near * 0.01) {
        camera.near = near;
        camera.far = far;
        camera.updateProjectionMatrix();
        settings.cameraNear = near;
        settings.cameraFar = far;
        for (const refresh of cameraFields) refresh();
      }
    },
  };
}
