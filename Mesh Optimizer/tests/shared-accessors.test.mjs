import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseGlb, repackGlb } from '../pipeline.js';
import { MeshoptEncoder } from '../vendor/meshopt_encoder.js';
import { MeshoptSimplifier } from '../vendor/meshopt_simplifier.js';
import { MeshoptDecoder } from '../vendor/addons/libs/meshopt_decoder.module.js';

test('repacking primitives sharing vertex accessors preserves each primitive', async () => {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
  const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const first = new Uint32Array([0, 1, 2]);
  const second = new Uint32Array([0, 2, 3]);
  const arrays = [positions, normals, first, second];
  const bin = new Uint8Array(arrays.reduce((sum, a) => sum + a.byteLength, 0));
  let offset = 0;
  const bufferViews = arrays.map((array) => {
    const view = { buffer: 0, byteOffset: offset, byteLength: array.byteLength };
    bin.set(new Uint8Array(array.buffer), offset);
    offset += array.byteLength;
    return view;
  });
  const json = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: bin.length }],
    bufferViews,
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3' },
      { bufferView: 1, componentType: 5126, count: 4, type: 'VEC3' },
      { bufferView: 2, componentType: 5125, count: 3, type: 'SCALAR' },
      { bufferView: 3, componentType: 5125, count: 3, type: 'SCALAR' },
    ],
    meshes: [{ primitives: [
      { attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 },
      { attributes: { POSITION: 0, NORMAL: 1 }, indices: 3, material: 1,
        extensions: { KHR_materials_variants: { mappings: [{ material: 2, variants: [0] }] } } },
    ] }],
    materials: [
      { name: 'Paint', pbrMetallicRoughness: { roughnessFactor: 0.5, metallicFactor: 0 } },
      { name: 'Paint Copy', pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0.5 } },
      { name: 'Paint', pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0.8 } },
      { name: 'Paint', pbrMetallicRoughness: { baseColorTexture: { index: 0 } } },
      { name: 'Paint', pbrMetallicRoughness: { baseColorTexture: { index: 1 } } },
    ],
  };
  const result = await repackGlb({ json, bin }, { ratio: 1 },
    { encoder: MeshoptEncoder, simplifier: MeshoptSimplifier });
  const output = parseGlb(result.glb);
  await MeshoptDecoder.ready;
  const read = (accessorId, Type) => {
    const accessor = output.json.accessors[accessorId];
    const extension = output.json.bufferViews[accessor.bufferView].extensions.EXT_meshopt_compression;
    const bytes = new Uint8Array(extension.count * extension.byteStride);
    const compressed = output.bin.subarray(extension.byteOffset, extension.byteOffset + extension.byteLength);
    MeshoptDecoder.decodeGltfBuffer(bytes, extension.count, extension.byteStride, compressed, extension.mode);
    return Array.from(new Type(bytes.buffer));
  };
  const primitives = output.json.meshes[0].primitives;
  assert.equal(output.json.materials.length, 4);
  assert.equal(output.json.materials[0].name, 'Paint');
  assert.equal(primitives[0].material, 0);
  assert.equal(primitives[1].material, 0);
  assert.equal(primitives[1].extensions.KHR_materials_variants.mappings[0].material, 1);
  assert.equal(result.info.mergedMaterials, 1);
  assert.deepEqual(read(primitives[0].attributes.POSITION, Float32Array), Array.from(positions));
  assert.deepEqual(read(primitives[1].attributes.POSITION, Float32Array), Array.from(positions));
  assert.deepEqual(read(primitives[0].indices, Uint32Array), Array.from(first));
  assert.deepEqual(read(primitives[1].indices, Uint32Array), Array.from(second));
});

test('identical animated materials remain independent and animation pointers follow remapping', async () => {
  const material = { pbrMetallicRoughness: { roughnessFactor: 0.5 } };
  const pointer = (index) => ({
    target: { extensions: { KHR_animation_pointer: { pointer: `/materials/${index}/pbrMetallicRoughness/roughnessFactor` } } },
  });
  const json = {
    asset: { version: '2.0' },
    materials: [material, material, material, material],
    animations: [{ channels: [pointer(2), pointer(3)], samplers: [] }],
  };
  const result = await repackGlb({ json, bin: new Uint8Array() }, {},
    { encoder: MeshoptEncoder, simplifier: MeshoptSimplifier });
  const output = parseGlb(result.glb).json;
  assert.equal(output.materials.length, 3);
  assert.deepEqual(output.animations[0].channels.map((channel) =>
    channel.target.extensions.KHR_animation_pointer.pointer), [
    '/materials/1/pbrMetallicRoughness/roughnessFactor',
    '/materials/2/pbrMetallicRoughness/roughnessFactor',
  ]);
});
