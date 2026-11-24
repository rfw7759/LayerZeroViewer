import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { BoxGeometry, Box3, DataTextureLoader, DoubleSide, FrontSide, Group, Mesh, MeshNormalMaterial, MeshPhysicalMaterial, PerspectiveCamera, Scene, ShaderLib, ShaderMaterial, Vector3 } from '../vendor/three.module.js';
import { loadPreviewTexture, loadPreviewFbx, rememberPreviewAsset, getPreviewAssetBytes, setPreviewAssetSources, getPreviewAssetSources, snapshotPreviewAssets } from '../preview-assets.js';
import { createRoughnessBreakup } from '../roughness-breakup.js';
import { createPreviewLight } from '../soft-shadows.js';
import { createAoRange } from '../ao-preview.js';

test('AO range marks only backdrop descendants and masks AO without changing the beauty copy', () => {
  const backdrop = new Group(), nested = new Group(), backdropMesh = new Mesh(), modelMesh = new Mesh();
  backdrop.add(nested); nested.add(backdropMesh);
  const depth = {}, normals = {}, aoTexture = {}, beautyTexture = {};
  const applications = [];
  const pass = {
    normalMaterial: new MeshNormalMaterial(),
    normalRenderTarget: { texture: normals, depthTexture: depth },
    blurRenderTarget: { texture: aoTexture },
    copyMaterial: new ShaderMaterial({ uniforms: { tDiffuse: { value: beautyTexture } },
      fragmentShader: 'gl_FragColor = opacity * texel;' }),
    renderPass(renderer, material) { applications.push(material.uniforms.uAoApplyRange.value); },
  };
  const range = createAoRange(pass, backdrop);
  pass.normalMaterial.onBeforeRender(null, null, null, null, backdropMesh);
  assert.equal(pass.normalMaterial.uniforms.opacity.value, 1);
  pass.normalMaterial.onBeforeRender(null, null, null, null, modelMesh);
  assert.equal(pass.normalMaterial.uniforms.opacity.value, 0);
  assert.equal(pass.normalMaterial.uniformsNeedUpdate, true);
  pass.renderPass(null, pass.copyMaterial);
  pass.copyMaterial.uniforms.tDiffuse.value = aoTexture;
  pass.renderPass(null, pass.copyMaterial);
  assert.deepEqual(applications, [false, true]);
  const camera = new PerspectiveCamera(45, 1, 0.1, 100);
  camera.position.set(1, 2, 3);
  const settings = { aoRangeEnabled: true, aoBackdropFloorOnly: true, aoMaxDistance: 1.5, aoFalloff: 75 };
  const bounds = new Box3(new Vector3(-1, 0, -1), new Vector3(1, 2, 1));
  range.update(settings, bounds, camera, 2);
  assert.equal(range.uniforms.uAoMaxDistance.value, 3);
  assert.equal(range.uniforms.uAoFalloff.value, 0.75);
  assert.ok(range.uniforms.uAoBoundsMin.value.equals(bounds.min));
  assert.ok(range.uniforms.uAoCameraWorld.value.equals(camera.matrixWorld));
  range.update(settings, new Box3(), camera, 2);
  assert.equal(range.uniforms.uAoRangeEnabled.value, false);
  assert.equal(range.uniforms.uAoFloorOnly.value, true);
  pass.normalMaterial.dispose(); pass.copyMaterial.dispose();
});

test('model meshes cast and receive shadows regardless of material transparency, including after material updates', () => {
  const root = new Group(), scene = new Scene(), renderer = { shadowMap: {} };
  scene.add(root);
  const geometry = new BoxGeometry();
  const opaque = new MeshPhysicalMaterial(), glass = new MeshPhysicalMaterial({ transparent: true, opacity: 0.3, transmission: 1 });
  const meshes = [opaque, glass, [opaque, glass]].map((material) => new Mesh(geometry, material));
  root.add(...meshes);
  const rig = createPreviewLight(renderer, scene, root);
  rig.setModelBounds(new Box3().setFromObject(root));
  for (const material of [opaque, glass]) {
    assert.equal(material.shadowSide, DoubleSide);
    assert.equal(material.side, FrontSide);
  }
  for (const mesh of meshes) {
    assert.equal(mesh.castShadow, true);
    assert.equal(mesh.receiveShadow, true);
    mesh.castShadow = mesh.receiveShadow = false;
    mesh.material = glass;
  }
  glass.shadowSide = null;
  renderer.shadowMap.needsUpdate = false;
  rig.syncCasters();
  assert.equal(renderer.shadowMap.needsUpdate, true);
  assert.equal(glass.shadowSide, DoubleSide);
  for (const mesh of meshes) {
    assert.equal(mesh.castShadow, true);
    assert.equal(mesh.receiveShadow, true);
  }
  geometry.dispose(); opaque.dispose(); glass.dispose();
  rig.floor.geometry.dispose(); rig.shadowMaterial.dispose(); rig.light.dispose();
});

test('shadow depth follows live opacity and material groups without changing visible materials or duplicating hooks', () => {
  const root = new Group(), scene = new Scene(), geometry = new BoxGeometry();
  const opaque = new MeshPhysicalMaterial(), faded = new MeshPhysicalMaterial({ opacity: 0.3, transparent: true });
  const mesh = new Mesh(geometry, [opaque, faded]);
  let previousCalls = 0;
  mesh.onBeforeShadow = () => { previousCalls++; };
  root.add(mesh); scene.add(root);
  const rig = createPreviewLight({ shadowMap: {} }, scene, root);
  rig.syncCasters();
  const depth = mesh.customDepthMaterial, hook = mesh.onBeforeShadow;
  rig.syncCasters();
  assert.equal(mesh.customDepthMaterial, depth);
  assert.equal(mesh.onBeforeShadow, hook);
  const drawGroup = (materialIndex) => mesh.onBeforeShadow(null, mesh, null, null, geometry, depth, { materialIndex });
  drawGroup(1); assert.equal(depth.opacity, 0.3);
  faded.opacity = 0; drawGroup(1); assert.equal(depth.opacity, 0);
  drawGroup(0); assert.equal(depth.opacity, 1);
  assert.equal(previousCalls, 3);
  assert.equal(opaque.alphaHash, false);
  assert.equal(faded.alphaHash, false);
  const shader = { fragmentShader: ShaderLib.depth.fragmentShader };
  depth.onBeforeCompile(shader);
  assert.match(shader.fragmentShader, /vec4 diffuseColor = vec4\( 1\.0, 1\.0, 1\.0, opacity \)/);
  let disposed = false; depth.addEventListener('dispose', () => { disposed = true; });
  rig.clearModel(); assert.equal(disposed, true);
  assert.equal(mesh.customDepthMaterial, undefined);
  rig.syncCasters();
  const replacement = mesh.customDepthMaterial;
  assert.notEqual(replacement, depth);
  let replacementDisposed = false;
  replacement.addEventListener('dispose', () => { replacementDisposed = true; });
  geometry.dispose(); assert.equal(replacementDisposed, true);
  opaque.dispose(); faded.dispose(); rig.floor.geometry.dispose(); rig.shadowMaterial.dispose(); rig.light.dispose();
});

test('roughness breakup chains existing shader hooks once and follows shared texture replacements', () => {
  const texture = { value: {} }, ready = { value: 0 };
  const breakup = createRoughnessBreakup(texture, ready);
  const material = new MeshPhysicalMaterial();
  let calls = 0;
  material.onBeforeCompile = (shader) => { calls++; shader.uniforms.existingLighting = { value: 1 }; };
  material.customProgramCacheKey = () => 'existing-lighting';
  breakup.enable(material);
  breakup.enable(material);
  const shader = { uniforms: {}, vertexShader: ShaderLib.physical.vertexShader, fragmentShader: ShaderLib.physical.fragmentShader };
  material.onBeforeCompile(shader);
  const next = {};
  texture.value = next;
  ready.value = 1;
  breakup.update({ enabled: true, blend: 0.6, scale: 3 });
  assert.equal(calls, 1);
  assert.equal(shader.uniforms.existingLighting.value, 1);
  assert.match(material.customProgramCacheKey(), /^existing-lighting\|global-roughness-breakup/);
  assert.equal(shader.uniforms.uRoughnessBreakupMap.value, next);
  assert.equal(shader.uniforms.uRoughnessBreakupReady.value, 1);
  assert.equal(shader.uniforms.uRoughnessBreakupBlend.value, 0.6);
  breakup.update({ enabled: false, blend: 0.6, scale: 3 });
  assert.equal(shader.uniforms.uRoughnessBreakupBlend.value, 0);
});

test('invalid replacement HDR rejects cleanly and releases its temporary URL', async (t) => {
  const fetch = globalThis.fetch, revoke = URL.revokeObjectURL;
  const revoked = [];
  t.mock.method(globalThis, 'fetch', (input, options) => typeof input === 'string' && input.startsWith('./assets/')
    ? Promise.resolve(new Response('Not an HDR image', { status: 200 })) : fetch(input, options));
  t.mock.method(URL, 'revokeObjectURL', (url) => { revoked.push(url); revoke.call(URL, url); });
  const previous = globalThis.ProgressEvent;
  globalThis.ProgressEvent = class extends Event {};
  class InvalidHdrLoader extends DataTextureLoader {
    parse() { throw new Error('Invalid HDR image'); }
  }
  try {
    await assert.rejects(loadPreviewTexture(new InvalidHdrLoader(), 'light.hdr'), /light\.hdr could not be decoded/);
    await setImmediate();
    assert.equal(revoked.length, 1);
  } finally {
    if (previous === undefined) delete globalThis.ProgressEvent; else globalThis.ProgressEvent = previous;
  }
});

test('FBX replacements fetch uncached bytes and report parsing failures without hiding the filename', async (t) => {
  const bytes = new Uint8Array([1, 2, 3]);
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.match(url, /^\.\/assets\/psych\.fbx\?reload=/);
    assert.equal(options.cache, 'no-store');
    return new Response(bytes, { headers: { 'X-Preview-Asset-Source': 'configured assets folder' } });
  });
  const object = {};
  const loader = { parse(buffer, path) {
    assert.deepEqual(new Uint8Array(buffer), bytes);
    assert.equal(path, './assets/');
    return object;
  } };
  const previous = new Uint8Array([9]);
  rememberPreviewAsset('psych.fbx', previous);
  const asset = await loadPreviewFbx(loader, 'psych.fbx');
  assert.deepEqual(asset, { object, bytes, source: 'configured assets folder' });
  assert.equal(getPreviewAssetBytes('psych.fbx'), previous);
  rememberPreviewAsset('psych.fbx', asset.bytes);
  loader.parse = () => { throw new Error('Invalid FBX'); };
  await assert.rejects(loadPreviewFbx(loader, 'psych.fbx'), /psych\.fbx could not be decoded: Invalid FBX/);
  assert.deepEqual(getPreviewAssetBytes('psych.fbx'), bytes);
});

test('imported ZIP asset bytes bypass disk requests and only replace the export cache after successful application', async (t) => {
  const previous = getPreviewAssetSources(), cached = new Uint8Array([9]), bytes = new Uint8Array([1, 2, 3]);
  rememberPreviewAsset('psych.fbx', cached);
  const snapshot = snapshotPreviewAssets();
  t.mock.method(globalThis, 'fetch', () => { throw new Error('ZIP assets must not use a disk request'); });
  try {
    setPreviewAssetSources({ 'psych.fbx': bytes });
    const asset = await loadPreviewFbx({ parse(buffer) {
      assert.deepEqual(new Uint8Array(buffer), bytes); return {};
    } }, 'psych.fbx');
    assert.equal(asset.source, 'imported project ZIP');
    assert.equal(getPreviewAssetBytes('psych.fbx'), cached);
    rememberPreviewAsset('psych.fbx', asset.bytes);
    assert.deepEqual(getPreviewAssetBytes('psych.fbx'), bytes);
    assert.equal(snapshot['psych.fbx'], cached);
    await assert.rejects(loadPreviewFbx({ parse() { throw new Error('Invalid FBX'); } }, 'psych.fbx'), /Invalid FBX/);
    assert.deepEqual(getPreviewAssetBytes('psych.fbx'), bytes);
  } finally { setPreviewAssetSources(previous); }
});

test('materials opt out independently without recompilation or losing the choice when global settings change', () => {
  const breakup = createRoughnessBreakup({ value: {} }, { value: 1 });
  const materials = [new MeshPhysicalMaterial(), new MeshPhysicalMaterial()];
  const shaders = materials.map((material, index) => {
    breakup.enable(material, index === 0);
    const shader = { uniforms: {}, vertexShader: ShaderLib.physical.vertexShader, fragmentShader: ShaderLib.physical.fragmentShader };
    material.onBeforeCompile(shader);
    return shader;
  });
  const compile = materials[0].onBeforeCompile, version = materials[0].version;
  breakup.update({ enabled: true, blend: 0.8, scale: 2 });
  assert.equal(shaders[0].uniforms.uUseGlobalRoughness.value, 1);
  assert.equal(shaders[1].uniforms.uUseGlobalRoughness.value, 0);
  breakup.enable(materials[0], false);
  assert.equal(shaders[0].uniforms.uUseGlobalRoughness.value, 0);
  assert.equal(materials[0].onBeforeCompile, compile);
  assert.equal(materials[0].version, version);
  breakup.update({ enabled: false, blend: 0.4, scale: 3 });
  breakup.update({ enabled: true, blend: 0.4, scale: 3 });
  assert.equal(shaders[1].uniforms.uUseGlobalRoughness.value, 0);
  breakup.enable(materials[0], true);
  assert.equal(shaders[0].uniforms.uUseGlobalRoughness.value, 1);
});
