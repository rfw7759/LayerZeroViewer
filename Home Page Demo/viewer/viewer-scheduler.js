export function isCurrentViewerMessage(frame, message) {
  if (!frame.src || frame.src === 'about:blank') return false;
  return (new URL(frame.src).searchParams.get('instance') || null) === (message.instance || null);
}

export function selectVisibleViewer(entries, width, height, preferred = null) {
  const visible = entries.filter(({ rect }) => rect.width > 0 && rect.height > 0
    && rect.bottom > 0 && rect.top < height && rect.right > 0 && rect.left < width);
  if (visible.some(({ frame }) => frame === preferred)) return preferred;
  visible.sort((a, b) => Math.abs((a.rect.top + a.rect.bottom) / 2 - height / 2)
    - Math.abs((b.rect.top + b.rect.bottom) / 2 - height / 2));
  return visible[0]?.frame || null;
}

export function setupViewerScheduler(document) {
  const view = document.defaultView;
  const frames = [...document.querySelectorAll('iframe[data-viewer], iframe[data-src]')];
  const ready = new Set();
  const sources = new Map(), states = new Map(), posters = new Map();
  let loadingManaged = false, generation = 0;
  let selected = null, granted = null, stopping = null, preferred = null, queued = false, sequence = 0;
  const send = (frame, active) => {
    const requestId = ++sequence;
    frame.contentWindow.postMessage({ source: 'lz-page', cmd: 'activity', value: active, requestId, state: states.get(frame) }, view.location.origin);
    return requestId;
  };
  const mark = (frame, active) => {
    frame.dataset.viewerActive = String(active);
    document.dispatchEvent(new view.CustomEvent('vieweractivitychange'));
  };
  const loaded = () => frames.filter((frame) => frame.isConnected && frame.getAttribute('src') && frame.getAttribute('src') !== 'about:blank');
  const distance = (frame) => {
    const rect = frame.getBoundingClientRect();
    return Math.max(0, -rect.bottom, rect.top - view.innerHeight);
  };
  const load = (frame) => {
    if (!sources.has(frame) || loaded().includes(frame)) return;
    if (loaded().length >= 2) {
      const victim = loaded().filter((candidate) => candidate !== granted && candidate !== selected && candidate !== stopping?.frame)
        .sort((a, b) => distance(b) - distance(a))[0];
      if (!victim) return;
      ready.delete(victim);
      victim.dataset.viewerActive = 'false';
      victim.style.visibility = 'hidden';
      victim.src = 'about:blank';
      document.dispatchEvent(new view.CustomEvent('viewerevicted', { detail: { frame: victim } }));
    }
    frame.style.visibility = 'hidden';
    const url = new URL(sources.get(frame), view.location.href);
    url.searchParams.set('instance', String(++generation));
    frame.src = url.href;
  };
  const maintainCache = () => {
    if (!loadingManaged || document.hidden) return;
    if (selected) load(selected);
    const nearby = frames.filter((frame) => frame.isConnected && frame !== selected && distance(frame) < view.innerHeight)
      .sort((a, b) => distance(a) - distance(b))[0];
    if (nearby && loaded().length < 2) load(nearby);
  };
  const reconcile = () => {
    if (granted && !granted.isConnected) { granted = null; stopping = null; }
    if (stopping) return;
    if (granted && granted !== selected) {
      mark(granted, false);
      stopping = { frame: granted, requestId: send(granted, false) };
      return;
    }
    if (!granted && selected && ready.has(selected)) {
      granted = selected;
      send(granted, true);
      mark(granted, true);
    }
  };
  const update = () => {
    queued = false;
    selected = document.hidden ? null : selectVisibleViewer(frames.filter((frame) => frame.isConnected)
      .map((frame) => ({ frame, rect: frame.getBoundingClientRect() })), view.innerWidth, view.innerHeight, preferred);
    maintainCache();
    reconcile();
  };
  const queue = () => { if (!queued) { queued = true; view.requestAnimationFrame(update); } };
  const activate = (frame) => {
    if (!frames.includes(frame)) return;
    preferred = frame;
    update();
  };
  view.addEventListener('message', (event) => {
    if (event.origin !== view.location.origin || event.data?.source !== 'lz-viewer') return;
    const frame = frames.find((frame) => frame.isConnected && frame.contentWindow === event.source);
    if (!frame || !isCurrentViewerMessage(frame, event.data)) return;
    const { status, value } = event.data;
    if (status === 'activity-request' || status === 'ready') {
      ready.add(frame);
      if (frame === granted) {
        if (stopping) stopping.requestId = send(frame, false);
        else send(frame, true);
      } else send(frame, false);
      update();
    } else if (status === 'activity-wanted') activate(frame);
    else if (status === 'rendered') frame.style.visibility = '';
    else if (status === 'poster' && value?.blob instanceof view.Blob) {
      const previous = posters.get(frame);
      const url = view.URL.createObjectURL(value.blob);
      posters.set(frame, url);
      const image = frame.parentElement.querySelector('img') || document.createElement('img');
      if (!image.isConnected) { image.className = frame.className; image.alt = frame.title; frame.before(image); }
      image.src = url;
      if (previous) view.URL.revokeObjectURL(previous);
    }
    else if (status === 'activity-applied' && value?.active === false
      && stopping?.frame === frame && stopping.requestId === value.requestId) {
      if (value.state) states.set(frame, value.state);
      granted = null; stopping = null;
      maintainCache();
      reconcile();
    }
  });
  view.addEventListener('scroll', () => { preferred = null; queue(); }, { passive: true });
  view.addEventListener('resize', queue);
  document.addEventListener('visibilitychange', update);
  const probe = (frame) => frame.contentWindow.postMessage({ source: 'lz-page', cmd: 'activity-probe' }, view.location.origin);
  document.addEventListener('load', (event) => {
    if (frames.includes(event.target)) probe(event.target);
  }, true);
  if ('IntersectionObserver' in view) {
    const observer = new view.IntersectionObserver(queue, { threshold: [0, 0.01, 0.25, 0.5, 0.75, 1] });
    frames.forEach((frame) => observer.observe(frame));
  }
  frames.forEach((frame) => { frame.dataset.viewerActive = 'false'; });
  update();
  frames.forEach(probe);
  return {
    activate,
    forgetState(frame) { states.delete(frame); },
    start() {
      for (const frame of frames) sources.set(frame, frame.dataset.src || frame.src);
      loadingManaged = true;
      update();
    },
  };
}
