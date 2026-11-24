import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { buildProjectZip, readProjectZip, validateProject, projectAssets } from '../project-bundle.js';
import { zipSync, unzipSync, strToU8, strFromU8 } from '../vendor/addons/libs/fflate.module.js';
import { lightingDefaults, sceneDefaults, animationDefaults } from '../look-settings.js';
import { newLibraryMaterial } from '../material-library.js';
import { projectViewerUrl } from '../../Home Page Demo/viewer/project-loader.js';

function fixture() {
  const pose = { ...animationDefaults, explode: 0.6, doors: [{ path: '0/0', angle: 90, axis: 'y', reverse: true }] };
  const camera = { ...sceneDefaults, cameraSaved: true, cameraAutoClip: false, cameraNear: 0.2, cameraFar: 150 };
  return {
    format: 'layerzero-viewer-project', version: 1, name: 'Another product',
    model: { name: 'another.glb', file: 'model.glb', pieces: null }, assets: projectAssets,
    lighting: { version: 1, lighting: { ...lightingDefaults, dofEnabled: true, aoBackdropFloorOnly: true } },
    materials: { version: 1, materials: [{ ...newLibraryMaterial('Default'), useGlobalRoughness: false }],
      roughnessBreakup: { enabled: true, blend: 0.73, scale: 2 } },
    scene: { current: camera, looks: { version: 1, selected: 'Look', presets: [{ name: 'Look', settings: camera }] } },
    animation: { current: { pose, hidden: ['0/1'] }, views: { version: 1, models: [{ name: 'another.glb',
      views: [{ name: 'Open', pose, hidden: [], camera }] }] } }, preview: { wireframe: false },
  };
}

function changeDirectoryEntry(bytes, name, change) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = 0; offset < bytes.length - 46; offset++) {
    if (view.getUint32(offset, true) !== 0x02014b50) continue;
    const entryName = strFromU8(bytes.subarray(offset + 46, offset + 46 + view.getUint16(offset + 28, true)));
    if (entryName === name) { change(view, offset); return; }
  }
  throw new Error('Missing test ZIP entry: ' + name);
}

test('portable ZIP retains current settings, saved looks/views, exact model bytes and matching runtime', () => {
  const input = fixture(), bytes = new Uint8Array([0, 1, 200, 255]);
  const runtime = { 'index.html': new Uint8Array([1]), 'bootstrap.js': new Uint8Array([2]), 'vendor/test.js': new Uint8Array([3]) };
  const zip = buildProjectZip(input, bytes, { environment: bytes, backdrop: bytes, breakup: bytes }, runtime);
  const files = unzipSync(zip), output = JSON.parse(strFromU8(files['settings.json']));
  assert.deepEqual(output, validateProject(input));
  assert.deepEqual(files['model.glb'], bytes);
  assert.deepEqual(files['assets/light.hdr'], bytes);
  assert.deepEqual(files['viewer/vendor/test.js'], runtime['vendor/test.js']);
  assert.equal(output.materials.materials[0].useGlobalRoughness, false);
  assert.equal(output.animation.current.pose.doors[0].angle, 90);
  assert.equal(output.scene.current.cameraNear, 0.2);
  assert.match(strFromU8(files['index.html']), /project=\.\.\/settings\.json/);
});

test('project export rejects invalid looks, missing assets and paths escaping the package', () => {
  for (const path of ['../model.glb', '/model.glb', 'https://other.test/x', 'viewer/../../x', 'a\\b', 'settings.json?x']) {
    const input = fixture(); input.model.file = path;
    assert.throws(() => validateProject(input), /path/);
  }
  const invalid = fixture(); invalid.lighting.lighting.aoMaxDistance = -1;
  assert.throws(() => validateProject(invalid), /aoMaxDistance/);
  const mismatched = fixture(); mismatched.animation.views.models[0].name = 'other.glb';
  assert.throws(() => validateProject(mismatched), /belong/);
  assert.throws(() => buildProjectZip(fixture(), new Uint8Array([1]), {}, {}), /Missing export file/);
});

test('ZIP reopening retains original FBX identity, views, settings and exact model/pieces/assets on re-export', () => {
  const input = fixture(), bytes = new Uint8Array([0, 1, 200, 255]), pieces = new Uint8Array([5, 6]);
  input.model.name = input.animation.views.models[0].name = 'Original.fbx';
  input.model.pieces = 'model.pieces.bin';
  const runtime = { 'index.html': strToU8('unused'), 'bootstrap.js': strToU8('throw new Error("never execute archive scripts")') };
  const assets = { environment: bytes, backdrop: new Uint8Array([7]), breakup: new Uint8Array([8]) };
  const opened = readProjectZip(buildProjectZip(input, bytes, assets, runtime, pieces));
  assert.deepEqual(opened.project, validateProject(input));
  assert.deepEqual(new Uint8Array(opened.model), bytes);
  assert.deepEqual(new Uint8Array(opened.pieces), pieces);
  assert.deepEqual(opened.assets, assets);
  assert.equal(opened.project.animation.views.models[0].name, 'Original.fbx');
  opened.project.animation.views.models[0].views[0].name = 'Edited view';
  const reopened = readProjectZip(buildProjectZip(opened.project, new Uint8Array(opened.model),
    opened.assets, runtime, new Uint8Array(opened.pieces)));
  assert.equal(reopened.project.animation.views.models[0].views[0].name, 'Edited view');
  assert.deepEqual(new Uint8Array(reopened.model), bytes);
});

test('ZIP reopening rejects missing/corrupt manifests, invalid paths and missing or overlapping referenced files', () => {
  assert.throws(() => readProjectZip(zipSync({ 'model.glb': new Uint8Array([1]) })), /no settings.json/);
  assert.throws(() => readProjectZip(new Uint8Array([1, 2, 3])), /zip/i);
  assert.throws(() => readProjectZip(zipSync({ 'settings.json': strToU8('{') })), SyntaxError);
  for (const [modify, message] of [
    [(input) => { input.version = 2; }, /Unsupported/],
    [(input) => { input.model.file = '../model.glb'; }, /path/],
    [(input) => { input.model.file = input.assets.backdrop; }, /distinct/],
    [(input) => { input.model.file = 'settings.json'; }, /distinct/],
    [() => {}, /Missing project file: model.glb/],
  ]) {
    const input = fixture(); modify(input);
    assert.throws(() => readProjectZip(zipSync({ 'settings.json': strToU8(JSON.stringify(input)) })), message);
  }
});

test('ZIP reopening enforces unpacked limits before inflating referenced payloads', () => {
  assert.throws(() => readProjectZip(zipSync({ 'settings.json': new Uint8Array(1024 * 1024 + 1) })), /1 MB/);
  const bytes = zipSync({ 'settings.json': strToU8(JSON.stringify(fixture())), 'model.glb': new Uint8Array([1]) });
  changeDirectoryEntry(bytes, 'model.glb', (view, offset) => view.setUint32(offset + 24, 512 * 1024 * 1024 + 1, true));
  assert.throws(() => readProjectZip(bytes), /512 MB/);
  const stored = zipSync({ 'settings.json': new Uint8Array(1024 * 1024 + 1) }, { level: 0 });
  changeDirectoryEntry(stored, 'settings.json', (view, offset) => view.setUint32(offset + 24, 1, true));
  assert.throws(() => readProjectZip(stored), /stored project file size/);
});

test('ZIP reopening never inflates unreferenced archive runtime files', () => {
  const bytes = new Uint8Array([1]), runtime = { 'index.html': bytes, 'bootstrap.js': bytes };
  const zip = buildProjectZip(fixture(), bytes, { environment: bytes, backdrop: bytes, breakup: bytes }, runtime);
  changeDirectoryEntry(zip, 'viewer/bootstrap.js', (view, offset) => view.setUint16(offset + 10, 99, true));
  assert.deepEqual(new Uint8Array(readProjectZip(zip).model), bytes);
  assert.throws(() => unzipSync(zip), /unknown compression/);
});

test('Home Page project URLs stay local and keep assets relative to their own product bundle', () => {
  const url = projectViewerUrl('http://localhost/site/viewer/projects/product/settings.json', 'http://localhost', 'pdu');
  assert.equal(url.pathname, '/site/viewer/projects/product/viewer/index.html');
  assert.equal(url.searchParams.get('project'), 'http://localhost/site/viewer/projects/product/settings.json');
  assert.equal(url.searchParams.get('embed'), '1');
  assert.throws(() => projectViewerUrl('https://elsewhere.test/project.json', 'http://localhost', 'pdu'), /website/);
});

test('packaged runtime list serves every file needed by an offline export', async () => {
  const { createAppServer } = createRequire(import.meta.url)('../desktop/server.js');
  const server = createAppServer();
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const paths = await (await fetch(origin + '/api/runtime')).json();
    assert.ok(paths.includes('bootstrap.js') && paths.includes('project-bundle.js'));
    assert.ok(!paths.some((path) => path.startsWith('assets/')));
    await Promise.all(paths.map(async (path) => assert.equal((await fetch(origin + '/' + path)).status, 200, path)));
  } finally { await new Promise((resolve) => server.close(resolve)); }
});
