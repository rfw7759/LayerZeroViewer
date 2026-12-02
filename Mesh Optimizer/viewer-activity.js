export function createViewerActivity(onChange, view = window) {
  const managed = view.parent !== view && new URLSearchParams(view.location.search).get('activity') === 'managed';
  let active = !managed, rendered = false, posterDirty = false, posterPending = false, resumeState = null;
  const instance = new URLSearchParams(view.location.search).get('instance');
  const post = (status, value) => view.parent.postMessage({ source: 'lz-viewer', status, value, instance }, view.location.origin);
  if (managed) {
    view.addEventListener('message', (event) => {
      const message = event.data;
      if (event.source !== view.parent || event.origin !== view.location.origin || message?.source !== 'lz-page') return;
      if (message.cmd === 'activity-probe') { post('activity-request'); return; }
      if (message.cmd !== 'activity' || typeof message.value !== 'boolean' || !Number.isInteger(message.requestId)) return;
      if (!rendered && message.state) resumeState = message.state;
      let state;
      if (active !== message.value) {
        active = message.value;
        state = onChange(active);
      }
      post('activity-applied', { active, requestId: message.requestId, ...(state && typeof state === 'object' ? { state } : {}) });
    });
    for (const type of ['pointerdown', 'wheel', 'focusin']) {
      view.document.addEventListener(type, () => post('activity-wanted'), { capture: true, passive: true });
    }
    post('activity-request');
  }
  return {
    managed,
    get active() { return active; },
    get resumeState() { return resumeState; },
    rendered() {
      posterDirty = true;
      if (managed && !rendered) { rendered = true; post('rendered'); }
    },
    poster(canvas, state) {
      if (!managed || !rendered || !posterDirty || posterPending) return;
      posterDirty = false; posterPending = true;
      canvas.toBlob((blob) => {
        posterPending = false;
        if (blob) post('poster', { blob, state });
        else { console.error('Viewer snapshot could not be captured.'); post('snapshot-error', 'Viewer snapshot could not be captured.'); }
      }, 'image/png');
    },
  };
}
