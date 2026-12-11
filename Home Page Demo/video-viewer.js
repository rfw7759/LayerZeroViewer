export const videoViews = ['Front', 'Doors', 'Perspective', 'Top'];

export function setupVideoViewers(document) {
  const view = document.defaultView;
  const motion = view.matchMedia('(prefers-reduced-motion: reduce)');
  const players = [...document.querySelectorAll('[data-video-player]')].map((root) => {
    const video = root.querySelector('video');
    const media = root.querySelector('.product__media') || root;
    const status = document.createElement('p'), toggle = document.createElement('button');
    const handoff = document.createElement('canvas');
    handoff.className = `${video.className} video-handoff`; handoff.hidden = true;
    handoff.setAttribute('aria-hidden', 'true');
    status.className = 'video-status'; status.setAttribute('role', 'status'); status.hidden = true;
    toggle.className = 'video-toggle'; toggle.type = 'button';
    media.append(status, toggle, handoff);
    video.muted = video.defaultMuted = true;
    video.playsInline = true;
    const buttons = [...root.querySelectorAll('[data-view]')];
    const start = Math.max(0, buttons.findIndex((button) => button.getAttribute('aria-pressed') === 'true'));
    return { root, media, video, status, toggle, handoff, frame: 0, buttons,
      base: root.dataset.videoBase, label: video.getAttribute('aria-label'),
      start, index: start, elapsed: 0, ended: false, loaded: false, failed: false, visible: false,
      blocked: false, paused: motion.matches, hovering: false, focused: false, generation: 0 };
  });
  let active = null, preferred = null, raf = 0, last = 0, queued = false;
  const path = (p, extension) => `${p.base}_${videoViews[p.index]}.${extension}`;
  const poster = (p) => path(p, p.ended ? 'webp' : 'first.webp');
  const dwell = (p) => Math.max(6000, (Number.isFinite(p.video.duration) ? p.video.duration : 0) * 1000);
  const paint = (p) => {
    p.video.setAttribute('aria-label', `${p.label}: ${videoViews[p.index]}`);
    for (const [i, button] of p.buttons.entries()) {
      button.setAttribute('aria-pressed', String(i === p.index));
      button.style.setProperty('--p', i === p.index ? Math.min(1, p.elapsed / dwell(p)).toFixed(4) : '0');
    }
    p.toggle.textContent = p.failed ? 'Retry video' : p.paused || p.blocked ? 'Play' : 'Pause';
    p.toggle.setAttribute('aria-label', p.failed ? 'Retry video' : p.paused || p.blocked ? 'Play video cycle' : 'Pause video cycle');
  };
  const report = (p, text, error = false) => {
    p.status.textContent = text; p.status.hidden = !text;
    p.status.setAttribute('role', error ? 'alert' : 'status');
    if (error) console.error(text);
    paint(p);
  };
  const playing = (p) => p === active && !document.hidden && !p.paused && !p.failed && !p.blocked;
  const reveal = (p) => {
    if (p.handoff.hidden || p.frame || p.video.readyState < 2 || p.video.seeking) return;
    const generation = p.generation;
    const ready = () => {
      if (generation !== p.generation) return;
      p.frame = 0;
      if (p.video.readyState < 2 || p.video.seeking) return;
      p.handoff.hidden = true;
      p.handoff.width = p.handoff.height = 0;
    };
    if (p.video.requestVideoFrameCallback) p.frame = p.video.requestVideoFrameCallback(ready);
    else view.requestAnimationFrame(() => view.requestAnimationFrame(ready));
  };
  const play = (p) => {
    if (!playing(p) || p.ended || !p.video.paused) return;
    const generation = p.generation;
    p.video.play().catch((error) => {
      if (generation !== p.generation || p !== active || p.paused || error.name === 'AbortError') return;
      if (error.name === 'NotAllowedError') {
        p.blocked = true;
        report(p, 'Tap Play to start the video.');
      } else {
        p.failed = true;
        report(p, `Video playback failed: ${error.message}`, true);
      }
    });
  };
  const load = (p) => {
    p.video.poster = poster(p);
    if (p.loaded || p.ended) return;
    p.loaded = true; p.generation++;
    p.video.src = path(p, 'mp4');
    p.video.load();
  };
  const reset = (p, index) => {
    if (p.frame) { p.video.cancelVideoFrameCallback(p.frame); p.frame = 0; }
    p.video.pause(); p.generation++;
    p.index = index; p.elapsed = 0; p.ended = p.loaded = p.failed = p.blocked = false;
    p.video.removeAttribute('src'); p.video.load();
    report(p, '');
  };
  const select = (p, index, manual = false) => {
    if (p.handoff.hidden && p.video.readyState >= 2 && p.video.videoWidth && p.video.videoHeight) {
      const context = p.handoff.getContext('2d', { alpha: false });
      if (!context) {
        p.failed = true;
        report(p, 'Could not prepare the video transition. Use Retry video to try again.', true);
        return;
      }
      p.handoff.width = p.video.videoWidth; p.handoff.height = p.video.videoHeight;
      context.drawImage(p.video, 0, 0);
      p.handoff.hidden = false;
    }
    reset(p, index);
    if (manual) { p.paused = false; preferred = p; }
    update();
  };
  const canTick = (p) => playing(p) && !p.hovering && !p.focused;
  const kick = () => {
    if (!raf && active && canTick(active)) { last = view.performance.now(); raf = view.requestAnimationFrame(tick); }
  };
  const tick = (now) => {
    raf = 0;
    const p = active;
    if (!p || !canTick(p)) return;
    const dt = Math.min(100, now - last); last = now;
    if (p.ended || p.video.readyState >= 3 && !p.video.paused && !p.video.seeking) {
      p.elapsed += dt;
      if (p.ended && p.elapsed >= dwell(p)) select(p, (p.index + 1) % videoViews.length);
      else paint(p);
    }
    if (!raf && active && canTick(active)) raf = view.requestAnimationFrame(tick);
  };
  function update() {
    queued = false;
    const visible = players.filter((p) => {
      const rect = p.media.getBoundingClientRect();
      return rect.bottom > 0 && rect.top < view.innerHeight && rect.right > 0 && rect.left < view.innerWidth;
    });
    visible.sort((a, b) => {
      const aRect = a.media.getBoundingClientRect(), bRect = b.media.getBoundingClientRect();
      return Math.abs(aRect.top + aRect.height / 2 - view.innerHeight / 2)
        - Math.abs(bRect.top + bRect.height / 2 - view.innerHeight / 2);
    });
    const next = document.hidden ? null : visible.includes(preferred) ? preferred : visible[0] || null;
    if (active !== next) {
      active?.video.pause();
      active = next;
      if (raf) { view.cancelAnimationFrame(raf); raf = 0; }
    }
    for (const p of players) {
      // Leaving the window rewinds to the starting view, so coming back replays it.
      const shown = visible.includes(p);
      if (p.visible && !shown) {
        p.handoff.hidden = true; p.handoff.width = p.handoff.height = 0;
        reset(p, p.start);
      }
      p.visible = shown;
      const rect = p.media.getBoundingClientRect();
      if (rect.bottom > -view.innerHeight && rect.top < view.innerHeight * 2) p.video.poster = poster(p);
      else if (p.loaded && p !== active) {
        if (p.frame) { p.video.cancelVideoFrameCallback(p.frame); p.frame = 0; }
        p.handoff.hidden = true; p.handoff.width = p.handoff.height = 0;
        p.video.pause(); p.loaded = false; p.generation++;
        p.video.removeAttribute('src'); p.video.load();
      }
    }
    if (active) { load(active); play(active); }
    kick();
  }
  const queue = () => { if (!queued) { queued = true; view.requestAnimationFrame(update); } };
  for (const p of players) {
    paint(p);
    p.video.addEventListener('loadeddata', () => { reveal(p); play(p); kick(); });
    p.video.addEventListener('seeked', () => reveal(p));
    p.video.addEventListener('playing', () => { p.blocked = false; report(p, ''); kick(); });
    p.video.addEventListener('ended', () => { p.ended = true; kick(); });
    p.video.addEventListener('error', () => {
      if (!p.loaded) return;
      p.failed = true;
      report(p, `Could not load ${videoViews[p.index]} video. Use Retry video to try again.`, true);
    });
    p.video.addEventListener('video-load-timeout', () => {
      p.failed = true;
      report(p, 'Video loading timed out. Use Retry video to try again.', true);
    });
    for (const [index, button] of p.buttons.entries()) {
      button.addEventListener('click', () => select(p, index, true));
      button.addEventListener('pointerenter', (event) => {
        if (event.pointerType === 'mouse' && index !== p.index) select(p, index, true);
      });
    }
    const menu = p.root.querySelector('[data-views]');
    menu?.addEventListener('pointerenter', (event) => { if (event.pointerType !== 'touch') p.hovering = true; });
    menu?.addEventListener('pointerleave', () => { p.hovering = false; kick(); });
    menu?.addEventListener('focusin', (event) => { p.focused = event.target.matches(':focus-visible'); });
    menu?.addEventListener('focusout', (event) => {
      p.focused = menu.contains(event.relatedTarget) && event.relatedTarget.matches(':focus-visible'); kick();
    });
    p.toggle.addEventListener('click', () => {
      preferred = p;
      if (p.failed) select(p, p.index, true);
      else {
        p.paused = !(p.paused || p.blocked); p.blocked = false;
        if (p.paused) p.video.pause();
        report(p, ''); update();
      }
    });
  }
  view.addEventListener('scroll', () => { preferred = null; queue(); }, { passive: true });
  view.addEventListener('resize', queue);
  document.addEventListener('visibilitychange', update);
  motion.addEventListener('change', () => {
    for (const p of players) { p.paused = motion.matches; if (p.paused) p.video.pause(); paint(p); }
    update();
  });
  update();
}
