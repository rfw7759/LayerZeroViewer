import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { lightingDefaults, shadowDefaults, dofDefaults, aoRangeDefaults, sceneDefaults, breakupDefaults, cameraDefaults, animationDefaults, validateLighting, validateSceneSettings, validateScenePresets, validateAnimationViews } from '../look-settings.js';
import { viewerOverrideDefaults, validateViewerOverrides, overrideViewerLighting } from '../viewer-overrides.js';

test('global effect controls preserve other lighting and disabling restores each scene', () => {
  const overrides = Object.freeze({ ...viewerOverrideDefaults });
  const first = Object.freeze({ ...lightingDefaults, aaMode: 'msaa8', ssaoEnabled: false, dofEnabled: true, exposure: 2.3 });
  const second = Object.freeze({ ...lightingDefaults, aaMode: 'fxaa', ssaoEnabled: true, dofEnabled: true, dofStrength: 3 });
  for (const original of [first, second]) {
    const effective = overrideViewerLighting(original, overrides);
    const { version, enabled, ...effects } = overrides;
    assert.deepEqual(effective, { ...original, ...effects });
    assert.deepEqual(overrideViewerLighting(original, { ...overrides, enabled: false }), original);
    assert.deepEqual(overrideViewerLighting(original, null), original);
    assert.notEqual(effective, original);
  }
});

test('global render settings reject invalid storage/messages and cannot inject scene properties', () => {
  for (const invalid of [null, [], { ...viewerOverrideDefaults, version: 2 },
    { ...viewerOverrideDefaults, aaMode: 'msaa64' }, { ...viewerOverrideDefaults, enabled: 1 },
    { ...viewerOverrideDefaults, ssaoEnabled: 'true' }, { ...viewerOverrideDefaults, dofEnabled: null },
    { ...viewerOverrideDefaults, aoStrength: 4 }, { ...viewerOverrideDefaults, aoQuality: 0 },
    { ...viewerOverrideDefaults, dofMaxBlur: -1 }, { ...viewerOverrideDefaults, aoRangeEnabled: 1 },
    { ...viewerOverrideDefaults, dofAutoFocus: 'yes' }]) {
    assert.throws(() => validateViewerOverrides(invalid));
  }
  const settings = validateViewerOverrides({ ...viewerOverrideDefaults, exposure: 100, environment: 'other.hdr' });
  assert.deepEqual(settings, viewerOverrideDefaults);
  assert.equal(overrideViewerLighting({ exposure: 2 }, settings).exposure, 2);
});

test('earlier checkbox-only preferences gain full effect controls without losing selected flags', () => {
  const legacy = { version: 1, enabled: true, aaMode: 'fxaa', ssaoEnabled: false, dofEnabled: true };
  const migrated = validateViewerOverrides(legacy);
  assert.deepEqual(migrated, { ...viewerOverrideDefaults, ...legacy });
  const changed = { ...migrated, aoStrength: 2.2, aoMaxDistance: 0.3, dofStrength: 4, dofAutoFocus: false };
  const effective = overrideViewerLighting({ ...lightingDefaults, exposure: 2.8 }, changed);
  assert.equal(effective.aoStrength, 2.2);
  assert.equal(effective.aoMaxDistance, 0.3);
  assert.equal(effective.dofStrength, 4);
  assert.equal(effective.dofAutoFocus, false);
  assert.equal(effective.exposure, 2.8);
});

const { createAppServer } = createRequire(import.meta.url)('../desktop/server.js');
async function start(directory, assetsDirectory) {
  const server = createAppServer(join(directory, 'materials.json'), assetsDirectory);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}
const stop = (server) => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
const get = (app, resource) => fetch(app.origin + '/api/' + resource);
const put = (app, resource, document, origin = app.origin) => fetch(app.origin + '/api/' + resource, {
  method: 'PUT', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(document),
});

test('look validation rejects unsafe transforms, invalid gradients and ambiguous preset selections', () => {
  const document = { version: 1, selected: 'Studio', presets: [{ name: 'Studio', settings: { ...sceneDefaults } }] };
  assert.deepEqual(validateScenePresets(document), document);
  for (const invalid of [
    { ...sceneDefaults, scaleX: 0 }, { ...sceneDefaults, middle: 1 },
    { ...sceneDefaults, falloff: NaN }, { ...sceneDefaults, mapping: 'other' },
    { ...sceneDefaults, colorA: 'red' }, { ...sceneDefaults, visible: 'false' },
  ]) assert.throws(() => validateScenePresets({ ...document, presets: [{ name: 'Studio', settings: invalid }] }));
  assert.throws(() => validateScenePresets({ ...document, selected: 'Missing' }));
  assert.throws(() => validateScenePresets({ ...document, presets: [...document.presets, { ...document.presets[0], name: 'studio' }] }));
  assert.throws(() => validateLighting({ version: 1, lighting: { ...lightingDefaults, aaMode: 'msaa64' } }));
  assert.throws(() => validateLighting({ version: 1, lighting: { ...lightingDefaults, aoQuality: 0 } }));
});

test('legacy saved lighting gains shadow controls without losing settings, while invalid new controls fail', () => {
  const legacy = Object.fromEntries(Object.entries(lightingDefaults).filter(([key]) => !Object.hasOwn(shadowDefaults, key)));
  legacy.hdrRotation = 123;
  legacy.ssaoEnabled = true;
  assert.deepEqual(validateLighting({ version: 1, lighting: legacy }).lighting, { ...legacy, ...shadowDefaults });
  for (const invalid of [
    { shadowMapSize: 8192 }, { keyElevation: 0 }, { shadowSoft: -1 }, { shadowFadeDistance: 0 },
    { shadowContact: Infinity }, { keyColor: 'red' }, { shadowsEnabled: 'true' },
  ]) assert.throws(() => validateLighting({ version: 1, lighting: { ...lightingDefaults, ...invalid } }));
});

test('legacy lighting keeps its appearance with DOF disabled; invalid depth-of-field settings fail', () => {
  const legacy = Object.fromEntries(Object.entries(lightingDefaults).filter(([key]) => !Object.hasOwn(dofDefaults, key)));
  legacy.hdrRotation = 123;
  assert.deepEqual(validateLighting({ version: 1, lighting: legacy }).lighting, { ...legacy, ...dofDefaults });
  for (const invalid of [
    { dofEnabled: 'true' }, { dofAutoFocus: 1 }, { dofFocusDistance: 0 },
    { dofFocusRange: -1 }, { dofStrength: NaN }, { dofMaxBlur: 31 },
  ]) assert.throws(() => validateLighting({ version: 1, lighting: { ...lightingDefaults, ...invalid } }));
});

test('AO range controls preserve legacy lighting and reject invalid distances, falloffs and toggles', () => {
  const legacy = Object.fromEntries(Object.entries(lightingDefaults).filter(([key]) => !Object.hasOwn(aoRangeDefaults, key)));
  assert.deepEqual(validateLighting({ version: 1, lighting: legacy }).lighting, { ...legacy, ...aoRangeDefaults });
  for (const invalid of [
    { aoRangeEnabled: 'true' }, { aoBackdropFloorOnly: 1 }, { aoMaxDistance: 0 },
    { aoMaxDistance: Infinity }, { aoFalloff: -1 }, { aoFalloff: 101 },
  ]) assert.throws(() => validateLighting({ version: 1, lighting: { ...lightingDefaults, ...invalid } }));
});

test('existing scene looks retain their gradient with breakup off, and invalid breakup controls fail', () => {
  const legacy = Object.fromEntries(Object.entries(sceneDefaults).filter(([key]) =>
    !Object.hasOwn(breakupDefaults, key) && !Object.hasOwn(cameraDefaults, key)));
  legacy.colorA = '#124578';
  legacy.falloff = 2.4;
  assert.deepEqual(validateSceneSettings(legacy), { ...legacy, ...breakupDefaults, ...cameraDefaults });
  for (const invalid of [
    { breakupSteps: 1 }, { breakupSteps: 3.5 }, { breakupSteps: 65 }, { breakupEnabled: 'true' },
    { breakupScaleU: 0 }, { breakupDistance: -1 }, { breakupContrast: NaN }, { breakupCoordinates: 'other' },
  ]) assert.throws(() => validateSceneSettings({ ...sceneDefaults, ...invalid }));
});

test('scene camera settings reject invalid lenses and coincident camera/target positions', () => {
  for (const invalid of [
    { cameraFov: 0 }, { cameraX: NaN }, { targetY: Infinity }, { cameraSaved: 'true' },
    { cameraNear: 0 }, { cameraNear: 100, cameraFar: 100 }, { cameraFar: NaN }, { cameraAutoClip: 'false' },
    { cameraSaved: true, cameraX: 0, cameraY: 0, cameraZ: 0, targetX: 0, targetY: 0, targetZ: 0 },
  ]) assert.throws(() => validateSceneSettings({ ...sceneDefaults, ...invalid }));
});

test('legacy camera clipping remains automatic and manual planes persist with scene looks', () => {
  const { cameraNear, cameraFar, cameraAutoClip, ...legacy } = sceneDefaults;
  assert.equal(validateSceneSettings(legacy).cameraAutoClip, true);
  assert.equal(validateSceneSettings({ ...sceneDefaults, cameraAutoClip: false, cameraNear: 0.25, cameraFar: 250 }).cameraNear, 0.25);
});

test('per-model views persist across ports; invalid poses and camera saves preserve the previous document', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mesh-animation-'));
  let app;
  try {
    app = await start(directory);
    assert.deepEqual(await (await get(app, 'views')).json(), { version: 1, models: [] });
    const view = { name: 'Doors', pose: { ...animationDefaults, doors: [{ path: '0/1', angle: 112, axis: 'y', reverse: true }] }, hidden: ['0/2'], camera: null };
    const document = { version: 1, models: [{ name: 'cabinet.fbx', views: [view] }, { name: 'other.glb', views: [{ ...view, camera: { ...cameraDefaults, cameraSaved: true, cameraAutoClip: false, cameraNear: 0.2, cameraFar: 200 } }] }] };
    assert.equal((await put(app, 'views', document)).status, 200);
    const previous = app; app = await start(directory); await stop(previous.server);
    assert.deepEqual(await (await get(app, 'views')).json(), document);
    for (const invalid of [
      { ...view, pose: { ...view.pose, explode: 3 } },
      { ...view, hidden: ['../2'] }, { ...view, camera: { ...cameraDefaults, cameraSaved: true, cameraNear: 200, cameraFar: 100 } },
      { ...view, pose: { ...view.pose, doors: [{ ...view.pose.doors[0], angle: 171 }] } },
    ]) {
      const data = { version: 1, models: [{ name: 'cabinet.fbx', views: [invalid] }] };
      assert.throws(() => validateAnimationViews(data));
      assert.equal((await put(app, 'views', data)).status, 400);
    }
    assert.equal((await put(app, 'views', document, 'http://other.example')).status, 403);
    assert.equal((await put(app, 'views', { padding: 'x'.repeat(131073) })).status, 413);
    assert.deepEqual(JSON.parse(await readFile(join(directory, 'animation-views.json'), 'utf8')), document);
  } finally {
    if (app?.server.listening) await stop(app.server);
    await rm(directory, { recursive: true });
  }
});

test('replacement breakup, HDR and psych files are read fresh rather than cached in the server', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mesh-reload-'));
  let app;
  try {
    app = await start(directory, directory);
    for (const [filename, mime] of [['breakup.jpg', 'image/jpeg'], ['light.hdr', 'application/octet-stream'], ['psych.fbx', 'application/octet-stream']]) {
      await writeFile(join(directory, filename), 'first version');
      const first = await fetch(app.origin + '/assets/' + filename + '?reload=1');
      assert.equal(first.status, 200);
      assert.equal(first.headers.get('content-type'), mime);
      assert.equal(first.headers.get('cache-control'), 'no-store');
      assert.equal(first.headers.get('x-preview-asset-source'), 'configured assets folder');
      assert.equal(await first.text(), 'first version');
      await writeFile(join(directory, filename), 'replacement version');
      assert.equal(await (await fetch(app.origin + '/assets/' + filename + '?reload=2')).text(), 'replacement version');
    }
  } finally {
    if (app?.server.listening) await stop(app.server);
    await rm(directory, { recursive: true });
  }
});

test('lighting and multiple scene looks persist independently across app ports, including last selection', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mesh-looks-'));
  let app;
  try {
    app = await start(directory);
    assert.equal((await (await get(app, 'lighting')).json()).lighting, null);
    assert.deepEqual(await (await get(app, 'scene')).json(), { version: 1, selected: null, presets: [] });
    const lighting = { version: 1, lighting: {
      ...lightingDefaults, hdrRotation: 76, exposure: 1.8, aaMode: 'fxaa', ssaoEnabled: true,
      keyColor: '#ffddee', keyAzimuth: 105, keyElevation: 35, keyIntensity: 2.4,
      shadowSoft: 12.3, shadowFade: 0.7, shadowFadeDistance: 5, shadowMapSize: 4096,
      dofEnabled: true, dofAutoFocus: false, dofFocusDistance: 2.5, dofFocusRange: 0.4,
      dofStrength: 1.5, dofMaxBlur: 18,
      aoRangeEnabled: true, aoMaxDistance: 1.25, aoFalloff: 75, aoBackdropFloorOnly: true,
    } };
    const scene = { version: 1, selected: 'Radial', presets: [
      { name: 'Linear', settings: {
        ...sceneDefaults, angle: -45, colorA: '#123456',
        breakupEnabled: true, breakupScaleU: 3, breakupScaleV: 1.5, breakupSteps: 12, breakupDistance: 0.4,
        breakupStepBlend: 0.8, breakupStepSoftness: 0.2, breakupCoordinates: 'projection',
        cameraSaved: true, cameraFov: 55, cameraX: 4, cameraY: 2, cameraZ: 3, targetY: 1,
        cameraAutoClip: false, cameraNear: 0.25, cameraFar: 250,
      } },
      { name: 'Radial', settings: { ...sceneDefaults, type: 'radial', falloff: 2.4, positionY: -1.5, scaleZ: 2 } },
    ] };
    assert.equal((await put(app, 'lighting', lighting)).status, 200);
    assert.equal((await put(app, 'scene', scene)).status, 200);
    const previous = app;
    app = await start(directory);
    assert.notEqual(app.origin, previous.origin);
    await stop(previous.server);
    assert.deepEqual(await (await get(app, 'lighting')).json(), lighting);
    assert.deepEqual(await (await get(app, 'scene')).json(), scene);
    scene.selected = 'Linear';
    assert.equal((await put(app, 'scene', scene)).status, 200);
    assert.deepEqual(JSON.parse(await readFile(join(directory, 'scene-presets.json'), 'utf8')), scene);
    assert.deepEqual(JSON.parse(await readFile(join(directory, 'lighting.json'), 'utf8')), lighting);
  } finally {
    if (app?.server.listening) await stop(app.server);
    await rm(directory, { recursive: true });
  }
});

test('invalid, foreign and oversized look saves preserve disk data; corrupt look files fail visibly', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mesh-look-errors-'));
  let app;
  try {
    app = await start(directory);
    for (const [resource, file, document, invalid] of [
      ['lighting', 'lighting.json', { version: 1, lighting: { ...lightingDefaults } }, { version: 1, lighting: {} }],
      ['scene', 'scene-presets.json', { version: 1, selected: 'Test', presets: [{ name: 'Test', settings: { ...sceneDefaults } }] }, { version: 1, selected: 'Missing', presets: [] }],
    ]) {
      assert.equal((await put(app, resource, document)).status, 200);
      assert.equal((await put(app, resource, invalid)).status, 400);
      assert.equal((await put(app, resource, document, 'http://other.example')).status, 403);
      assert.equal((await put(app, resource, { padding: 'x'.repeat(131073) })).status, 413);
      assert.deepEqual(JSON.parse(await readFile(join(directory, file), 'utf8')), document);
      await writeFile(join(directory, file), '{invalid');
      const response = await get(app, resource);
      assert.equal(response.status, 500);
      assert.match((await response.json()).error, /failed:/);
    }
  } finally {
    if (app?.server.listening) await stop(app.server);
    await rm(directory, { recursive: true });
  }
});
