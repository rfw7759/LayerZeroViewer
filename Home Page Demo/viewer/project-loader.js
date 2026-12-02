import { setupZipLoader } from './zip-loader.js';
import { isCurrentViewerMessage } from './viewer-scheduler.js';

export function projectViewerUrl(manifestUrl, pageOrigin, id, runtimeUrl = null) {
  const manifest = new URL(manifestUrl);
  if (manifest.origin !== pageOrigin || !/^https?:$/.test(manifest.protocol)) throw new Error('Viewer projects must be on this website.');
  const viewer = runtimeUrl === null ? new URL('viewer/index.html', manifest) : new URL(runtimeUrl);
  if (viewer.origin !== pageOrigin || !/^https?:$/.test(viewer.protocol)) throw new Error('Viewer runtime must be on this website.');
  viewer.searchParams.set('embed', '1');
  viewer.searchParams.set('project', manifest.href);
  viewer.searchParams.set('id', id);
  return viewer;
}

export async function configureProjectViewers(document, pageUrl, fetcher = fetch) {
  const configUrl = new URL('viewer/projects.json', pageUrl);
  const response = await fetcher(configUrl, { cache: 'no-store' });
  if (!response.ok) throw new Error(`Viewer project configuration could not be read (${response.status}).`);
  const config = await response.json();
  if (!config || Array.isArray(config) || typeof config !== 'object') throw new Error('Invalid viewer project configuration.');
  const assignments = await setupZipLoader(document);
  const bundleFrames = new Map();
  document.defaultView.addEventListener('message', async (event) => {
    if (event.origin !== configUrl.origin || event.data?.source !== 'lz-viewer' || event.data.status !== 'bundle-request') return;
    for (const [frame, assignment] of bundleFrames) {
      if (event.source !== frame.contentWindow) continue;
      if (!isCurrentViewerMessage(frame, event.data)) return;
      const source = frame.src;
      try {
        const archives = await assignment.load();
        if (frame.isConnected && frame.src === source) frame.contentWindow.postMessage({ source: 'lz-page', cmd: 'bundles', ...archives }, configUrl.origin);
      } catch (error) {
        console.error(error);
        if (frame.isConnected && frame.src === source) frame.contentWindow.postMessage({ source: 'lz-page', cmd: 'bundles', error: error.message }, configUrl.origin);
      }
      break;
    }
  });
  for (const frame of document.querySelectorAll('iframe[data-viewer], iframe[data-src]')) {
    const source = new URL(frame.dataset.src || frame.getAttribute('src'), pageUrl);
    const id = source.searchParams.get('id'), path = config[id];
    const archives = assignments.get(id);
    if (!archives && (path === null || path === undefined)) continue;
    try {
      let viewer, project;
      if (archives) {
        viewer = new URL('runtime/index.html', configUrl);
        viewer.searchParams.set('bundles', '1'); viewer.searchParams.set('embed', '1'); viewer.searchParams.set('id', id);
        project = { ...archives.project, format: 'layerzero-viewer-project' };
        bundleFrames.set(frame, archives);
      } else {
        if (typeof path !== 'string' || !path.trim()) throw new Error('Project configuration must be a JSON path or null.');
        const manifestUrl = new URL(path, configUrl);
        viewer = projectViewerUrl(manifestUrl, configUrl.origin, id, new URL('runtime/index.html', configUrl));
        const result = await fetcher(manifestUrl, { cache: 'no-store' });
        if (!result.ok) throw new Error(`Project could not be read (${result.status}).`);
        project = await result.json();
      }
      if (project?.format !== 'layerzero-viewer-project' || project.version !== 1) throw new Error('Unsupported viewer project.');
      const views = project.animation?.views?.models?.find((model) => model.name === project.model?.name)?.views;
      if (!Array.isArray(views)) throw new Error('Project saved views are missing.');
      const controls = frame.closest('[data-product]')?.querySelector('[data-views]');
      if (controls) {
        controls.replaceChildren();
        controls.hidden = !views.length;
        for (const [index, view] of views.entries()) {
          if (typeof view.name !== 'string') throw new Error('Invalid project view name.');
          const button = document.createElement('button');
          button.type = 'button'; button.className = 'views__item'; button.dataset.view = String(index);
          button.setAttribute('aria-pressed', String(index === 0));
          const mark = document.createElement('span'), fill = document.createElement('span');
          mark.className = 'views__mark'; mark.setAttribute('aria-hidden', 'true');
          fill.className = 'views__fill'; mark.append(fill); button.append(mark, document.createTextNode(view.name));
          controls.append(button);
        }
        if (views.length) { viewer.searchParams.set('views', '1'); viewer.searchParams.set('view', '0'); }
      }
      viewer.searchParams.set('activity', 'managed');
      viewer.searchParams.set('instance', 'project');
      if (frame.hasAttribute('data-src')) frame.dataset.src = viewer.href;
      else frame.src = viewer.href;
    } catch (error) {
      const notice = document.createElement('p');
      notice.setAttribute('role', 'alert'); notice.textContent = `Viewer project ${id} failed: ${error.message}`;
      frame.replaceWith(notice);
      console.error(error);
    }
  }
}
