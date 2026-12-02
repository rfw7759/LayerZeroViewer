import { validateProject, combineBundles } from './project-bundle.js';
import { setSettingsProvider } from './look-settings.js';
import { setPreviewAssetSources, getPreviewAssetBytes } from './preview-assets.js';
import { validateViewerOverrides } from './viewer-overrides.js';

const params = new URLSearchParams(location.search);
const projectUrl = params.get('project');
const bundled = params.has('bundles');
const embedded = (projectUrl !== null || bundled) && params.has('embed');
if (embedded) document.documentElement.classList.add('embedded');
const post = (status, value) => {
  if (parent !== window) parent.postMessage({ source: 'lz-viewer', status, value, instance: params.get('instance') }, location.origin);
};
let viewerOverrides = null, activeApp = null;
if (embedded) {
  addEventListener('message', (event) => {
    if (event.source !== parent || event.origin !== location.origin || event.data?.source !== 'lz-page' || event.data.cmd !== 'render-settings') return;
    try {
      viewerOverrides = validateViewerOverrides(event.data.value);
      if (activeApp) post('settings-applied', activeApp.setViewerOverrides(viewerOverrides));
    } catch (error) {
      console.error(error); post('settings-error', error.message);
    }
  });
  post('settings-request');
}
try {
  let project;
  if (projectUrl !== null || bundled) {
    post('progress', 0.05);
    let archives, url;
    if (bundled) {
      if (parent === window) throw new Error('Open ZIP modules through the Home Page loader.');
      archives = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { removeEventListener('message', receive); reject(new Error('Home Page ZIP loader did not respond.')); }, 20000);
        function receive(event) {
          if (event.source !== parent || event.origin !== location.origin || event.data?.source !== 'lz-page' || event.data.cmd !== 'bundles') return;
          clearTimeout(timer); removeEventListener('message', receive);
          if (event.data.error) reject(new Error(event.data.error));
          else resolve(event.data);
        }
        addEventListener('message', receive);
        post('bundle-request', params.get('id'));
      });
      project = combineBundles(archives.model.project, archives.scene.project);
    } else {
      url = new URL(projectUrl, location.href);
      if (url.origin !== location.origin) throw new Error('Projects must be served from the same website.');
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Project could not be loaded (${response.status}).`);
      project = validateProject(await response.json());
    }
    setSettingsProvider(async (resource, value) => {
      if (value !== undefined) throw new Error('Embedded projects are read-only. Edit and export from Mesh Optimizer.');
      const documents = { lighting: project.lighting, materials: project.materials, scene: project.scene.looks, views: project.animation.views };
      if (!Object.hasOwn(documents, resource)) throw new Error('Unknown project settings resource.');
      return structuredClone(documents[resource]);
    });
    setPreviewAssetSources(Object.fromEntries(Object.entries(project.assets).map(([key, path]) =>
      [{ environment: 'light.hdr', backdrop: 'psych.fbx', breakup: 'breakup.jpg' }[key],
        bundled ? archives.scene.assets[key] : new URL(path, url).href])));
    const app = await import('./main.js');
    await app.ready;
    activeApp = app;
    if (viewerOverrides) post('settings-applied', app.setViewerOverrides(viewerOverrides));
    for (const name of ['light.hdr', 'psych.fbx', 'breakup.jpg']) getPreviewAssetBytes(name);
    post('progress', 0.5);
    let modelBytes = archives?.model.model, pieces = archives?.model.pieces;
    if (!bundled) {
      const model = await fetch(new URL(project.model.file, url));
      if (!model.ok) throw new Error(`Model could not be loaded (${model.status}).`);
      modelBytes = await model.arrayBuffer();
    }
    if (!(modelBytes instanceof ArrayBuffer) || !modelBytes.byteLength) throw new Error('Model ZIP has no GLB data.');
    await app.openProject(project, modelBytes, pieces);
    document.title = project.name;
    const goView = (index) => app.loadProjectView(index);
    if (params.has('views') && params.has('view')) goView(Number(params.get('view')));
    const restored = app.restoreViewerState();
    addEventListener('message', (event) => {
      if (event.source !== parent || event.origin !== location.origin || event.data?.source !== 'lz-page') return;
      if (event.data.cmd === 'view' && Number.isInteger(event.data.index)) goView(event.data.index);
    });
    app.onProjectView((index) => post('view', index));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    post('progress', 1);
    post('ready', { restored });
  } else await import('./main.js');
} catch (error) {
  document.documentElement.classList.add('project-failed');
  const status = document.createElement('div');
  status.id = 'projectError';
  status.setAttribute('role', 'alert');
  status.textContent = 'Viewer could not load: ' + error.message;
  document.body.append(status);
  console.error(error);
  post('error', error.message);
}
