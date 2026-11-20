// LayerZero home, Route 2v3 (copied from Route 1 v2) — one floating, draggable dock that holds every tuning panel as an
// accordion (one section open at a time). Loaded in <head> so it exists before the 3D embeds
// (main.js adds the Proof timing section).
//
//   const sec = lzDock.add({ id, title, order })   → { root, body, foot, remove(), setOpen(on) }
//   root: the section's own shadow root (keeps each panel's ids and styles separate)
//
// Default placement: top right, under the nav. The dock hangs from its top edge, so opening a section
// grows it downward and the header you clicked stays under the pointer. Position, open section and
// minimized state persist here.
// Press Return to hide / show it.
(() => {
  const KEY = 'lz-dock.r2v3.v2';   // its own position / open state (v2: anchored by its top edge)
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } };
  const st = load();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) {} };
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  const DOCK_CSS = `
    :host { all: initial; position: fixed; z-index: 90; left: 0; top: 0; display: block; color: #e6e8ec; font: 13px/1.4 ${FONT}; }
    * { box-sizing: border-box; }
    .win { width: 264px; display: flex; flex-direction: column; max-height: var(--max-h, 80vh);
      background: rgba(22,24,29,.94); border: 1px solid rgba(255,255,255,.08); border-radius: 10px; overflow: hidden; box-shadow: 0 12px 40px rgba(0,0,0,.45); }
    .bar { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 8px 7px 12px;
      cursor: grab; user-select: none; touch-action: none; font-size: 11px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: #9aa0aa; }
    .bar:active { cursor: grabbing; }
    .bar button { width: 24px; height: 22px; padding: 0; line-height: 1; background: rgba(255,255,255,.07); color: #e6e8ec;
      border: 1px solid rgba(255,255,255,.08); border-radius: 6px; font: 12px ${FONT}; cursor: pointer; }
    .bar button:hover { background: rgba(255,255,255,.14); }
    .list { display: flex; flex-direction: column; min-height: 0; flex: 0 1 auto; }
    .win.is-min .list { display: none; }
`;
  // Shared by every section (its header + layout); each panel adds its own styles for the body.
  const SECTION_CSS = `
    :host { display: flex; flex-direction: column; min-height: 0; flex: 0 0 auto; border-top: 1px solid rgba(255,255,255,.08); }
    :host([open]) { flex: 0 1 auto; }
    .head { flex: none; all: unset; box-sizing: border-box; width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding: 9px 12px; cursor: pointer; user-select: none; font: 600 12px/1.3 ${FONT}; color: #e6e8ec; }
    .head:hover { background: rgba(255,255,255,.05); }
    .head:focus-visible { outline: 2px solid #5aa9ff; outline-offset: -2px; }
    .chev { flex: none; width: 8px; height: 8px; border-right: 1.5px solid #9aa0aa; border-bottom: 1.5px solid #9aa0aa; transform: rotate(-45deg); transition: transform .15s ease; }
    :host([open]) .chev { transform: rotate(45deg); }
    .body { min-height: 0; flex: 0 1 auto; max-height: min(60vh, 600px); overflow: auto; overscroll-behavior: contain; border-top: 1px solid rgba(255,255,255,.08); }
    .foot { flex: none; border-top: 1px solid rgba(255,255,255,.08); }
    .foot:empty { display: none; }
    :host(:not([open])) .body, :host(:not([open])) .foot { display: none; }`;

  let host, win, bar, list, minBtn;
  const sections = [];
  let x = st.x ?? (innerWidth - 264 - 16), y = st.y ?? 72;   // left / top offsets in px
  const MIN_ROOM = 280;                                          // least height an open section gets before the dock moves up

  function place() {
    if (!host) return;
    const w = win.offsetWidth, h = bar.offsetHeight;
    x = clamp(x, 0, Math.max(0, innerWidth - w));
    y = clamp(y, 0, Math.max(0, innerHeight - h));
    host.style.left = x + 'px'; host.style.top = y + 'px';
    win.style.setProperty('--max-h', (innerHeight - y - 8) + 'px');   // grows downward; never past the bottom
  }

  function build() {
    host = document.createElement('div');
    host.setAttribute('data-lz-dock', '');
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${DOCK_CSS}</style><div class="win"><div class="bar"><span>Tuning</span><button type="button"></button></div><div class="list"></div></div>`;
    win = root.querySelector('.win'); bar = root.querySelector('.bar'); list = root.querySelector('.list'); minBtn = bar.querySelector('button');
    const setMin = (on) => { win.classList.toggle('is-min', on); minBtn.textContent = on ? '+' : '–'; minBtn.setAttribute('aria-label', on ? 'Expand' : 'Minimize'); };
    setMin(!!st.min);
    minBtn.onclick = () => { setMin(!win.classList.contains('is-min')); st.min = win.classList.contains('is-min'); save(); };
    // Drag the bar to move the dock; a plain click on it (no drag) minimizes / expands, like the button.
    let drag = null;
    bar.addEventListener('pointerdown', (e) => {
      if (e.target === minBtn || e.button !== 0) return;
      drag = { dx: e.clientX - x, dy: e.clientY - y, x0: e.clientX, y0: e.clientY, moved: false };
      bar.setPointerCapture(e.pointerId);
    });
    bar.addEventListener('pointermove', (e) => {
      if (!drag) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 4) return;
      drag.moved = true;
      x = e.clientX - drag.dx; y = e.clientY - drag.dy; place();
    });
    const end = (e) => {
      if (!drag) return;
      const click = !drag.moved && e.type === 'pointerup';
      drag = null;
      if (click) minBtn.click(); else { st.x = x; st.y = y; save(); }
    };
    bar.addEventListener('pointerup', end); bar.addEventListener('pointercancel', end);
    addEventListener('resize', place);
    // Return shows / hides the whole dock (remembered). Ignored while typing or when Return would
    // press something (a focused link, button or field, here or inside the dock).
    const setHidden = (on) => { host.style.display = on ? 'none' : ''; st.hidden = on; save(); if (!on) place(); };
    addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const t = e.composedPath()[0];
      if (t && t.closest && t.closest('a, button, input, select, textarea, [contenteditable]')) return;
      e.preventDefault();
      setHidden(host.style.display !== 'none');
    });
    (document.body || document.documentElement).appendChild(host);
    if (st.hidden) host.style.display = 'none';
    place();
  }

  function setOpen(id, keep) {
    const before = keep ? keep.getBoundingClientRect().top : 0;
    sections.forEach((s) => s.host.toggleAttribute('open', s.id === id));
    st.open = id;
    // Keep the header you clicked under the pointer: if closing a section above it moved it up,
    // slide the dock down by as much. Then, if the section has too little room below its header,
    // lift the dock just enough to give it MIN_ROOM (or the section's full height, if less).
    if (keep && id) {
      y += before - keep.getBoundingClientRect().top; place();
      const r = keep.getRootNode(), content = keep.offsetHeight + r.querySelector('.body').scrollHeight + r.querySelector('.foot').offsetHeight;
      const need = Math.min(MIN_ROOM, content);   // full content height, not the squeezed box
      const room = innerHeight - 8 - keep.getBoundingClientRect().top;
      if (room < need) { y -= need - room; place(); }
      st.y = y;
    }
    save();
  }

  function add({ id, title, order = 0 }) {
    if (!host) build();
    const sh = document.createElement('div');
    const root = sh.attachShadow({ mode: 'open' });
    const style = document.createElement('style'); style.textContent = SECTION_CSS;
    const head = document.createElement('button'); head.type = 'button'; head.className = 'head';
    const label = document.createElement('span'); label.textContent = title;
    const chev = document.createElement('i'); chev.className = 'chev';
    head.append(label, chev);
    const body = document.createElement('div'); body.className = 'body';
    const foot = document.createElement('div'); foot.className = 'foot';
    root.append(style, head, body, foot);
    const s = { id, order, host: sh };
    head.onclick = () => setOpen(sh.hasAttribute('open') ? null : id, head);
    // keep sections in a fixed order whichever loads first
    sections.push(s); sections.sort((p, q) => p.order - q.order);
    const next = sections[sections.indexOf(s) + 1];
    list.insertBefore(sh, next ? next.host : null);
    if (st.open === id) sh.setAttribute('open', '');
    place();
    const remove = () => { sh.remove(); sections.splice(sections.indexOf(s), 1); place(); };
    return { root, body, foot, remove, setOpen: (on) => setOpen(on ? id : null) };
  }

  window.lzDock = { add };
})();
