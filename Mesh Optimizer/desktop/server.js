// Single-executable entry: serves the embedded Mesh Optimizer app on a local port and opens the
// default browser. Built with Node's Single Executable Application support (see build.ps1).
'use strict';
const http = require('http');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');

// When running as an SEA, files come from the embedded asset bundle; when run with plain
// `node server.js`, fall back to reading the parent folder from disk (handy for development).
let getAsset;
try {
  const sea = require('node:sea');
  if (sea.isSea()) getAsset = (name) => Buffer.from(sea.getAsset(name));
} catch { /* not an SEA build */ }
if (!getAsset) {
  getAsset = (name) => fs.readFileSync(path.join(__dirname, '..', name));
}
const defaultMaterialsPath = path.join(require('node:sea').isSea() ? path.dirname(process.execPath) : __dirname, 'materials.json');
const materialSchema = import('data:text/javascript;base64,' + getAsset('material-library.js').toString('base64'));
const lookSchema = import('data:text/javascript;base64,' + getAsset('look-settings.js').toString('base64'));

const MIME = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  md: 'text/plain; charset=utf-8', json: 'application/json', bin: 'application/octet-stream', glb: 'model/gltf-binary',
  hdr: 'application/octet-stream', fbx: 'application/octet-stream', jpg: 'image/jpeg',
};
const FILES = [
  'index.html', 'styles.css', 'main.js', 'fbx-import.js', 'group-materials.js', 'material-library.js', 'worker.js', 'pipeline.js',
  'look-settings.js', 'scene-preview.js', 'animation-model.js', 'animation-preview.js', 'soft-shadows.js', 'dof-preview.js', 'ao-preview.js', 'preview-assets.js', 'roughness-breakup.js',
  'bootstrap.js', 'project-bundle.js', 'viewer-overrides.js', 'viewer-activity.js', 'glb-views.js', 'assets/psych.fbx', 'assets/breakup.jpg',
  'vendor/three.module.js', 'vendor/meshopt_encoder.js', 'vendor/meshopt_simplifier.js',
  'vendor/addons/controls/OrbitControls.js', 'vendor/addons/loaders/GLTFLoader.js',
  'vendor/addons/libs/meshopt_decoder.module.js', 'vendor/addons/loaders/RGBELoader.js', 'assets/light.hdr',
  'vendor/addons/utils/BufferGeometryUtils.js',
  'vendor/addons/loaders/FBXLoader.js', 'vendor/addons/exporters/GLTFExporter.js',
  'vendor/addons/libs/fflate.module.js', 'vendor/addons/curves/NURBSCurve.js',
  'vendor/addons/curves/NURBSUtils.js', 'vendor/addons/utils/TextureUtils.js',
  'vendor/addons/postprocessing/EffectComposer.js', 'vendor/addons/postprocessing/RenderPass.js',
  'vendor/addons/postprocessing/SSAOPass.js', 'vendor/addons/postprocessing/OutputPass.js',
  'vendor/addons/postprocessing/Pass.js', 'vendor/addons/postprocessing/ShaderPass.js',
  'vendor/addons/postprocessing/MaskPass.js', 'vendor/addons/shaders/SSAOShader.js',
  'vendor/addons/shaders/CopyShader.js', 'vendor/addons/shaders/OutputShader.js',
  'vendor/addons/math/SimplexNoise.js',
  'vendor/addons/shaders/FXAAShader.js',
];

async function previewAsset(name, assetsDirectory) {
  const filename = path.basename(name);
  const sources = assetsDirectory ? [{ file: path.join(assetsDirectory, filename), source: 'configured assets folder' }]
    : require('node:sea').isSea() ? [
    { file: path.join(path.dirname(process.execPath), 'assets', filename), source: 'assets beside executable' },
    { file: path.join(path.dirname(process.execPath), '..', 'assets', filename), source: 'Mesh Optimizer assets folder' },
  ] : [{ file: path.join(__dirname, '..', 'assets', filename), source: 'Mesh Optimizer assets folder' }];
  for (const { file, source } of sources) {
    try { return { body: await fs.promises.readFile(file), source }; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return { body: getAsset(name), source: 'embedded asset' };
}

async function serveDocument(req, res, filePath, label, validate, empty) {
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    const host = `127.0.0.1:${req.socket.localPort}`;
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== `http://${host}`)) {
      send(403, { error: label + ' requests must come from this app.' }); return;
    }
    let temporary;
    try {
      if (req.method === 'GET') {
        let text;
        try { text = await fs.promises.readFile(filePath, 'utf8'); }
        catch (error) {
          if (error.code !== 'ENOENT') throw error;
          send(200, empty); return;
        }
        send(200, validate(JSON.parse(text))); return;
      }
      if (req.method !== 'PUT') { send(405, { error: 'Use GET or PUT.' }); return; }
      if (req.headers.origin !== `http://${host}` || req.headers['content-type']?.split(';')[0] !== 'application/json') {
        send(403, { error: 'Saving requires a same-origin JSON request.' }); return;
      }
      if (Number(req.headers['content-length']) > 131072) {
        req.resume();
        send(413, { error: label + ' exceeds 128 KB.' }); return;
      }
      const chunks = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 131072) { send(413, { error: label + ' exceeds 128 KB.' }); return; }
        chunks.push(chunk);
      }
      let library;
      try { library = validate(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (error) { send(400, { error: error.message }); return; }
      temporary = filePath + '.' + randomUUID() + '.tmp';
      await fs.promises.writeFile(temporary, JSON.stringify(library, null, 2) + '\n', { flag: 'wx' });
      await fs.promises.rename(temporary, filePath);
      temporary = null;
      send(200, { saved: true }); return;
    } catch (error) {
      console.error(label + ' error:', error);
      send(500, { error: label + ' failed: ' + error.message });
    } finally {
      if (temporary) {
        try { await fs.promises.unlink(temporary); }
        catch (error) { console.error('Could not clean ' + label + ' temporary file:', error); }
      }
    }
}

function createAppServer(materialsPath = defaultMaterialsPath, assetsDirectory) {
  const directory = path.dirname(materialsPath);
  return http.createServer(async (req, res) => {
    if (req.url === '/api/runtime') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(FILES.filter((name) => !name.startsWith('assets/'))));
      return;
    }
    if (req.url === '/api/materials') {
      const { validateMaterialLibrary } = await materialSchema;
      await serveDocument(req, res, materialsPath, 'Material library', validateMaterialLibrary, { version: 1, materials: null });
      return;
    }
    if (req.url === '/api/views') {
      const { validateAnimationViews } = await lookSchema;
      await serveDocument(req, res, path.join(directory, 'animation-views.json'), 'Animation views', validateAnimationViews,
        { version: 1, models: [] });
      return;
    }
    if (req.url === '/api/lighting' || req.url === '/api/scene') {
      const { validateLighting, validateScenePresets } = await lookSchema;
      const lighting = req.url === '/api/lighting';
      await serveDocument(req, res, path.join(directory, lighting ? 'lighting.json' : 'scene-presets.json'),
        lighting ? 'Lighting' : 'Scene looks', lighting ? validateLighting : validateScenePresets,
        lighting ? { version: 1, lighting: null } : { version: 1, selected: null, presets: [] });
      return;
    }
    let name = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
    if (!FILES.includes(name)) { res.writeHead(404); res.end('not found'); return; }
    try {
      const { body, source } = name === 'assets/breakup.jpg' || name === 'assets/light.hdr' || name === 'assets/psych.fbx'
        ? await previewAsset(name, assetsDirectory) : { body: getAsset(name) };
      res.writeHead(200, { 'Content-Type': MIME[name.split('.').pop()] || 'application/octet-stream', 'Cache-Control': 'no-store',
        ...(source ? { 'X-Preview-Asset-Source': source } : {}) });
      res.end(body);
    } catch (e) { res.writeHead(500); res.end(String(e)); }
  });
}

if (require.main === module || require('node:sea').isSea()) {
  const server = createAppServer();
  server.listen(0, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${server.address().port}/`;
    console.log(`Mesh Optimizer running at ${url}`);
    console.log('Close this window to stop it.');
    if (process.platform === 'win32') execFile('cmd.exe', ['/c', 'start', '', url]);
    else if (process.platform === 'darwin') execFile('open', [url]);
    else execFile('xdg-open', [url]);
  });
}
module.exports = { createAppServer };
