import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { DataTextureLoader, MeshPhysicalMaterial, ShaderLib } from '../vendor/three.module.js';
import { loadPreviewTexture } from '../preview-assets.js';
import { createRoughnessBreakup } from '../roughness-breakup.js';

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
