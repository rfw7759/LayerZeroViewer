import { validateProject } from './project-bundle.js';
import { setSettingsProvider } from './look-settings.js';
import { setPreviewAssetSources, getPreviewAssetBytes } from './preview-assets.js';

const params = new URLSearchParams(location.search);
const projectUrl = params.get('project');
const embedded = projectUrl !== null && params.has('embed');
if (embedded) document.documentElement.classList.add('embedded');
const post = (status, value) => {
  if (parent !== window) parent.postMessage({ source: 'lz-viewer', status, value }, location.origin);
};
try {
  let project;
  if (projectUrl !== null) {
    const url = new URL(projectUrl, location.href);
    if (url.origin !== location.origin) throw new Error('Projects must be served from the same website.');
    post('progress', 0.05);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Project could not be loaded (${response.status}).`);
    project = validateProject(await response.json());
    setSettingsProvider(async (resource, value) => {
      if (value !== undefined) throw new Error('Embedded projects are read-only. Edit and export from Mesh Optimizer.');
      const documents = { lighting: project.lighting, materials: project.materials, scene: project.scene.looks, views: project.animation.views };
      if (!Object.hasOwn(documents, resource)) throw new Error('Unknown project settings resource.');
      return structuredClone(documents[resource]);
    });
    setPreviewAssetSources(Object.fromEntries(Object.entries(project.assets).map(([key, path]) =>
      [{ environment: 'light.hdr', backdrop: 'psych.fbx', breakup: 'breakup.jpg' }[key], new URL(path, url).href])));
    const app = await import('./main.js');
    await app.ready;
    for (const name of ['light.hdr', 'psych.fbx', 'breakup.jpg']) getPreviewAssetBytes(name);
    post('progress', 0.5);
    const model = await fetch(new URL(project.model.file, url));
    if (!model.ok) throw new Error(`Model could not be loaded (${model.status}).`);
    await app.openProject(project, await model.arrayBuffer());
    document.title = project.name;
    const goView = (index) => app.loadProjectView(index);
    if (params.has('views') && params.has('view')) goView(Number(params.get('view')));
    addEventListener('message', (event) => {
      if (event.source !== parent || event.origin !== location.origin || event.data?.source !== 'lz-page') return;
      if (event.data.cmd === 'view' && Number.isInteger(event.data.index)) goView(event.data.index);
    });
    app.onProjectView((index) => post('view', index));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    post('progress', 1);
    post('ready', 1);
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
