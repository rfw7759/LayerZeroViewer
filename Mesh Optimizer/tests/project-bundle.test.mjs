import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { buildProjectZip, readProjectZip, validateProject, projectAssets, buildModelZip, buildSceneZip, readBundleZip, combineBundles } from '../project-bundle.js';
import { resolveModuleBundles, readZipSelection } from '../../Home Page Demo/viewer/zip-loader.js';
import { zipSync, unzipSync, strToU8, strFromU8 } from '../vendor/addons/libs/fflate.module.js';
import { lightingDefaults, sceneDefaults, animationDefaults } from '../look-settings.js';
import { newLibraryMaterial } from '../material-library.js';
import { projectViewerUrl } from '../../Home Page Demo/viewer/project-loader.js';
import { selectVisibleViewer, setupViewerScheduler, isCurrentViewerMessage } from '../../Home Page Demo/viewer/viewer-scheduler.js';
import { createViewerActivity } from '../viewer-activity.js';

function activityMessage(target, source, status, value, origin = 'http://viewer.test') {
  const event = new Event('message');
  Object.assign(event, { source, origin, data: { source: 'lz-viewer', status, value, instance: source.instance || null } });
  target.dispatchEvent(event);
}

test('viewer selection excludes off-screen frames and respects visible interaction preference', () => {
  const entry = (frame, top, height = 300) => ({ frame, rect: { top, bottom: top + height, left: 0, right: 500, width: 500, height } });
  const entries = [entry('hero', -900), entry('a', 50), entry('b', 500), entry('below', 1000)];
  assert.equal(selectVisibleViewer(entries, 1000, 800), 'a');
  assert.equal(selectVisibleViewer(entries, 1000, 800, 'b'), 'b');
  assert.equal(selectVisibleViewer(entries, 1000, 800, 'below'), 'a');
  assert.equal(selectVisibleViewer([entry('above', -400), entry('below', 800)], 1000, 800), null);
});

test('viewer handoff waits for the matching stop acknowledgement, including reload and hidden-page cases', () => {
  const commands = [], queue = [];
  const view = Object.assign(new EventTarget(), {
    location: { origin: 'http://viewer.test' }, innerWidth: 1000, innerHeight: 800,
    CustomEvent: class extends Event {}, requestAnimationFrame: (fn) => queue.push(fn),
  });
  const frame = (id, top) => ({
    id, top, dataset: {}, isConnected: true, src: 'http://viewer.test/',
    contentWindow: { postMessage: (message) => commands.push({ id, ...message }) },
    getBoundingClientRect() { return { top: this.top, bottom: this.top + 400, left: 0, right: 500, width: 500, height: 400 }; },
  });
  const a = frame('a', 100), b = frame('b', 900);
  const document = Object.assign(new EventTarget(), { defaultView: view, hidden: false, querySelectorAll: () => [a, b] });
  setupViewerScheduler(document);
  assert.deepEqual(commands.map((c) => c.cmd), ['activity-probe', 'activity-probe']);
  commands.length = 0;
  const message = (frame, status, value, origin) => activityMessage(view, frame.contentWindow, status, value, origin);
  const flush = () => { while (queue.length) queue.shift()(); };
  message(a, 'activity-request', undefined, 'http://other.test');
  assert.equal(commands.length, 0);
  message(a, 'ready');
  const staleStop = commands.find((c) => c.value === false).requestId;
  assert.equal(a.dataset.viewerActive, 'true');
  a.top = -500; b.top = 100;
  view.dispatchEvent(new Event('scroll')); flush();
  const stop = commands.at(-1).requestId;
  message(b, 'activity-request');
  assert.equal(b.dataset.viewerActive, 'false');
  message(a, 'activity-applied', { active: false, requestId: staleStop });
  assert.equal(b.dataset.viewerActive, 'false');
  message(a, 'activity-applied', { active: false, requestId: stop });
  assert.equal(b.dataset.viewerActive, 'true');
  assert.equal(a.dataset.viewerActive, 'false');
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  const hiddenStop = commands.at(-1).requestId;
  message(b, 'activity-request');
  const reloadStop = commands.at(-1).requestId;
  assert.notEqual(hiddenStop, reloadStop);
  message(b, 'activity-applied', { active: false, requestId: hiddenStop });
  message(b, 'activity-applied', { active: false, requestId: reloadStop });
  assert.equal(b.dataset.viewerActive, 'false');
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(b.dataset.viewerActive, 'true');
});

test('managed viewers start paused, acknowledge activity and ignore untrusted commands; standalone stays active', () => {
  const sent = [], changes = [], parent = { postMessage: (message) => sent.push(message) };
  const view = Object.assign(new EventTarget(), {
    parent, document: new EventTarget(), location: { origin: 'http://viewer.test', search: '?activity=managed' },
  });
  const activity = createViewerActivity((active) => changes.push(active), view);
  assert.equal(activity.active, false);
  assert.equal(sent[0].status, 'activity-request');
  const command = (value, requestId, origin = view.location.origin) => {
    const event = new Event('message');
    Object.assign(event, { source: parent, origin, data: { source: 'lz-page', cmd: 'activity', value, requestId } });
    view.dispatchEvent(event);
  };
  command(true, 1, 'http://other.test');
  command('true', 2);
  assert.equal(activity.active, false);
  command(true, 3); command(true, 4); command(false, 5);
  assert.deepEqual(changes, [true, false]);
  assert.deepEqual(sent.at(-1).value, { active: false, requestId: 5 });
  view.document.dispatchEvent(new Event('pointerdown'));
  assert.equal(sent.at(-1).status, 'activity-wanted');
  const probe = new Event('message');
  Object.assign(probe, { source: parent, origin: view.location.origin, data: { source: 'lz-page', cmd: 'activity-probe' } });
  view.dispatchEvent(probe);
  assert.equal(sent.at(-1).status, 'activity-request');
  const beforeRender = sent.length;
  activity.rendered(); activity.rendered();
  assert.equal(sent.length, beforeRender + 1);
  assert.equal(sent.at(-1).status, 'rendered');
  view.parent = view;
  assert.equal(createViewerActivity(() => {}, view).active, true);
  view.parent = parent; view.location.search = '?embed=1';
  assert.equal(createViewerActivity(() => {}, view).active, true);
});

test('ten viewer modules keep at most two frames loaded and restore state after eviction', async () => {
  const queue = [], commands = [], active = new Set();
  let maxLoaded = 0, maxActive = 0, frames;
  const view = Object.assign(new EventTarget(), {
    location: { origin: 'http://viewer.test' }, innerWidth: 1000, innerHeight: 800,
    CustomEvent: class extends Event { constructor(type, options) { super(type); this.detail = options?.detail; } },
    requestAnimationFrame: (fn) => queue.push(fn),
  });
  frames = Array.from({ length: 10 }, (_, index) => {
    let src = index ? '' : `http://viewer.test/viewer?id=${index}`;
    const frame = {
      index, top: index * 1000 + 100, isConnected: true, style: {}, dataset: { src: `http://viewer.test/viewer?id=${index}` },
      get src() { return src; },
      set src(value) {
        src = value;
        if (value === 'about:blank') active.delete(frame);
        else queueMicrotask(() => { if (src !== 'about:blank') activityMessage(view, frame.contentWindow, 'activity-request'); });
        maxLoaded = Math.max(maxLoaded, frames.filter((f) => f.src && f.src !== 'about:blank').length);
      },
      getAttribute() { return src; },
      getBoundingClientRect() { return { top: this.top, bottom: this.top + 400, left: 0, right: 500, width: 500, height: 400 }; },
      contentWindow: { get instance() { return new URL(src || 'about:blank').searchParams.get('instance'); }, postMessage(message) {
        commands.push({ index, ...message });
        queueMicrotask(() => {
          if (!src || src === 'about:blank') return;
          if (message.cmd === 'activity-probe') activityMessage(view, frame.contentWindow, 'activity-request');
          if (message.cmd !== 'activity') return;
          if (message.value) active.add(frame); else active.delete(frame);
          maxActive = Math.max(maxActive, active.size);
          activityMessage(view, frame.contentWindow, 'activity-applied', {
            active: message.value, requestId: message.requestId, state: { camera: `camera-${index}` },
          });
        });
      } },
    };
    return frame;
  });
  const document = Object.assign(new EventTarget(), { defaultView: view, hidden: false, querySelectorAll: () => frames });
  const scheduler = setupViewerScheduler(document);
  scheduler.start();
  const flush = async () => {
    for (let i = 0; i < 4; i++) {
      while (queue.length) queue.shift()();
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  await flush();
  for (const index of [...Array.from({ length: 10 }, (_, i) => i), 0]) {
    frames.forEach((f, i) => { f.top = (i - index) * 1000 + 100; });
    view.dispatchEvent(new Event('scroll'));
    await flush();
    assert.equal(frames[index].dataset.viewerActive, 'true');
  }
  assert.equal(maxLoaded, 2);
  assert.equal(maxActive, 1);
  assert.equal(isCurrentViewerMessage(frames[0], { instance: 'stale-load' }), false);
  assert.ok(commands.some((c) => c.index === 0 && c.value === true && c.state?.camera === 'camera-0'));
});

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

test('manifest indexing skips payload decoding while still rejecting missing referenced files', () => {
  const input = { ...fixture(), format: 'layerzero-model' };
  const zip = buildModelZip(input, new Uint8Array([1, 2, 3]));
  const expected = readBundleZip(zip, 'model').project;
  changeDirectoryEntry(zip, 'model.glb', (view, offset) => view.setUint16(offset + 10, 99, true));
  assert.deepEqual(readBundleZip(zip, 'model', { manifestOnly: true }), { project: expected });
  assert.throws(() => readBundleZip(zip, 'model'), /compression/i);
  const missing = zipSync({ 'settings.json': strToU8(JSON.stringify(input)) });
  assert.throws(() => readBundleZip(missing, 'model', { manifestOnly: true }), /Missing project file: model.glb/);
});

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

test('split ZIPs contain only their scope and recombine without losing materials, cameras, views or pieces', () => {
  const project = fixture(), bytes = new Uint8Array([0, 1, 200, 255]), pieces = new Uint8Array([5, 6]);
  project.model.pieces = 'model.pieces.bin';
  project.model.name = project.animation.views.models[0].name = 'Original.fbx';
  const modelZip = buildModelZip({ ...project, format: 'layerzero-model' }, bytes, pieces);
  const assets = { environment: bytes, backdrop: new Uint8Array([7]), breakup: new Uint8Array([8]) };
  const sceneZip = buildSceneZip({ ...project, format: 'layerzero-scene' }, assets);
  assert.deepEqual(Object.keys(unzipSync(modelZip)).sort(), ['model.glb', 'model.pieces.bin', 'settings.json']);
  assert.deepEqual(Object.keys(unzipSync(sceneZip)).sort(), [...Object.values(projectAssets), 'settings.json'].sort());
  const model = readBundleZip(modelZip, 'model'), scene = readBundleZip(sceneZip, 'scene');
  assert.equal(model.project.lighting, undefined);
  assert.equal(model.project.scene, undefined);
  assert.equal(model.project.assets, undefined);
  assert.equal(scene.project.model, undefined);
  assert.equal(scene.project.materials, undefined);
  assert.equal(scene.project.animation, undefined);
  assert.deepEqual(new Uint8Array(model.model), bytes);
  assert.deepEqual(new Uint8Array(model.pieces), pieces);
  assert.deepEqual(scene.assets, assets);
  assert.deepEqual(combineBundles(model.project, scene.project), validateProject(project));
  assert.deepEqual(readZipSelection(modelZip, 'model').project, model.project);
});

test('scene and model replacements combine independently and wrong ZIP types fail explicitly', () => {
  const original = fixture(), updated = fixture(), bytes = new Uint8Array([1]);
  updated.lighting.lighting.exposure = 1.8;
  updated.scene.current.cameraNear = 0.4;
  updated.animation.views.models[0].views[0].name = 'New view';
  const modelZip = buildModelZip({ ...original, format: 'layerzero-model' }, bytes);
  const sceneZip = buildSceneZip({ ...updated, format: 'layerzero-scene' }, { environment: bytes, backdrop: bytes, breakup: bytes });
  const combined = combineBundles(readBundleZip(modelZip, 'model').project, readBundleZip(sceneZip, 'scene').project);
  assert.equal(combined.lighting.lighting.exposure, 1.8);
  assert.equal(combined.scene.current.cameraNear, 0.4);
  assert.deepEqual(combined.animation, validateProject(original).animation);
  assert.deepEqual(combined.materials, validateProject(original).materials);
  assert.throws(() => readBundleZip(modelZip, 'scene'), /scene\/lighting/);
  assert.throws(() => readZipSelection(sceneZip, 'model'), /model\/animations/);
  const brokenScene = { ...updated, format: 'layerzero-scene', assets: { ...projectAssets, breakup: '../outside.jpg' } };
  assert.throws(() => buildSceneZip(brokenScene, {}), /path/);
});

test('older combined ZIPs can import only one scope even when the other scope files are absent', () => {
  const project = fixture(), bytes = new Uint8Array([1]);
  const manifest = strToU8(JSON.stringify(project));
  const modelOnly = zipSync({ 'settings.json': manifest, 'model.glb': bytes });
  assert.equal(readBundleZip(modelOnly, 'model').project.model.name, 'another.glb');
  assert.throws(() => readBundleZip(modelOnly, 'scene'), /Missing project file/);
  const sceneOnly = zipSync({ 'settings.json': manifest, ...Object.fromEntries(Object.values(projectAssets).map((path) => [path, bytes])) });
  assert.equal(readBundleZip(sceneOnly, 'scene').project.lighting.lighting.dofEnabled, true);
  assert.equal(readBundleZip(sceneOnly, 'scene').model, null);
});

test('Home Page module overrides inherit shared model/scene independently and do not affect other products', () => {
  const model = { name: 'shared-model.zip' }, scene = { name: 'shared-scene.zip' }, override = { name: 'pdu-scene.zip' };
  const records = new Map([['all:model', model], ['all:scene', scene], ['pdu:scene', override]]);
  for (const id of ['hero', 'sts', 'rpp']) assert.deepEqual(resolveModuleBundles(records, id), { model, scene });
  assert.deepEqual(resolveModuleBundles(records, 'pdu'), { model, scene: override });
  records.set('all:scene', { name: 'updated-shared-scene.zip' });
  assert.equal(resolveModuleBundles(records, 'pdu').scene, override);
  assert.equal(resolveModuleBundles(records, 'sts').scene.name, 'updated-shared-scene.zip');
  records.delete('pdu:scene');
  assert.deepEqual(resolveModuleBundles(records, 'pdu'), resolveModuleBundles(records, 'sts'));
});

test('Home Page project URLs stay local and keep assets relative to their own product bundle', () => {
  const url = projectViewerUrl('http://localhost/site/viewer/projects/product/settings.json', 'http://localhost', 'pdu');
  assert.equal(url.pathname, '/site/viewer/projects/product/viewer/index.html');
  assert.equal(url.searchParams.get('project'), 'http://localhost/site/viewer/projects/product/settings.json');
  assert.equal(url.searchParams.get('embed'), '1');
  const runtime = projectViewerUrl(url.searchParams.get('project'), 'http://localhost', 'pdu', 'http://localhost/site/viewer/runtime/index.html');
  assert.equal(runtime.pathname, '/site/viewer/runtime/index.html');
  assert.equal(runtime.searchParams.get('project'), url.searchParams.get('project'));
  assert.throws(() => projectViewerUrl(url.searchParams.get('project'), 'http://localhost', 'pdu', 'https://elsewhere.test/viewer.html'), /website/);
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
