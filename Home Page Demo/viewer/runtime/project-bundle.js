import { validateLighting, validateSceneSettings, validateScenePresets, validateAnimationViews } from './look-settings.js';
import { validateMaterialLibrary } from './material-library.js';
import { zipSync, unzipSync, strToU8, strFromU8 } from './vendor/addons/libs/fflate.module.js';

export const projectAssets = { environment: 'assets/light.hdr', backdrop: 'assets/psych.fbx', breakup: 'assets/breakup.jpg' };

function bundleName(input) {
  if (!input || input.version !== 1) throw new Error('Unsupported bundle version.');
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 80) throw new Error('Project name must be 1-80 characters.');
  return input.name.trim();
}

export function validateModelBundle(input) {
  const name = bundleName(input);
  if (input.format !== 'layerzero-model') throw new Error('Choose a model/animations ZIP.');
  if (!input.model || typeof input.model.name !== 'string' || !input.model.name.trim() || input.model.name.length > 256) throw new Error('Project needs a model filename.');
  const views = validateAnimationViews(input.animation?.views);
  if (views.models.length !== 1 || views.models[0].name !== input.model.name) throw new Error('Project views must belong to its model.');
  const current = validateAnimationViews({ version: 1, models: [{ name: input.model.name,
    views: [{ name: 'Current', ...input.animation?.current, camera: null }] }] }).models[0].views[0];
  if (typeof input.preview?.wireframe !== 'boolean') throw new Error('Project needs a wireframe flag.');
  return { format: input.format, version: 1, name,
    model: { name: input.model.name, file: projectPath(input.model.file),
      pieces: input.model.pieces === null ? null : projectPath(input.model.pieces) },
    materials: validateMaterialLibrary(input.materials),
    animation: { current: { pose: current.pose, hidden: current.hidden }, views },
    preview: { wireframe: input.preview.wireframe } };
}

export function validateSceneBundle(input) {
  const name = bundleName(input);
  if (input.format !== 'layerzero-scene') throw new Error('Choose a scene/lighting ZIP.');
  return { format: input.format, version: 1, name,
    assets: Object.fromEntries(Object.keys(projectAssets).map((key) => [key, projectPath(input.assets?.[key])])),
    lighting: validateLighting(input.lighting),
    scene: { current: validateSceneSettings(input.scene?.current), looks: validateScenePresets(input.scene?.looks) } };
}

export function combineBundles(model, scene) {
  return validateProject({ ...validateSceneBundle(scene), ...validateModelBundle(model),
    format: 'layerzero-viewer-project' });
}

export function projectPath(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(value)
    || value.split('/').some((part) => part === '.' || part === '..')) throw new Error('Invalid project asset path.');
  return value;
}

export function validateProject(input) {
  if (!input || input.format !== 'layerzero-viewer-project' || input.version !== 1) throw new Error('Unsupported viewer project.');
  return {
    ...validateSceneBundle({ ...input, format: 'layerzero-scene' }),
    ...validateModelBundle({ ...input, format: 'layerzero-model' }),
    format: input.format,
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

function buildBundleZip(manifest, entries) {
  const files = { 'settings.json': strToU8(JSON.stringify(manifest, null, 2)) };
  for (const [path, bytes] of entries) {
    projectPath(path);
    if (Object.hasOwn(files, path)) throw new Error(`Duplicate export file: ${path}`);
    if (!(bytes instanceof Uint8Array) || !bytes.byteLength) throw new Error(`Missing export file: ${path}`);
    files[path] = [bytes, { level: 0 }];
  }
  return zipSync(files, { level: 6 });
}

export function buildModelZip(input, model, pieces = null) {
  const manifest = validateModelBundle(input);
  return buildBundleZip(manifest, [[manifest.model.file, model],
    ...(manifest.model.pieces ? [[manifest.model.pieces, pieces]] : [])]);
}

export function buildSceneZip(input, assets) {
  const manifest = validateSceneBundle(input);
  return buildBundleZip(manifest, Object.entries(manifest.assets).map(([key, path]) => [path, assets[key]]));
}

export function readBundleZip(bytes, kind = 'project', { manifestOnly = false } = {}) {
  if (!['model', 'scene', 'project'].includes(kind)) throw new Error('Unknown bundle kind.');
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
  const input = JSON.parse(strFromU8(manifest));
  const legacy = input.format === 'layerzero-viewer-project';
  const project = kind === 'project' ? validateProject(input)
    : kind === 'model' ? validateModelBundle({ ...input, format: legacy ? 'layerzero-model' : input.format })
    : validateSceneBundle({ ...input, format: legacy ? 'layerzero-scene' : input.format });
  const paths = [...(project.model ? [project.model.file, ...(project.model.pieces ? [project.model.pieces] : [])] : []),
    ...Object.values(project.assets || {})];
  if (new Set(['settings.json', ...paths]).size !== paths.length + 1) throw new Error('Project files must use distinct paths.');
  let total = 0;
  const found = new Set();
  const files = selectedFiles((entry) => {
    if (!paths.includes(entry.name)) return false;
    if (found.has(entry.name)) throw new Error(`Duplicate project file: ${entry.name}`);
    found.add(entry.name);
    total += entry.originalSize;
    if (total > 512 * 1024 * 1024) throw new Error('Project model and assets exceed 512 MB unpacked.');
    if (!entry.originalSize) throw new Error(`Missing project file: ${entry.name}`);
    if (entry.compression === 0 && entry.size !== entry.originalSize) throw new Error('Invalid stored project file size: ' + entry.name);
    return !manifestOnly;
  });
  for (const path of paths) if (!found.has(path) || !manifestOnly && !files[path]?.length) throw new Error(`Missing project file: ${path}`);
  if (manifestOnly) return { project };
  const model = project.model ? files[project.model.file] : null;
  return { project, model: model ? model.slice().buffer : null,
    pieces: project.model?.pieces ? files[project.model.pieces].slice().buffer : null,
    assets: Object.fromEntries(Object.entries(project.assets || {}).map(([key, path]) => [key, files[path]])) };
}

export function readProjectZip(bytes) { return readBundleZip(bytes); }
