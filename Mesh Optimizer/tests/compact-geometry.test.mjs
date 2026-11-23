import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseGlb, repackGlb } from '../pipeline.js';
import { MeshoptEncoder } from '../vendor/meshopt_encoder.js';
import { MeshoptSimplifier } from '../vendor/meshopt_simplifier.js';
import { MeshoptDecoder } from '../vendor/addons/libs/meshopt_decoder.module.js';

function fixture() {
  const positions = new Float32Array([10, 20, 30, 11.234, 21, 30.2, 10.321, 20.25, 30.4]);
  const normals = new Float32Array([0, 0, 1, 0.6, 0, 0.8, 0, 0.8, 0.6]);
  const indices = new Uint32Array([0, 1, 2]);
  const arrays = [positions, normals, indices];
  const bin = new Uint8Array(arrays.reduce((sum, a) => sum + a.byteLength, 0));
  let offset = 0;
  const views = arrays.map((array) => {
    const view = { buffer: 0, byteOffset: offset, byteLength: array.byteLength };
    bin.set(new Uint8Array(array.buffer), offset);
    offset += array.byteLength;
    return view;
  });
  return {
    positions, normals, bin,
    json: {
      asset: { version: '2.0' },
      nodes: [{ name: 'AnimatedPart', mesh: 0, translation: [100, 200, 300], children: [1] },
        { name: 'ExistingChild', translation: [1, 2, 3] }],
      animations: [{ name: 'move', channels: [{ target: { node: 0, path: 'translation' } }], samplers: [] }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2 }] }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
        { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
        { bufferView: 2, componentType: 5125, count: 3, type: 'SCALAR' },
      ],
      bufferViews: views, buffers: [{ byteLength: bin.length }],
    },
  };
}

const codecs = { encoder: MeshoptEncoder, simplifier: MeshoptSimplifier };
async function decode(doc, accessorId, Type) {
  await MeshoptDecoder.ready;
  const accessor = doc.json.accessors[accessorId];
  const ext = doc.json.bufferViews[accessor.bufferView].extensions.EXT_meshopt_compression;
  const bytes = new Uint8Array(ext.count * ext.byteStride);
  MeshoptDecoder.decodeGltfBuffer(bytes, ext.count, ext.byteStride,
    doc.bin.subarray(ext.byteOffset, ext.byteOffset + ext.byteLength), ext.mode, ext.filter);
  return new Type(bytes.buffer);
}

test('compact geometry preserves transforms and triangles with bounded position and normal rounding', async () => {
  const source = fixture();
  const { glb, outStats } = await repackGlb(source, { ratio: 1, compactGeometry: true }, codecs);
  const doc = parseGlb(glb);
  const primitive = doc.json.meshes[0].primitives[0];
  const originalNode = doc.json.nodes[0];
  assert.deepEqual(originalNode.translation, source.json.nodes[0].translation);
  assert.deepEqual(originalNode.children.slice(0, 1), [1]);
  assert.deepEqual(doc.json.nodes[1], source.json.nodes[1]);
  assert.deepEqual(doc.json.animations, source.json.animations);
  const geometryNode = doc.json.nodes[originalNode.children[1]];
  assert.equal(geometryNode.mesh, 0);
  const positions = await decode(doc, primitive.attributes.POSITION, Uint16Array);
  const normals = await decode(doc, primitive.attributes.NORMAL, Int8Array);
  for (let v = 0; v < 3; v++) {
    for (let k = 0; k < 3; k++) {
      const restored = positions[v * 4 + k] * geometryNode.scale[k] + geometryNode.translation[k];
      assert.ok(Math.abs(restored - source.positions[v * 3 + k]) <= geometryNode.scale[k] * 0.501);
    }
    const restored = Array.from(normals.subarray(v * 4, v * 4 + 3));
    const length = Math.hypot(...restored);
    const dot = restored.reduce((sum, value, k) => sum + value / length * source.normals[v * 3 + k], 0);
    assert.ok(dot > Math.cos(Math.PI / 180), 'normal changed by more than one degree');
  }
  assert.equal(doc.json.accessors[primitive.attributes.NORMAL].type, 'VEC3');
  assert.deepEqual(Array.from(await decode(doc, primitive.indices, Uint32Array)), [0, 1, 2]);
  assert.equal(outStats.tris, 1);
});

test('compact packing leaves skinned and morph-target position accessors in float format', async () => {
  for (const kind of ['skin', 'morph']) {
    const source = fixture();
    if (kind === 'skin') {
      source.json.nodes[0].skin = 0;
      source.json.skins = [{ joints: [1] }];
    } else {
      source.json.meshes[0].primitives[0].targets = [{ POSITION: 0 }];
    }
    const { glb } = await repackGlb(source, { ratio: 1, compactGeometry: true }, codecs);
    const doc = parseGlb(glb);
    const primitive = doc.json.meshes[0].primitives[0];
    assert.equal(doc.json.nodes.length, 2);
    assert.equal(doc.json.nodes[0].mesh, 0);
    assert.equal(doc.json.accessors[primitive.attributes.POSITION].componentType, 5126);
    assert.deepEqual(Array.from(await decode(doc, primitive.attributes.POSITION, Float32Array)),
      Array.from(source.positions));
  }
});
