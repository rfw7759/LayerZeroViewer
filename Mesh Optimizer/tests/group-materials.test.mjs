import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGroupPalette, applyPalette, paletteGlb, applyMaterialLibrary } from '../group-materials.js';
import { createDefaultLibrary, libraryBindings, validateMaterialLibrary, roughnessBreakupDefaults } from '../material-library.js';
import { getMaterialFinish, parseGlb, repackGlb } from '../pipeline.js';
import { MeshoptEncoder } from '../vendor/meshopt_encoder.js';
import { MeshoptSimplifier } from '../vendor/meshopt_simplifier.js';

test('deep mesh groups share numeric-suffix names without inheriting assembly materials', () => {
  const json = {
    nodes: [
      { name: 'Assembly', children: [1, 3, 5, 7] },
      { name: 'Blue', children: [2] },
      { name: 'MeshA', mesh: 0 },
      { name: 'Blue_2', children: [4] },
      { name: 'MeshB', mesh: 0 },
      { name: 'Outer', children: [6] },
      { name: 'Red_2_1', children: [8] },
      { name: 'Empty' },
      { name: 'MeshC', mesh: 0 },
      { name: 'LooseMesh', mesh: 0 },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, COLOR_0: 1 }, material: 6 }] }],
  };
  const palette = createGroupPalette(json);
  assert.deepEqual(palette.map((entry) => entry.name), ['Blue', 'Red', 'Ungrouped']);
  const materialFor = (index) => json.meshes[json.nodes[index].mesh].primitives[0].material;
  assert.equal(materialFor(2), materialFor(4));
  assert.notEqual(materialFor(2), materialFor(8));
  assert.equal(materialFor(9), 2);
  assert.equal(json.meshes[0].primitives[0].attributes.COLOR_0, undefined);
  assert.equal(json.materials[0].pbrMetallicRoughness.baseColorTexture, undefined);
  assert.notEqual(json.nodes[2].mesh, json.nodes[8].mesh);
});

test('palette edits survive GLB rewriting without changing binary geometry or group identity', async () => {
  const json = { asset: { version: '2.0' }, nodes: [
    { name: 'PartA', children: [1] }, { mesh: 0 },
    { name: 'PartB', children: [3] }, { mesh: 0 },
  ], meshes: [{ primitives: [] }],
  accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'SCALAR' }],
  bufferViews: [{ buffer: 0, byteLength: 12 }],
  buffers: [{ byteLength: 12 }] };
  const palette = createGroupPalette(json);
  applyPalette(json, palette);
  const bin = new Uint8Array(new Float32Array([0.25, 0.5, 0.75]).buffer);
  const { glb } = await repackGlb({ json, bin }, {},
    { encoder: MeshoptEncoder, simplifier: MeshoptSimplifier });
  assert.equal(parseGlb(glb).json.materials.length, 2);
  Object.assign(palette[0], { color: '#ff0000', opacity: 0.4, roughness: 0.2,
    metalness: 0.8, transmission: 0.6, clearcoat: 0.9 });
  const result = parseGlb(paletteGlb(glb, palette));
  const material = result.json.materials[0];
  assert.deepEqual(material.pbrMetallicRoughness.baseColorFactor, [1, 0, 0, 0.4]);
  assert.equal(material.alphaMode, 'BLEND');
  assert.equal(material.pbrMetallicRoughness.roughnessFactor, 0.2);
  assert.equal(material.pbrMetallicRoughness.metallicFactor, 0.8);
  assert.equal(material.extensions.KHR_materials_transmission.transmissionFactor, 0.6);
  assert.equal(material.extensions.KHR_materials_clearcoat.clearcoatFactor, 0.9);
  assert.equal(result.json.materials[1].pbrMetallicRoughness.roughnessFactor, 0.5);
  assert.deepEqual(result.bin, parseGlb(glb).bin);
  assert.deepEqual(result.json.nodes, parseGlb(glb).json.nodes);
  const withBreakup = paletteGlb(glb, palette);
  palette[0].useGlobalRoughness = false;
  assert.deepEqual(new Uint8Array(paletteGlb(glb, palette)), new Uint8Array(withBreakup));
});

test('named finishes reach assigned GLB materials instead of sharing neutral plastic settings', () => {
  const json = {
    nodes: [
      { name: 'PowderCoated_2', children: [1] }, { mesh: 0 },
      { name: 'Steel', children: [3] }, { mesh: 0 },
      { name: 'Copper_2', children: [5] }, { mesh: 0 },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  };
  createGroupPalette(json);
  const finishes = json.nodes.filter((node) => node.mesh !== undefined).map((node) =>
    json.materials[json.meshes[node.mesh].primitives[0].material].pbrMetallicRoughness);
  const [paint, steel, copper] = finishes;
  assert.equal(paint.metallicFactor, 0);
  assert.ok(steel.metallicFactor > 0.8);
  assert.ok(copper.metallicFactor > 0.8);
  assert.ok(paint.baseColorFactor[0] < steel.baseColorFactor[0]);
  assert.ok(copper.baseColorFactor[0] > copper.baseColorFactor[2]);
  assert.notDeepEqual(steel.baseColorFactor, copper.baseColorFactor);
  assert.ok(paint.roughnessFactor > copper.roughnessFactor);
});

test('library assignments honor deepest groups, numeric suffixes and Default fallback', () => {
  const palette = createDefaultLibrary(getMaterialFinish);
  const json = { nodes: [
    { name: 'Blue', children: [1, 2] }, { mesh: 0 },
    { name: 'Steel_2', children: [3] }, { mesh: 0 },
    { name: 'Blue_2', children: [5] }, { mesh: 0 },
    { name: 'Unknown', children: [7] }, { mesh: 0 },
    { name: 'PowderCoated', children: [9] }, { mesh: 0 },
  ], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }] };
  createGroupPalette(json, palette);
  const nameFor = (node) => json.materials[json.meshes[json.nodes[node].mesh].primitives[0].material].name;
  assert.deepEqual([1, 3, 5, 7, 9].map(nameFor), ['Blue', 'Steel', 'Blue', 'Default', 'PowerCoat']);
  assert.equal(json.nodes[5].extras.materialGroup, 'Blue');
});

test('reassignment clones shared meshes and retains compact-parent group identity', () => {
  const palette = createDefaultLibrary(getMaterialFinish);
  const json = { nodes: [
    { name: 'Part', extras: { materialGroup: 'Blue' }, children: [1] },
    { name: 'Part_geometry', mesh: 0 },
    { name: 'Steel', children: [3] }, { mesh: 0 },
  ], materials: [{ name: 'Imported' }], meshes: [
    { primitives: [{ attributes: { POSITION: 0, COLOR_0: 1 }, material: 0 }] },
  ] };
  applyMaterialLibrary(json, palette, { Blue: 'Glass' });
  const materialFor = (node) => json.materials[json.meshes[json.nodes[node].mesh].primitives[0].material];
  assert.equal(materialFor(1).name, 'Glass');
  assert.equal(materialFor(3).name, 'Imported');
  assert.notEqual(json.nodes[1].mesh, json.nodes[3].mesh);
  assert.equal(json.meshes[json.nodes[1].mesh].primitives[0].attributes.COLOR_0, undefined);
  assert.equal(json.meshes[json.nodes[3].mesh].primitives[0].attributes.COLOR_0, 1);
  assert.equal(json.nodes[1].extras.materialGroup, 'Blue');
});

test('deleting a library material reassigns its groups to Default without changing GLB binary', async () => {
  const palette = createDefaultLibrary(getMaterialFinish);
  const json = { asset: { version: '2.0' }, nodes: [
    { name: 'Blue_2', children: [1] }, { mesh: 0 },
  ], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
  bufferViews: [{ buffer: 0, byteLength: 36 }], buffers: [{ byteLength: 36 }] };
  createGroupPalette(json, palette);
  const { glb } = await repackGlb({ json, bin: new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer) }, { ratio: 1 },
    { encoder: MeshoptEncoder, simplifier: MeshoptSimplifier });
  const remaining = palette.filter((entry) => entry.name !== 'Blue');
  const output = parseGlb(paletteGlb(glb, remaining, { ...libraryBindings(remaining), Blue: 'Default' }, true));
  assert.equal(output.json.materials.some((material) => material.name === 'Blue'), false);
  const primitive = output.json.meshes[output.json.nodes[1].mesh].primitives[0];
  assert.equal(output.json.materials[primitive.material].name, 'Default');
  assert.deepEqual(output.bin, parseGlb(glb).bin);
  assert.equal(output.json.nodes[1].extras.materialGroup, 'Blue');
});

test('saved libraries reject ambiguous group rules, invalid controls and missing fallback', () => {
  const palette = createDefaultLibrary(getMaterialFinish);
  const document = { version: 1, materials: palette };
  assert.deepEqual(validateMaterialLibrary(JSON.parse(JSON.stringify(document))), { ...document, roughnessBreakup: roughnessBreakupDefaults });
  palette.find((entry) => entry.name === 'Glass').groupName = 'Blue_2';
  assert.throws(() => validateMaterialLibrary(document), /assigned more than once/);
  palette.find((entry) => entry.name === 'Glass').groupName = 'Glass';
  palette[0].roughness = 2;
  assert.throws(() => validateMaterialLibrary(document), /roughness/);
  palette[0].roughness = 0.5;
  assert.throws(() => validateMaterialLibrary({ version: 1, materials: palette.filter((entry) => entry.name !== 'Default') }), /fallback/);
});

test('legacy libraries keep roughness breakup off and malformed shared breakup settings fail validation', () => {
  const document = { version: 1, materials: createDefaultLibrary(getMaterialFinish) };
  assert.equal(validateMaterialLibrary(document).roughnessBreakup.enabled, false);
  assert.deepEqual(validateMaterialLibrary(document).materials, document.materials);
  for (const invalid of [
    null, [], { enabled: 'true' }, { blend: -0.01 }, { blend: 1.01 }, { blend: NaN },
    { scale: 0 }, { scale: 51 }, { scale: Infinity },
  ]) assert.throws(() => validateMaterialLibrary({ ...document, roughnessBreakup: invalid }), /Roughness breakup/);
});

test('per-material roughness participation defaults on for legacy libraries and rejects non-booleans', () => {
  const materials = createDefaultLibrary(getMaterialFinish);
  for (const entry of materials) delete entry.useGlobalRoughness;
  const document = { version: 1, materials };
  assert.ok(validateMaterialLibrary(document).materials.every((entry) => entry.useGlobalRoughness));
  materials[0].useGlobalRoughness = false;
  assert.equal(validateMaterialLibrary(document).materials[0].useGlobalRoughness, false);
  for (const invalid of [null, 0, 'false']) {
    materials[0].useGlobalRoughness = invalid;
    assert.throws(() => validateMaterialLibrary(document), /useGlobalRoughness/);
  }
});
