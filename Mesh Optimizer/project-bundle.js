import { validateLighting, validateSceneSettings, validateScenePresets, validateAnimationViews } from './look-settings.js';
import { validateMaterialLibrary } from './material-library.js';
import { zipSync, unzipSync, strToU8, strFromU8 } from './vendor/addons/libs/fflate.module.js';

export const projectAssets = { environment: 'assets/light.hdr', backdrop: 'assets/psych.fbx', breakup: 'assets/breakup.jpg' };

export function projectPath(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(value)
    || value.split('/').some((part) => part === '.' || part === '..')) throw new Error('Invalid project asset path.');
  return value;
}

export function validateProject(input) {
  if (!input || input.format !== 'layerzero-viewer-project' || input.version !== 1) throw new Error('Unsupported viewer project.');
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 80) throw new Error('Project name must be 1-80 characters.');
  if (!input.model || typeof input.model.name !== 'string' || !input.model.name.trim() || input.model.name.length > 256) throw new Error('Project needs a model filename.');
  const views = validateAnimationViews(input.animation?.views);
  if (views.models.length !== 1 || views.models[0].name !== input.model.name) throw new Error('Project views must belong to its model.');
  const current = validateAnimationViews({ version: 1, models: [{ name: input.model.name,
    views: [{ name: 'Current', ...input.animation?.current, camera: null }] }] }).models[0].views[0];
  if (typeof input.preview?.wireframe !== 'boolean') throw new Error('Project needs a wireframe flag.');
  return {
    format: input.format, version: 1, name: input.name.trim(),
    model: { name: input.model.name, file: projectPath(input.model.file),
      pieces: input.model.pieces === null ? null : projectPath(input.model.pieces) },
    assets: Object.fromEntries(Object.keys(projectAssets).map((key) => [key, projectPath(input.assets?.[key])])),
    lighting: validateLighting(input.lighting), materials: validateMaterialLibrary(input.materials),
    scene: { current: validateSceneSettings(input.scene?.current), looks: validateScenePresets(input.scene?.looks) },
    animation: { current: { pose: current.pose, hidden: current.hidden }, views },
    preview: { wireframe: input.preview.wireframe },
  };
}

export function buildProjectZip(input, model, assets, runtime, pieces = null) {
  const project = validateProject(input);
  const files = {
    'settings.json': strToU8(JSON.stringify(project, null, 2)),
    'index.html': strToU8('<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=viewer/index.html?embed=1&amp;project=../settings.json"><title>Viewer project</title><a href="viewer/index.html?embed=1&amp;project=../settings.json">Open viewer</a>'),
  };
  const add = (path, bytes, level = 0) => {
    projectPath(path);
    if (!(bytes instanceof Uint8Array) || !bytes.byteLength) throw new Error(`Missing export file: ${path}`);
    if (Object.hasOwn(files, path)) throw new Error(`Duplicate export file: ${path}`);
    files[path] = [bytes, { level }];
  };
  add(project.model.file, model);
  if (project.model.pieces) add(project.model.pieces, pieces);
  for (const [key, path] of Object.entries(project.assets)) add(path, assets[key]);
  if (!runtime['index.html'] || !runtime['bootstrap.js']) throw new Error('Viewer runtime is incomplete.');
  for (const [path, bytes] of Object.entries(runtime)) add('viewer/' + projectPath(path), bytes, 6);
  return zipSync(files, { level: 6 });
}

export function readProjectZip(bytes) {
  const selectedFiles = (filter) => {
    try {
      return unzipSync(bytes, { filter(entry) {
        if (!filter(entry)) return false;
        if (entry.compression === 0 && entry.size !== entry.originalSize) throw new Error('Invalid stored project file size: ' + entry.name);
        return true;
      } });
    }
    catch (error) {
      if (error instanceof Error) throw error;
      throw new Error('Invalid project ZIP: ' + String(error));
    }
  };
  let manifestFound = false;
  const manifest = selectedFiles((entry) => {
    if (entry.name !== 'settings.json') return false;
    if (manifestFound) throw new Error('Duplicate project file: settings.json');
    manifestFound = true;
    if (entry.originalSize > 1024 * 1024) throw new Error('Project settings exceed 1 MB.');
    return true;
  })['settings.json'];
  if (!manifest) throw new Error('This ZIP has no settings.json. Choose a Mesh Optimizer project export.');
  const project = validateProject(JSON.parse(strFromU8(manifest)));
  const paths = [project.model.file, ...Object.values(project.assets), ...(project.model.pieces ? [project.model.pieces] : [])];
  if (new Set(['settings.json', ...paths]).size !== paths.length + 1) throw new Error('Project files must use distinct paths.');
  let total = 0;
  const found = new Set();
  const files = selectedFiles((entry) => {
    if (!paths.includes(entry.name)) return false;
    if (found.has(entry.name)) throw new Error(`Duplicate project file: ${entry.name}`);
    found.add(entry.name);
    total += entry.originalSize;
    if (total > 512 * 1024 * 1024) throw new Error('Project model and assets exceed 512 MB unpacked.');
    return true;
  });
  for (const path of paths) if (!files[path]?.length) throw new Error(`Missing project file: ${path}`);
  const model = files[project.model.file];
  return { project, model: model.buffer.slice(model.byteOffset, model.byteOffset + model.byteLength),
    pieces: project.model.pieces ? files[project.model.pieces].slice().buffer : null,
    assets: Object.fromEntries(Object.entries(project.assets).map(([key, path]) => [key, files[path]])) };
}
