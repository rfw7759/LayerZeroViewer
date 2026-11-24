import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createDefaultLibrary, roughnessBreakupDefaults } from '../material-library.js';
import { getMaterialFinish } from '../pipeline.js';

const { createAppServer } = createRequire(import.meta.url)('../desktop/server.js');

async function start(file) {
  const server = createAppServer(file);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { server, origin, url: origin + '/api/materials' };
}
const stop = (server) => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
const put = (app, document, origin = app.origin) => fetch(app.url, {
  method: 'PUT', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(document),
});

test('saved materials, group rules and shared roughness breakup reload on a different app port', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mesh-materials-'));
  let app;
  try {
    const file = join(directory, 'materials.json');
    app = await start(file);
    assert.equal((await (await fetch(app.url)).json()).materials, null);
    const document = { version: 1, materials: createDefaultLibrary(getMaterialFinish),
      roughnessBreakup: { enabled: true, blend: 0.63, scale: 2.5 } };
    Object.assign(document.materials.find((entry) => entry.name === 'Glass'), {
      color: '#123456', roughness: 0.27, groupName: 'Window_2', useGlobalRoughness: false,
    });
    assert.equal((await put(app, document)).status, 200);
    const previousPort = app.origin;
    const previousServer = app.server;
    app = await start(file);
    assert.notEqual(app.origin, previousPort);
    await stop(previousServer);
    assert.deepEqual(await (await fetch(app.url)).json(), document);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), document);
  } finally {
    if (app?.server.listening) await stop(app.server);
    await rm(directory, { recursive: true });
  }
});

test('invalid and foreign-origin saves preserve the last valid library; corrupt files report failure', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mesh-materials-'));
  let app;
  try {
    const file = join(directory, 'materials.json');
    app = await start(file);
    const document = { version: 1, materials: createDefaultLibrary(getMaterialFinish),
      roughnessBreakup: { ...roughnessBreakupDefaults } };
    assert.equal((await put(app, document)).status, 200);
    const invalid = structuredClone(document);
    invalid.materials[0].opacity = -1;
    assert.equal((await put(app, invalid)).status, 400);
    const invalidBreakup = { ...document, roughnessBreakup: { enabled: true, blend: 2, scale: 1 } };
    assert.equal((await put(app, invalidBreakup)).status, 400);
    assert.equal((await put(app, document, 'http://other.example')).status, 403);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), document);
    await writeFile(file, '{invalid JSON');
    const response = await fetch(app.url);
    assert.equal(response.status, 500);
    assert.match((await response.json()).error, /Material library failed/);
  } finally {
    if (app?.server.listening) await stop(app.server);
    await rm(directory, { recursive: true });
  }
});
