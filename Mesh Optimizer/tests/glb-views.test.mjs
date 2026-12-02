import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseGlb, serializeGlb } from '../pipeline.js';
import { readGlbViews, writeGlbViews } from '../glb-views.js';
import { animationDefaults, cameraDefaults } from '../look-settings.js';

test('GLB re-export replaces saved views and retains original identity, cameras and binary data', () => {
  const json = { asset: { version: '2.0', extras: { authoringTool: 'existing' } },
    nodes: [{ name: 'Door' }], animations: [{ name: 'Native clip', channels: [], samplers: [] }] };
  const binary = new Uint8Array([0, 1, 2, 255]), original = serializeGlb(json, binary);
  const views = { version: 1, models: [{ name: 'original.fbx', views: [{
    name: 'Open', pose: { ...animationDefaults, doors: [{ path: '0', angle: 90, axis: 'y', reverse: false }] },
    hidden: ['0'], camera: { ...cameraDefaults, cameraSaved: true },
  }] }] };
  assert.equal(readGlbViews(original), null);
  const first = writeGlbViews(original, views);
  const changed = structuredClone(views);
  changed.models[0].views[0].pose.doors[0].angle = 130;
  changed.models[0].views[0].camera.cameraFov = 30;
  const second = writeGlbViews(first, changed), parsed = parseGlb(second);
  assert.deepEqual(readGlbViews(second), changed);
  assert.equal(readGlbViews(first).models[0].views[0].pose.doors[0].angle, 90);
  assert.deepEqual(parsed.bin, binary);
  assert.deepEqual(parsed.json.nodes, json.nodes);
  assert.deepEqual(parsed.json.animations, json.animations);
  assert.equal(parsed.json.asset.extras.authoringTool, 'existing');
  changed.models[0].views = [];
  assert.deepEqual(readGlbViews(writeGlbViews(second, changed)), changed);
});

test('malformed embedded views fail explicitly rather than disappearing or replacing another model', () => {
  const invalid = serializeGlb({ asset: { version: '2.0', extras: { layerzeroAnimationViews: { version: 99 } } } }, new Uint8Array());
  assert.throws(() => readGlbViews(invalid), /version/);
  const plain = serializeGlb({ asset: { version: '2.0' } }, new Uint8Array());
  assert.throws(() => writeGlbViews(plain, { version: 1, models: [] }), /exactly one/);
  assert.throws(() => writeGlbViews(plain, { version: 1, models: [{ name: 'a', views: [] }, { name: 'b', views: [] }] }), /exactly one/);
});
