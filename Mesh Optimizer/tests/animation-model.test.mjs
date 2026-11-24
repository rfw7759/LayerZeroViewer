import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../vendor/three.module.js';
import { createModelAnimation, sectionRemoves, interpolateSection, interpolateCamera } from '../animation-model.js';
import { animationDefaults, cameraDefaults } from '../look-settings.js';

function fixture() {
  const root = new THREE.Group(), model = new THREE.Group(), panels = new THREE.Group(), door = new THREE.Group();
  root.add(model); model.add(panels); panels.add(door); panels.name = 'Panels'; door.name = 'Left';
  model.position.set(1, 2, 3); model.rotation.set(0.1, 0.3, 0.2); model.scale.set(1.4, 0.8, 1.2);
  door.position.set(-1, 0, 0); door.rotation.z = 0.15; door.scale.set(2, 1, 0.5);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 0.1), new THREE.MeshStandardMaterial());
  mesh.position.x = 0.5; door.add(mesh);
  const body = new THREE.Group(); body.name = 'Rear'; model.add(body); body.position.z = 1;
  const rear = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 0.2), mesh.material); body.add(rear);
  root.updateMatrixWorld(true);
  const uniforms = { uExplode: { value: 0 }, uExplodeMask: { value: new THREE.Vector3() } };
  const animation = createModelAnimation(root, uniforms); animation.setModel(model);
  return { root, model, panels, door, mesh, body, rear, animation, uniforms };
}
const close = (actual, expected) => actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-8, `${value} != ${expected[i]}`));

test('panel rotation uses the imported local pivot without shearing nonuniform scales and resets exactly', () => {
  const { animation, door, mesh } = fixture();
  const original = door.matrix.clone(), geometry = mesh.geometry.attributes.position.array.slice();
  const quaternion = door.quaternion.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2));
  const expected = new THREE.Matrix4().compose(door.position, quaternion, door.scale);
  const pose = animation.pose; pose.doors[0].angle = 90; animation.apply(pose);
  close(door.matrix.elements, expected.elements);
  assert.equal(door.matrixAutoUpdate, false);
  animation.apply({ ...pose, doors: pose.doors.map((door) => ({ ...door, angle: 0 })) });
  close(door.matrix.elements, original.elements);
  assert.equal(door.matrixAutoUpdate, true);
  assert.deepEqual(mesh.geometry.attributes.position.array, geometry);
});

test('world-space axis explode does not double-offset nested meshes and restores assembly transforms', () => {
  const { root, model, mesh, animation } = fixture();
  const group = new THREE.Group(), nested = new THREE.Mesh(mesh.geometry, mesh.material);
  group.position.set(0.2, 0.3, 0.4); nested.position.set(0.3, 0.2, 0.1); mesh.add(group); group.add(nested);
  root.updateMatrixWorld(true); animation.setModel(model);
  const bounds = animation.getBounds().clone(), center = bounds.getCenter(new THREE.Vector3());
  const original = new Map([mesh, nested].map((object) => [object, object.matrixWorld.clone()]));
  const positions = new Map([mesh, nested].map((object) => [object, new THREE.Box3().setFromObject(object).getCenter(new THREE.Vector3())]));
  // Each part's explode vector uses its own geometry bounds, not descendant bounds.
  positions.set(mesh, mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld).getCenter(new THREE.Vector3()));
  animation.apply({ ...animation.pose, explode: 1, explodeDir: 'x' });
  for (const object of [mesh, nested]) {
    const expected = original.get(object).clone();
    expected.elements[12] += positions.get(object).x - center.x;
    close(object.matrixWorld.elements, expected.elements);
  }
  animation.apply(animationDefaults);
  for (const object of [mesh, nested]) close(object.matrixWorld.elements, original.get(object).elements);
});

test('assembly line-up changes bounds and reset preserves manual hidden branches even without staging', () => {
  const { animation, panels } = fixture();
  const original = animation.getBounds().clone();
  animation.toggleVisibility(panels);
  assert.equal(panels.visible, false);
  const hidden = animation.hidden();
  animation.apply({ ...animation.pose, bdRow: 1, bdRowFan: 30, breakdown: 1 });
  assert.equal(panels.visible, false);
  animation.apply(animationDefaults);
  assert.deepEqual(animation.hidden(), hidden);
  animation.setHidden([]);
  assert.equal(panels.visible, true);
  assert.ok(animation.getBounds().equals(original));
  animation.apply({ ...animation.pose, bdRow: 1, bdRowFan: 30 });
  assert.ok(!animation.getBounds().equals(original));
  animation.setHidden(['0']);
  assert.ok(animation.getBounds().isEmpty());
});

test('whole-piece sections honor center, any, fully, flipped side and equality', () => {
  const bounds = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(10, 10, 10));
  const box = new THREE.Box3(new THREE.Vector3(4, 0, 0), new THREE.Vector3(6, 1, 1));
  for (const flip of [false, true]) for (const [mode, expected] of [['center', false], ['any', true], ['all', false]]) {
    assert.equal(sectionRemoves(box, bounds, { ...animationDefaults, section: true, secAxis: 'x', secPos: 0.5, secFlip: flip, secMode: mode }), expected);
  }
  const { animation, mesh } = fixture();
  animation.toggleVisibility(mesh);
  animation.apply({ ...animation.pose, section: true, secAxis: 'x', secPos: 0 });
  animation.apply(animationDefaults);
  assert.equal(mesh.visible, false);
});

test('skinned assemblies carry sibling skeletons together during breakdown', () => {
  const root = new THREE.Group(), model = new THREE.Group(), bone = new THREE.Bone();
  root.add(model); model.add(bone);
  const geometry = new THREE.BoxGeometry(1, 2, 1), count = geometry.attributes.position.count;
  const indices = new Uint16Array(count * 4), weights = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) weights[i * 4] = 1;
  geometry.setAttribute('skinIndex', new THREE.BufferAttribute(indices, 4));
  geometry.setAttribute('skinWeight', new THREE.BufferAttribute(weights, 4));
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial());
  model.add(mesh); mesh.bind(new THREE.Skeleton([bone])); root.updateMatrixWorld(true);
  const relative = new THREE.Matrix4().copy(mesh.matrixWorld).invert().multiply(bone.matrixWorld);
  const animation = createModelAnimation(root, { uExplode: { value: 0 }, uExplodeMask: { value: new THREE.Vector3() } });
  animation.setModel(model);
  animation.apply({ ...animation.pose, bdLift: 1, explode: 1 });
  close(new THREE.Matrix4().copy(mesh.matrixWorld).invert().multiply(bone.matrixWorld).elements, relative.elements);
  assert.equal(animation.assemblyCount, 1);
  assert.ok(mesh.matrixWorld.elements[13] > 0);
});

test('section transitions sweep fully out before switching axes; camera transitions orbit instead of passing through the target', () => {
  const from = { ...animationDefaults, section: true, secAxis: 'x', secPos: 0.2 };
  const to = { ...from, secAxis: 'y', secPos: 0.4 }, pose = {};
  interpolateSection(from, to, 0.5, pose);
  assert.equal(pose.secAxis, 'y'); assert.equal(pose.secPos, 1);
  interpolateSection(from, { ...from, section: false }, 1, pose);
  assert.equal(pose.section, false);
  const camera0 = { ...cameraDefaults, cameraSaved: true, cameraX: 0, cameraY: 0, cameraZ: 5 };
  const camera1 = { ...camera0, cameraZ: -5, cameraNear: 0.2, cameraFar: 300 };
  const middle = interpolateCamera(camera0, camera1, 0.5);
  assert.ok(Math.abs(Math.hypot(middle.cameraX, middle.cameraY, middle.cameraZ) - 5) < 1e-8);
  assert.equal(middle.cameraAutoClip, false);
  assert.ok(middle.cameraFar > middle.cameraNear);
  assert.deepEqual(interpolateCamera(camera0, camera1, 1), camera1);
});
