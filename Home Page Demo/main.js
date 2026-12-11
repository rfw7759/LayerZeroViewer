import { setupVideoViewers } from './video-viewer.js';

setupVideoViewers(document);

// LayerZero home, Route 3 — light interactions only (no scroll choreography yet)
(() => {
  // Tablet / mobile menu.
  const nav = document.querySelector('[data-nav]');
  const toggle = document.querySelector('[data-nav-toggle]');
  if (nav && toggle) {
    const setOpen = (open) => {
      nav.classList.toggle('is-open', open);
      toggle.setAttribute('aria-expanded', String(open));
    };
    toggle.addEventListener('click', () => setOpen(!nav.classList.contains('is-open')));
    nav.querySelectorAll('.nav__right a').forEach((a) => a.addEventListener('click', () => setOpen(false)));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setOpen(false); });
    window.matchMedia('(min-width: 1024px)').addEventListener('change', () => setOpen(false));
  }

  // Open once the scroll-scrubbed hero is fully loaded, or leave its poster visible if
  // loading fails or stalls.
  {
    const root = document.documentElement;
    const gate = document.querySelector('[data-gate]');
    const fill = document.querySelector('[data-gate-fill]');
    const video = document.querySelector('.opener video');
    const STALL_MS = 20000;
    const introMs = () => (parseFloat(getComputedStyle(root).getPropertyValue('--lead')) || 1.3) * 1000 + 1700;
    let opened = false, done = false, stall = 0;
    const setFill = (f) => { if (fill) fill.style.transform = `scaleX(${f})`; };
    const open = () => {
      if (opened) return;
      opened = true;
      window.dispatchEvent(new Event('lz:open'));
      if (gate) { gate.classList.add('is-out'); setTimeout(() => { root.classList.remove('gated'); gate.remove(); }, 450); }
      else root.classList.remove('gated');
      if (root.classList.contains('intro')) requestAnimationFrame(() => requestAnimationFrame(() => {
        root.classList.add('intro-play');
        setTimeout(() => root.classList.remove('intro', 'intro-play'), introMs());
      }));
    };
    const complete = () => {
      if (done) return;
      done = true;
      clearTimeout(stall);
      setFill(1);
      open();
    };
    const armStall = () => {
      clearTimeout(stall);
      stall = setTimeout(() => {
        if (document.hidden) return armStall();
        console.error('Hero video loading timed out; showing its poster.');
        complete();
      }, STALL_MS);
    };
    if (!video) open();
    else {
      // Fetch the whole scrub file first: browsers stop buffering partway, and every scroll
      // position must seek to a frame that is already local.
      const load = async () => {
        const response = await fetch(video.dataset.src);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const total = Number(response.headers.get('Content-Length')) || 0;
        const reader = response.body.getReader(), chunks = [];
        let received = 0;
        for (;;) {
          const { done: finished, value } = await reader.read();
          if (finished) break;
          chunks.push(value); received += value.length;
          if (total) setFill(received / total);
        }
        await new Promise((resolve, reject) => {
          video.addEventListener('loadeddata', resolve, { once: true });
          video.addEventListener('error', () => reject(new Error(video.error?.message || 'media error')), { once: true });
          video.src = URL.createObjectURL(new Blob(chunks, { type: 'video/mp4' }));
        });
      };
      armStall();
      load().catch((error) => console.error(`Hero video failed to load: ${error.message}`)).finally(complete);
    }
  }

  // 01 Opener (Figma 304:5031), desktop: the stage pins for --pin of scrolling while the full-screen
  // hero closes down into the slanted strip — the Manufacturing intro run backwards. Once the pin
  // lets go, the strip scrolls away with the section.
  // The clip's four corners travel from the window's corners to the strip's: left edge x 54, top
  // y 91, right edge the Z's diagonal (x = 94 + 0.637·y, Figma px) cropped against the 2nd grid
  // line, down to the bottom of the window, with the foot cut in from the left (from y 613, parallel to the diagonal).
  // The video shifts with the clip so the cabinet lands in the strip, and its frames follow the
  // same progress; below desktop they follow the hero scrolling out of the window. The hero
  // labels fade out early (--hero) and the heading, copy and buttons come in over the last
  // stretch (--in).
  {
    const opener = document.querySelector('[data-opener]');
    const stage = opener && opener.querySelector('.opener__stage');
    const media = opener && opener.querySelector('[data-opener-media]');
    const rules = opener && opener.querySelector('.opener__rules');
    if (stage && media) {
      const S = 0.637, R0 = 94, LEFT = 54, TOP = 91, FOOT = 613; // FOOT: where the bottom-left cut starts (as the Manufacturing strip)
      // The page's 2nd column rule as a share of the width (rail 3.75% + one column between the
      // 3.75% / 3.6576% rails): where .rules draws it, 498.4 at 1440.
      const RULE2 = 0.0375 + (1 - 0.0375 - 0.036576) / 3;
      const RULES_FROM = 0.35, RULE_STAGGER = 0.15, RULE_ORDER = [1, 0, 0, 1]; // grid lines: start point, outer-line lag, left → right (0 leads)
      const wide = matchMedia('(min-width: 1024px)');
      const clamp = (v) => Math.min(1, Math.max(0, v));
      const lerp = (a, b, t) => a + (b - a) * t;
      const ease = (t) => t * t * (3 - 2 * t);
      const video = media.querySelector('video');
      let queued = false, target = 0;
      // Load-in: the clip plays backwards (last frame → first) once the gate opens, then the scroll
      // takes over; scrolling during it hands over at once. reverse is the shown progress, -1 when off.
      const INTRO_SPEED = 1;
      let reverse = !matchMedia('(prefers-reduced-motion: reduce)').matches && window.scrollY < 2 ? 1 : -1;
      // Every frame of the scrub encode is a keyframe; seek to frame centers, latest target wins.
      const seek = () => {
        if (!video || video.readyState < 1 || video.seeking || !Number.isFinite(video.duration)) return;
        const fps = Number(video.dataset.fps), frames = Math.max(1, Math.round(video.duration * fps));
        const p = reverse >= 0 ? reverse : target;
        const time = (Math.min(frames - 1, Math.round(p * (frames - 1))) + 0.5) / fps;
        if (Math.abs(video.currentTime - time) >= 0.5 / fps) video.currentTime = time;
      };
      window.addEventListener('lz:open', () => {
        if (reverse < 0 || !video || !Number.isFinite(video.duration)) { reverse = -1; seek(); return; }
        const start = performance.now(), ms = video.duration * 1000 / INTRO_SPEED;
        const run = (now) => {
          if (reverse < 0) return;
          reverse = Math.max(0, 1 - (now - start) / ms);
          if (reverse > 0) requestAnimationFrame(run); else reverse = -1;
          seek();
        };
        requestAnimationFrame(run);
      }, { once: true });
      window.addEventListener('scroll', () => { if (reverse >= 0 && window.scrollY >= 2) { reverse = -1; seek(); } }, { passive: true });
      video?.addEventListener('loadedmetadata', seek);
      video?.addEventListener('seeked', seek);
      const update = () => {
        queued = false;
        if (!wide.matches) {
          media.style.removeProperty('clip-path');
          media.style.removeProperty('--video-shift');
          if (rules) [1, 2, 3, 4].forEach((i) => rules.style.removeProperty('--p' + i));
          stage.style.removeProperty('--hero'); stage.style.removeProperty('--in');
          const bottom = media.getBoundingClientRect().bottom;
          target = clamp(window.scrollY / Math.max(1, window.scrollY + bottom)); seek();
          return;
        }
        const W = stage.clientWidth, H = stage.clientHeight, X = W / 1440, u = Math.min(X, H / 780);
        const r = opener.getBoundingClientRect(), range = r.height - window.innerHeight;
        const t = range > 0 ? clamp(-r.top / range) : 0;
        target = t; seek();
        const a = t;
        const m = ease(a);
        // Strip (Figma 304:5099): the Z diagonal runs down from the top until it meets the 2nd grid
        // line, then the right side crops straight down that line to the bottom of the window; the
        // bottom edge runs back to the foot, which cuts in from the left edge at FOOT, parallel to the diagonal.
        const rule = RULE2 * W, bot = H;
        const hitY = Math.min(((rule / X) - R0) / S * u, bot);       // where the diagonal meets the line
        const footX = (LEFT + S * Math.max(0, bot / u - FOOT)) * X;
        const pts = [
          [lerp(0, LEFT * X, m), lerp(0, TOP * u, m)],                // top-left
          [lerp(W, (R0 + S * TOP) * X, m), lerp(0, TOP * u, m)],      // top-right (diagonal starts)
          [lerp(W, rule, m), hitY],                                   // diagonal meets the 2nd line
          [lerp(W, rule, m), lerp(H, bot, m)],                        // down the line to the bottom
          [lerp(0, footX, m), lerp(H, bot, m)],                       // bottom edge, back to the foot
          [lerp(0, LEFT * X, m), lerp(H, Math.min(FOOT * u, bot), m)], // foot meets the left edge
        ];
        media.style.clipPath = `polygon(${pts.map(([x, y]) => `${x.toFixed(1)}px ${y.toFixed(1)}px`).join(',')})`;
        media.style.setProperty('--video-shift', `${((LEFT * X + rule) / 2 - W / 2) * m}px`);
        // Grid lines grow down from the heading (y 91) over the second part of the close, finishing
        // as the strip lands; the middle two (beside the heading) lead, the outer two trail.
        if (rules) {
          const g = clamp((a - RULES_FROM) / (1 - RULES_FROM));
          RULE_ORDER.forEach((o, i) => rules.style.setProperty('--p' + (i + 1), ease(clamp((g - RULE_STAGGER * o) / (1 - RULE_STAGGER))).toFixed(4)));
        }
        stage.style.setProperty('--hero', (1 - clamp(a * 4)).toFixed(3));
        stage.style.setProperty('--in', clamp((a - 0.55) / 0.4).toFixed(3));
      };
      const queue = () => { if (!queued) { queued = true; requestAnimationFrame(update); } };
      window.addEventListener('scroll', queue, { passive: true });
      window.addEventListener('resize', queue);
      wide.addEventListener('change', queue);
      update();

      // Mouse parallax: the video tilts and drifts against the cursor while the labels drift with
      // it, eased toward the pointer (--px / --py, -1 → 1) and back to centre when it leaves.
      // A copper glow follows the cursor more closely (--gx / --gy in %, --glow fades it in/out).
      const hover = matchMedia('(hover: hover) and (pointer: fine)');
      const still = matchMedia('(prefers-reduced-motion: reduce)');
      const FX_KEY = 'lz-tune.r2v3.hero-fx';
      const FX = { tilt: 3, drift: 1.2, lab: 10, overscan: 1.07, follow: 0.08, depth: 5, vig: 0.38,
        glowA: 0.6, glowSize: 380, glowFollow: 0.2, glowColor: '#d3633d', glowBlend: 'color-burn', grain: 0.35, ca: 2, caMotion: 12 };
      let fx = { ...FX };
      try { fx = { ...FX, ...JSON.parse(localStorage.getItem(FX_KEY)) }; } catch (e) {}
      const applyFx = () => {
        const hex = /^#[0-9a-f]{6}$/i.test(fx.glowColor) ? fx.glowColor : FX.glowColor;
        const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ');
        [['--tilt', fx.tilt], ['--drift', fx.drift], ['--lab', fx.lab], ['--overscan', fx.overscan], ['--depth', fx.depth],
          ['--vig', fx.vig], ['--glow-a', fx.glowA], ['--glow-size', fx.glowSize], ['--glow-c', rgb], ['--glow-blend', fx.glowBlend], ['--grain', fx.grain]]
          .forEach(([k, v]) => stage.style.setProperty(k, v));
      };
      applyFx();
      // Chromatic aberration: red shifts toward the cursor and blue away from it, by Aberration ×
      // the cursor's offset from centre plus Aberration on move × how far the tilt is still lagging
      // (so it flares while the mouse moves and settles back). Unfiltered whenever it rounds to 0.
      const caNodes = [...document.querySelectorAll('#hero-ca [data-ca]')];
      let caOn = false, caLast = '';
      const aberrate = () => {
        if (!video || caNodes.length < 2) return;
        const dx = fx.ca * now.x + fx.caMotion * (aim.x - now.x), dy = fx.ca * now.y + fx.caMotion * (aim.y - now.y);
        const on = Math.hypot(dx, dy) >= 0.1;
        if (on !== caOn) { caOn = on; video.classList.toggle('is-ca', on); }
        if (!on) return;
        const key = `${dx.toFixed(1)},${dy.toFixed(1)}`;
        if (key === caLast) return;
        caLast = key;
        caNodes[0].setAttribute('dx', dx.toFixed(1)); caNodes[0].setAttribute('dy', dy.toFixed(1));
        caNodes[1].setAttribute('dx', (-dx).toFixed(1)); caNodes[1].setAttribute('dy', (-dy).toFixed(1));
      };
      const RATE = { x: 0, y: 0, gx: 0, gy: 0, glow: 0.08 };
      const aim = { x: 0, y: 0, gx: 50, gy: 50, glow: 0 }, now = { ...aim };
      let tilt = 0;
      const tiltOn = () => wide.matches && hover.matches && !still.matches;
      const step = () => {
        tilt = 0;
        RATE.x = RATE.y = fx.follow; RATE.gx = RATE.gy = fx.glowFollow;
        let moving = false;
        for (const k in aim) {
          now[k] += (aim[k] - now[k]) * RATE[k];
          if (Math.abs(aim[k] - now[k]) < (k[0] === 'g' && k !== 'glow' ? 0.05 : 0.001)) now[k] = aim[k];
          else moving = true;
        }
        if (moving) tilt = requestAnimationFrame(step);
        stage.style.setProperty('--px', now.x.toFixed(4));
        stage.style.setProperty('--py', now.y.toFixed(4));
        stage.style.setProperty('--gx', now.gx.toFixed(2) + '%');
        stage.style.setProperty('--gy', now.gy.toFixed(2) + '%');
        stage.style.setProperty('--glow', now.glow.toFixed(3));
        aberrate();
      };
      const steer = (x, y, on) => {
        aim.x = x; aim.y = y; aim.glow = on ? 1 : 0;
        if (on) { aim.gx = (x + 1) * 50; aim.gy = (y + 1) * 50; }
        if (!tilt) tilt = requestAnimationFrame(step);
      };
      stage.addEventListener('pointermove', (e) => {
        if (e.pointerType !== 'mouse' || !tiltOn()) return;
        const r = stage.getBoundingClientRect();
        const x = clamp((e.clientX - r.left) / r.width) * 2 - 1, y = clamp((e.clientY - r.top) / r.height) * 2 - 1;
        // Start the glow under the cursor rather than sliding in from wherever it faded out.
        if (now.glow < 0.01) { now.gx = (x + 1) * 50; now.gy = (y + 1) * 50; }
        steer(x, y, true);
      });
      stage.addEventListener('pointerleave', () => steer(0, 0, false));
      const settle = () => { if (!tiltOn()) steer(0, 0, false); };
      [wide, hover, still].forEach((q) => q.addEventListener('change', settle));

      // Tuning dock: parallax strength, depth vignette, and the cursor glow (blend, colour, size).
      if (window.lzDock) {
        const sec = window.lzDock.add({ id: 'hero-fx', title: 'Hero · parallax + glow', order: 0 });
        const css = document.createElement('style');
        css.textContent = `
          * { box-sizing: border-box; }
          .body { padding: 6px 12px 8px; }
          .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 0; font-size: 12px; }
          .row label { flex: 1; }
          .val { color: #9aa0aa; font-variant-numeric: tabular-nums; font-size: 11px; min-width: 38px; text-align: right; }
          input[type=range] { width: 100px; accent-color: #5aa9ff; }
          input[type=color] { width: 32px; height: 22px; border: none; background: none; padding: 0; cursor: pointer; }
          select { background: #2a2d34; color: #e6e8ec; border: 1px solid rgba(255,255,255,.08); border-radius: 6px; padding: 3px 6px; font: inherit; font-size: 12px; }
          .foot { display: flex; gap: 6px; padding: 8px 12px; }
          button { flex: 1; background: rgba(255,255,255,.07); color: #e6e8ec; border: 1px solid rgba(255,255,255,.08); border-radius: 6px; padding: 5px 8px; font: inherit; font-size: 12px; cursor: pointer; }
          button:hover { background: rgba(255,255,255,.14); }`;
        sec.root.appendChild(css);
        const num = (k, label, min, max, step, fmt = (v) => `${v}`) => ({ k, label, min, max, step, fmt });
        const ROWS = [
          num('tilt', 'Tilt', 0, 10, 0.1, (v) => `${v}°`),
          num('drift', 'Video drift', 0, 4, 0.1, (v) => `${v}%`),
          num('lab', 'Label drift', 0, 40, 1, (v) => `${v}px`),
          num('overscan', 'Overscan', 1, 1.25, 0.01, (v) => `${Math.round((v - 1) * 100)}%`),
          num('follow', 'Follow', 0.02, 0.4, 0.01),
          num('depth', 'Depth shift', 0, 15, 0.5, (v) => `${v}%`),
          num('vig', 'Depth shadow', 0, 1, 0.01, (v) => `${Math.round(v * 100)}%`),
          { k: 'glowBlend', label: 'Glow blend', options: ['color-burn', 'color-dodge', 'overlay', 'soft-light', 'screen', 'multiply', 'hard-light', 'normal'] },
          { k: 'glowColor', label: 'Glow colour', color: true },
          num('glowA', 'Glow strength', 0, 1, 0.01, (v) => `${Math.round(v * 100)}%`),
          num('glowSize', 'Glow size', 80, 900, 10, (v) => `${v}px`),
          num('glowFollow', 'Glow follow', 0.02, 1, 0.01),
          num('grain', 'Glow grain', 0, 1, 0.01, (v) => `${Math.round(v * 100)}%`),
          num('ca', 'Aberration', 0, 15, 0.5, (v) => `${v}px`),
          num('caMotion', 'Aberration on move', 0, 60, 1, (v) => `${v}px`),
        ];
        const save = () => { try { localStorage.setItem(FX_KEY, JSON.stringify(fx)); } catch (e) {} };
        const inputs = ROWS.map((row) => {
          const el = document.createElement('div'); el.className = 'row';
          const field = row.options ? `<select>${row.options.map((o) => `<option>${o}</option>`).join('')}</select>`
            : row.color ? '<input type="color">'
            : `<span class="val"></span><input type="range" min="${row.min}" max="${row.max}" step="${row.step}">`;
          el.innerHTML = `<label>${row.label}</label>${field}`;
          const input = el.querySelector('input, select'), val = el.querySelector('.val');
          const show = () => { input.value = fx[row.k]; if (val) val.textContent = row.fmt(fx[row.k]); };
          input.addEventListener('input', () => {
            fx[row.k] = row.options || row.color ? input.value : +input.value;
            show(); save(); applyFx(); aberrate();
          });
          sec.body.appendChild(el);
          return show;
        });
        inputs.forEach((f) => f());
        const copy = document.createElement('button'); copy.type = 'button'; copy.textContent = 'Copy';
        copy.onclick = () => navigator.clipboard && navigator.clipboard.writeText(JSON.stringify(fx));
        const reset = document.createElement('button'); reset.type = 'button'; reset.textContent = 'Reset';
        reset.onclick = () => { fx = { ...FX }; save(); inputs.forEach((f) => f()); applyFx(); aberrate(); };
        sec.foot.append(copy, reset);
      }
    }
  }

  // 01 Welcome carousel (desktop). Two modes (PIN):
  //   true   a horizontal-scroll section: the stage pins while the photo row glides left 1:1 with
  //          the page scroll until the last photo reaches the content's right edge, then the page
  //          carries on. The section is the stage's height plus that travel; the stage pins with its
  //          bottom on the window's bottom if it's taller, but never so high the photos are cut off.
  //   false  no pin: the section scrolls up as normal while the row slides left at the same time.
  //          It holds until a good part of the first photo is on screen (the photos' top at
  //          DRIFT_START of the way down the window), then slides until their top reaches DRIFT_END.
  //          Where the browser has scroll-driven animations (animation-timeline: view()), CSS runs
  //          this slide (.is-drift-css) in step with the scroll itself, with no script per frame;
  //          otherwise the script below sets --x a frame behind.
  // Either way the row follows the scroll position directly (no easing or smoothing).
  // Below desktop, or with reduced motion, the row is swiped / scrolled by hand instead.
  {
    const about = document.querySelector('[data-about]');
    const stage = about && about.querySelector('.about__stage');
    const carousel = about && about.querySelector('.about__carousel');
    const track = about && about.querySelector('.about__track');
    if (stage && carousel && track) {
      const wide = matchMedia('(min-width: 1024px)');
      const still = matchMedia('(prefers-reduced-motion: reduce)');
      const PIN = false, DRIFT_START = 0.6, DRIFT_END = 0;
      const NATIVE = !PIN && window.CSS && CSS.supports('animation-timeline: view()') && CSS.supports('animation-range-start: cover 40vh');
      let travel = 0, stick = 0, queued = false, on = false;
      const update = () => {
        queued = false;
        if (!on || NATIVE) return;
        const p = PIN
          ? (stick - about.getBoundingClientRect().top) / Math.max(1, travel)
          : (DRIFT_START * window.innerHeight - carousel.getBoundingClientRect().top) / (window.innerHeight * (DRIFT_START - DRIFT_END));
        track.style.setProperty('--x', `${(-Math.min(1, Math.max(0, p)) * travel).toFixed(1)}px`);
      };
      const measure = () => {
        on = wide.matches && !still.matches;
        about.classList.toggle('is-pinned', on && PIN);
        about.classList.toggle('is-drift', on && !PIN && !NATIVE);
        about.classList.toggle('is-drift-css', on && NATIVE);
        about.style.removeProperty('height'); stage.style.removeProperty('top');
        if (!on) { track.style.removeProperty('--x'); return; }
        const last = track.lastElementChild;
        const end = about.clientWidth * (1 - 0.036576) - 10;              // right rail, less the column padding
        travel = Math.max(0, last.offsetLeft + last.offsetWidth - end);
        if (NATIVE) {
          // The carousel's own trip through the window is the timeline: "cover Nvh" = N vh after its top enters at the bottom.
          track.style.setProperty('--travel', `${travel.toFixed(1)}px`);
          track.style.animationRangeStart = `cover ${((1 - DRIFT_START) * 100).toFixed(2)}vh`;
          track.style.animationRangeEnd = `cover ${((1 - DRIFT_END) * 100).toFixed(2)}vh`;
          return;
        }
        if (!PIN) { update(); return; }
        const h = stage.offsetHeight;
        stick = Math.max(Math.min(0, window.innerHeight - h), 24 - carousel.offsetTop);
        stage.style.top = `${stick}px`;
        about.style.height = `${h + travel}px`;
        update();
      };
      const queue = () => { if (!queued) { queued = true; requestAnimationFrame(update); } };
      window.addEventListener('scroll', queue, { passive: true });
      window.addEventListener('resize', measure);
      window.addEventListener('load', measure);
      wide.addEventListener('change', measure); still.addEventListener('change', measure);
      // A scroll-driven animation that starts while the load gate locks scrolling can end up frozen:
      // restart it once the gate clears.
      if (NATIVE) {
        const root = document.documentElement;
        const mo = new MutationObserver(() => {
          if (root.classList.contains('gated')) return;
          mo.disconnect();
          about.classList.remove('is-drift-css'); void track.offsetWidth; measure();
        });
        if (root.classList.contains('gated')) mo.observe(root, { attributes: true, attributeFilter: ['class'] });
      }
      measure();
    }
  }

  // Carousels (News, Engineer Center): arrows step by one card (card width + 20px gap).
  // [data-scrub] (Engineer Center, desktop, as Route 1v3): no pin — the cards drift left as the
  // section passes through the window (its top at the bottom of the screen → its bottom at the
  // top), so the last card ends on the content's right edge; the arrows nudge on top of that.
  document.querySelectorAll('[data-carousel]').forEach((root) => {
    const track = root.querySelector('[data-track]');
    const prev = root.querySelector('[data-prev]');
    const next = root.querySelector('[data-next]');
    if (!track || !prev || !next) return;
    const step = () => {
      const card = track.firstElementChild;
      return card ? card.getBoundingClientRect().width + 20 : 444;
    };
    const section = root.closest('section') || root;
    const canScrub = root.hasAttribute('data-scrub');
    const SPEED = 0.25; // drift rate vs Route 1v3 (a quarter): the cards cover a quarter of the track while the section passes; the arrows reach the rest
    let travel = 0, nudge = 0, x = 0, ticking = false;
    const scrub = () => root.classList.contains('is-scrub');
    const sync = () => {
      if (scrub()) { prev.disabled = x <= 1; next.disabled = x >= travel - 1; }
      else {
        prev.disabled = track.scrollLeft <= 1;
        next.disabled = track.scrollLeft + track.clientWidth >= track.scrollWidth - 1;
      }
    };
    const update = () => {
      ticking = false;
      if (!scrub()) { sync(); return; }
      const r = section.getBoundingClientRect();
      const p = Math.min(1, Math.max(0, (innerHeight - r.top) / (innerHeight + r.height)));
      x = Math.min(travel, Math.max(0, p * travel * SPEED + nudge));
      track.style.setProperty('--x', `${-x}px`);
      sync();
    };
    const measure = () => {
      root.classList.remove('is-scrub');
      track.style.removeProperty('--x');
      track.scrollLeft = 0;
      travel = 0;
      if (canScrub && innerWidth >= 1024 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        root.classList.add('is-scrub');
        // The track bleeds to the page edge; the last card should stop at the content edge
        // (right rule − column pad).
        const css = getComputedStyle(root);
        const edge = innerWidth - track.getBoundingClientRect().right
          + parseFloat(css.getPropertyValue('--rail-r')) / 100 * document.documentElement.clientWidth
          + (parseFloat(css.getPropertyValue('--col-pad')) || 0);
        travel = Math.max(0, track.scrollWidth - track.clientWidth + edge);
      }
      update();
    };
    const go = (dir) => {
      if (!scrub()) { track.scrollBy({ left: dir * step() }); return; }
      const before = x;
      nudge += dir * step();
      track.classList.add('is-nudging');
      update();
      nudge += x - before - dir * step(); // keep the nudge within what was actually used
      clearTimeout(go.t);
      go.t = setTimeout(() => track.classList.remove('is-nudging'), 600);
    };
    prev.addEventListener('click', () => go(-1));
    next.addEventListener('click', () => go(1));
    if (canScrub) addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
    addEventListener('resize', () => { nudge = 0; measure(); });
    addEventListener('load', measure);
    track.addEventListener('scroll', sync, { passive: true });
    measure();
  });

  // Products column rules draw downward with scroll. They start (length 0) as the first
  // product image comes into view (its top at START_AT of the window height) and are full
  // length END_EARLY window heights before the next section enters the bottom of the
  // window. The middle two lines lead and the outer two follow STAGGER behind; all four
  // finish together.
  const rules = document.querySelector('[data-rules-reveal]');
  const startEl = document.querySelector('.product__media');
  const endEl = document.querySelector('.products + *'); // whatever section follows What we make
  if (rules && startEl && endEl && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const STAGGER = 0.1; // fraction of the scroll range the outer lines trail by
    const START_AT = 0.85, END_EARLY = 0.6;
    const ORDER = [1, 0, 0, 1]; // lines left→right: 0 = leads, 1 = trails
    const clamp = (v) => Math.min(1, Math.max(0, v));
    let queued = false;
    const update = () => {
      queued = false;
      const y = window.scrollY;
      const start = startEl.getBoundingClientRect().top + y - START_AT * window.innerHeight;
      const end = endEl.getBoundingClientRect().top + y - (1 + END_EARLY) * window.innerHeight;
      const p = end > start ? (y - start) / (end - start) : (y >= start ? 1 : 0);
      for (let i = 0; i < 4; i++) {
        rules.style.setProperty('--p' + (i + 1), clamp((p - STAGGER * ORDER[i]) / (1 - STAGGER)).toFixed(4));
      }
    };
    const queue = () => { if (!queued) { queued = true; requestAnimationFrame(update); } };
    window.addEventListener('scroll', queue, { passive: true });
    window.addEventListener('resize', queue);
    window.addEventListener('load', queue);
    update();
  }

  // 03 Proof. Four illustrations (ported from the "LayerZero illustrations" artifact),
  // each a draw(ms) function over its own timeline: 0 = start state, dur = finished. A
  // cell plays (drawing + odometer roll on its number) once half of it is in view,
  // resets when it's fully off screen, and replays on hover once it has finished.
  // Timing: the drawing's whole timeline is squeezed (or stretched) to finish when its
  // number does (speed 1×), through an easing curve. Both are tunable per illustration
  // in the tuning dock (dock.js; Return shows / hides it), saved in this browser.
  // Reduced motion: everything shows finished. The globe needs d3 + topojson + the
  // land outlines (assets/land.json), loaded when the section comes within a screen.
  const proof = document.querySelector('.proof');
  if (proof) {
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const NS = 'http://www.w3.org/2000/svg';
    const el = (tag, parent, attrs = {}) => {
      const e = document.createElementNS(NS, tag);
      Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, v));
      if (parent) parent.appendChild(e);
      return e;
    };
    const clamp01 = (v) => Math.min(1, Math.max(0, v));
    const inOut = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
    const bezier = (x1, y1, x2, y2) => (t) => {
      let lo = 0, hi = 1, u = t;
      for (let k = 0; k < 20; k++) {
        u = (lo + hi) / 2;
        const x = 3 * (1 - u) ** 2 * u * x1 + 3 * (1 - u) * u * u * x2 + u ** 3;
        if (x < t) lo = u; else hi = u;
      }
      return 3 * (1 - u) ** 2 * u * y1 + 3 * (1 - u) * u * u * y2 + u ** 3;
    };
    const f = (n) => n.toFixed(2);

    // Timeline 2001–2026: an arrow rises through square frames (one per milestone,
    // sized by date) that fade in as the arrow reaches them. Parallel projection, in Figma px (the projection is fitted to the frame).
    const timeline = (svg) => {
      const part = (n) => svg.querySelector(`[data-part="${n}"]`);
      const M = [
        { y: 2001, lab: ['Founding'], x: 585.9, top: 296.2 },
        { y: 2011, lab: ['Product line', 'expansion'], x: 548.3, top: 163.8 },
        { y: 2019, lab: ['Breakthrough', 'STS tech'], x: 707.7, top: 241.5 },
        { y: 2026, lab: ['Manufacturing', 'scale-up'], x: 651.3, top: 89.3 },
      ];
      const S = [-4, 0, 1.2], E = [4, 2.6, -1.2], NODE = 0.09, ZOOM = 38.6, CX = 687.2, CY = 210.4;
      const SMIN = 0.6, SMAX = 1.68, END = 1.2, DUR = 6000;
      const P = (t) => S.map((s, i) => s + (E[i] - s) * t);
      const hl = Math.hypot(E[0] - S[0], E[2] - S[2]), U = [-(E[2] - S[2]) / hl, 0, (E[0] - S[0]) / hl], V = [0, 1, 0];
      const MID = P(0.58), yaw = -25 * Math.PI / 180, pitch = 9 * Math.PI / 180;
      const rot = (p) => {
        const x0 = p[0] - MID[0], y0 = p[1] - MID[1], z0 = p[2] - MID[2];
        const x1 = x0 * Math.cos(yaw) - z0 * Math.sin(yaw), z1 = x0 * Math.sin(yaw) + z0 * Math.cos(yaw);
        return [x1, y0 * Math.cos(pitch) - z1 * Math.sin(pitch), y0 * Math.sin(pitch) + z1 * Math.cos(pitch)];
      };
      const proj = (p) => { const r = rot(p); return [CX + ZOOM * r[0], CY - ZOOM * r[1]]; };
      const pt = (p) => { const q = proj(p); return f(q[0]) + ' ' + f(q[1]); };
      const corners = (C, r) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => C.map((v, i) => v + (a * U[i] + b * V[i]) * r));
      const poly = (cs) => 'M' + cs.map(pt).join('L') + 'Z';
      M.forEach((m, i) => {
        m.t = (m.y - 2001) / 25;
        m.r = SMIN + (SMAX - SMIN) * i / (M.length - 1);
        m.depth = rot(P(m.t))[2];
        m.plane = el('path', part('planes'), { fill: 'rgba(0,0,0,0.05)', stroke: 'currentColor', 'stroke-width': 0.75, 'stroke-dasharray': '2 2' });
        m.plane.setAttribute('d', poly(corners(P(m.t), m.r)));
        m.node = el('path', part('nodes'));
        if (i < M.length - 1) m.arc = el('path', part('arcs'));
        m.g = el('g', part('labels'));
        el('text', m.g, { x: m.x, y: m.top + 10, fill: 'rgba(0,0,0,0.85)' }).textContent = m.y;
        m.lab.forEach((s, j) => { el('text', m.g, { x: m.x, y: m.top + 27 + j * 13, fill: '#7e7e7e' }).textContent = s.toUpperCase(); });
      });
      [...M].sort((p, q) => q.depth - p.depth).forEach((m) => part('planes').appendChild(m.plane));
      const line = part('line'), head = part('head');
      return {
        dur: DUR,
        draw(ms) {
          const tip = clamp01(ms / DUR) * END;
          let l = 'M' + pt(S);
          for (let k = 1; k <= 40; k++) l += 'L' + pt(P(tip * k / 40));
          line.setAttribute('d', tip > 0.001 ? l : '');
          if (tip >= END - 1e-4) {
            const a = proj(P(END - 0.03)), b = proj(P(END)), ang = Math.atan2(b[1] - a[1], b[0] - a[0]), L = 8;
            const h = (s) => [b[0] - L * Math.cos(ang + s), b[1] - L * Math.sin(ang + s)], h1 = h(0.45), h2 = h(-0.45);
            head.setAttribute('d', `M${f(h1[0])} ${f(h1[1])}L${f(b[0])} ${f(b[1])}L${f(h2[0])} ${f(h2[1])}`);
          } else head.setAttribute('d', '');
          M.forEach((m, i) => {
            const on = tip >= m.t - 1e-4, C = P(m.t);
            m.node.setAttribute('d', on ? poly(corners(C, NODE)) : '');
            m.plane.setAttribute('opacity', on ? Math.min(1, (tip - m.t) * 6).toFixed(3) : 0);
            m.g.setAttribute('opacity', on ? Math.min(1, (tip - m.t) * 10 + 0.2) : 0);
            if (m.arc) {
              const n = M[i + 1], fr = clamp01((tip - m.t) / (n.t - m.t)), A = P(m.t), B = P(n.t), H = 0.45 + (n.t - m.t);
              let d = '';
              const N = Math.max(1, Math.round(40 * fr));
              for (let j = 0; j <= N; j++) {
                const u = fr * j / N, Q = A.map((a, x) => a + (B[x] - a) * u);
                Q[1] += H * Math.sin(Math.PI * u);
                d += (j ? 'L' : 'M') + pt(Q);
              }
              m.arc.setAttribute('d', fr > 0 ? d : '');
            }
          });
        },
      };
    };

    // Transfer dial: 0–20 ms half dial; the copper wedge sweeps to 4 ms, then a dotted
    // line fades in at one 60 Hz cycle (16.7 ms). Artifact units (viewBox scales it).
    const dial = (svg) => {
      const part = (n) => svg.querySelector(`[data-part="${n}"]`);
      const cx = 340, cy = 340, RO = 250, RI = 220, MAX = 20, VAL = 4, CYC = 16.7, SWEEP = 1800, FADE = 500;
      const at = (r, ms) => { const a = Math.PI * (1 - ms / MAX); return [cx + r * Math.cos(a), cy - r * Math.sin(a)]; };
      part('band').setAttribute('d', `M${cx - RO} ${cy}A${RO} ${RO} 0 0 1 ${cx + RO} ${cy}L${cx + RI} ${cy}A${RI} ${RI} 0 0 0 ${cx - RI} ${cy}Z`);
      part('hub').setAttribute('d', `M${cx - 11} ${cy}A11 11 0 0 1 ${cx + 11} ${cy}Z`);
      for (let i = 0; i <= MAX; i++) {
        const a = at(RI, i), b = at(i % 5 ? RI + 12 : RO, i);
        el('line', part('ticks'), { x1: f(a[0]), y1: f(a[1]), x2: f(b[0]), y2: f(b[1]) });
      }
      [[0, '00 MS'], [5, '05'], [10, '10'], [15, '15'], [20, '20']].forEach(([v, s]) => {
        const p = at(192, v), edge = v === 0 || v === MAX;
        el('text', part('labels'), { x: f(v === 0 ? p[0] + 8 : p[0]), y: f(edge ? cy - 26 : p[1] + 5), fill: 'currentColor' }).textContent = s;
      });
      const ray = (id, p) => { const e = part(id); e.setAttribute('x1', cx); e.setAttribute('y1', cy); e.setAttribute('x2', f(p[0])); e.setAttribute('y2', f(p[1])); return e; };
      return {
        dur: SWEEP + FADE,
        draw(ms) {
          const p = inOut(clamp01(ms / SWEEP)), c = clamp01((ms - SWEEP) / FADE);
          const v = VAL * p, N = Math.max(1, Math.round(40 * p));
          let d = `M${cx} ${cy}L${cx - RI} ${cy}`;
          for (let k = 1; k <= N; k++) { const q = at(RI, v * k / N); d += `L${f(q[0])} ${f(q[1])}`; }
          part('wedge').setAttribute('d', p > 0 ? d + 'Z' : '');
          ray('needle', at(RI, v));
          ray('cycle', at(RI, CYC)).setAttribute('opacity', c);
        },
      };
    };

    // Time-scale zoom: 1 s (60 cycles) → one 16.7 ms cycle → a ~4 ms transfer → one
    // 10 µs tick. Each bar's copper slice is to scale (the transfer and the tick are
    // widened to stay visible); a funnel carries each slice out to the next bar.
    // In Figma px. Four parts, one per bar: the funnel leading into it (bars 2–4), its
    // outline and its copper slice, all drawn together from one 0–1 progress. The play
    // loop gives each part its own run along the easing curve, staggered (dock: Stagger).
    const zoom = (svg) => {
      const part = (n) => svg.querySelector(`[data-part="${n}"]`);
      const TOP = 786.78, H = 193.73, W = 30.25, X = [530.17, 616.42, 702.67, 788.92];
      const SLICE = [[881.63, 4.05], [837.06, 93.16], [883.18, 1.2], [TOP, H]];
      const LABELS = [['1S', '60 CYCLES'], ['16.7MS', '1 CYCLE'], ['~4MS', 'TRANSFER'], ['10 µS', 'ONE TICK']];
      const bars = X.map((x, i) => {
        const g = el('g', part('bars'));
        el('text', g, { x: x + 0.3, y: 745.9, class: 'pa-label', fill: 'rgba(0,0,0,0.85)' }).textContent = LABELS[i][0];
        el('text', g, { x: x + 0.3, y: 758.9, class: 'pa-label', fill: 'rgba(0,0,0,0.55)' }).textContent = LABELS[i][1];
        el('rect', g, { x: x + 0.625, y: TOP, width: W - 1.25, height: H, rx: 3, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.25 });
        const slice = el('rect', part('bars'), { x: x + 0.625, width: W - 1.25, class: 'pa-copper' });
        return { g, slice };
      });
      const funnels = [0, 1, 2].map((i) => {
        const x0 = X[i] + W, x1 = X[i + 1], [sy, sh] = SLICE[i];
        const g = el('g', part('funnels'));
        const fill = el('path', g, { d: `M${x0} ${sy}L${x1} ${TOP}L${x1} ${TOP + H}L${x0} ${sy + sh}Z`, class: 'pa-fill' });
        const a = el('line', g, { x1: x0, y1: sy, stroke: 'currentColor', 'stroke-dasharray': '1.5 2.5' });
        const b = el('line', g, { x1: x0, y1: sy + sh, stroke: 'currentColor', 'stroke-dasharray': '1.5 2.5' });
        return { fill, lines: [[a, x1, TOP, sy], [b, x1, TOP + H, sy + sh]], x0 };
      });
      // k: the part's eased progress (may overshoot 0–1 with a "back" curve).
      const drawPart = (i, k) => {
        const b = bars[i], [sy, sh] = SLICE[i], hk = Math.max(0, k);
        b.g.setAttribute('opacity', clamp01(k / 0.7));
        b.slice.setAttribute('y', f(sy + sh / 2 - sh * hk / 2));
        b.slice.setAttribute('height', f(sh * hk));
        const fn = funnels[i - 1];
        if (!fn) return;
        fn.lines.forEach(([ln, x1, y1, y0]) => {
          ln.setAttribute('x2', f(fn.x0 + (x1 - fn.x0) * k));
          ln.setAttribute('y2', f(y0 + (y1 - y0) * k));
          ln.setAttribute('opacity', k > 0 ? 1 : 0);
        });
        fn.fill.setAttribute('opacity', clamp01((k - 0.4) / 0.6));
      };
      return {
        dur: 1,
        parts: bars.length,
        drawParts(ks) { ks.forEach((k, i) => drawPart(i, k)); },
        draw(ms) { bars.forEach((_, i) => drawPart(i, clamp01(ms))); }, // whole drawing at one progress (start / end states)
      };
    };

    // Globe: orthographic, zoomed 1.65× inside a fixed circle; turns 40° to settle on
    // North America, with a square in each US state with installations. Draws nothing
    // until d3, topojson and the land outlines have loaded (ready() then redraws).
    const globe = (svg) => {
      const part = (n) => svg.querySelector(`[data-part="${n}"]`);
      const SITES = [[-119.5, 37.2], [-111.7, 34.3], [-99.3, 31.5], [-81.6, 28.2], [-82.8, 40.3], [-79.4, 35.5], [-78.8, 37.5],
        [-76.9, 39.25], [-75.45, 38.95], [-74.55, 40.25], [-75.5, 42.9], [-72.7, 41.6], [-71.9, 42.35]];
      const R = 285, CX = 330, CY = 370, ZM = 1.65, SZ = 13.5, DUR = 3200;
      const END = [97, -33, 0], START = [END[0] - 40, END[1] + 25 * (40 / 160), 0];
      const marks = SITES.map(() => el('rect', part('marks'), { width: SZ, height: SZ }));
      let geo = null;
      return {
        dur: DUR,
        ready(d3, land) {
          const proj = d3.geoOrthographic().translate([CX, CY]).scale(R * ZM)
            .clipAngle(Math.acos(1 / ZM) * 180 / Math.PI + 2).precision(0.3);
          geo = { d3, land, proj, path: d3.geoPath(proj) };
        },
        draw(ms) {
          if (!geo) return;
          const e = inOut(clamp01(ms / DUR)), r = START.map((s, i) => s + (END[i] - s) * e);
          geo.proj.rotate(r);
          part('land').setAttribute('d', geo.path(geo.land));
          const c = [-r[0], -r[1]];
          SITES.forEach((s, i) => {
            const p = geo.proj(s), vis = geo.d3.geoDistance(s, c) < Math.PI / 2 - 0.01;
            marks[i].setAttribute('x', f(p[0] - SZ / 2));
            marks[i].setAttribute('y', f(p[1] - SZ / 2));
            marks[i].setAttribute('display', vis ? '' : 'none');
          });
        },
      };
    };

    const makers = { timeline, dial, zoom, globe };
    const span = (cls, text) => {
      const e = document.createElement('span');
      if (cls) e.className = cls;
      if (text != null) e.textContent = text;
      return e;
    };
    const cells = [...proof.querySelectorAll('[data-proof]')].map((cell) => {
      const art = makers[cell.dataset.proof](cell.querySelector('svg'));
      const c = { cell, art, id: cell.dataset.proof, strips: [], raf: 0, t0: 0, ms: 0, playing: false, inView: false };
      // Odometer: split the number into digit windows (see the .digit CSS).
      const num = cell.querySelector('.stat__num');
      const m = !reduced && num && num.textContent.match(/^(\D*)(\d+)(.*)$/s);
      if (m) {
        const [text, prefix, digits, suffix] = m;
        num.textContent = '';
        num.classList.add('is-rolling');
        const parts = [];
        if (prefix) parts.push(span('', prefix));
        c.strips = [...digits].map((ch, i) => {
          const stop = i * 10 + Number(ch); // rightmost digits spin extra full turns
          const digit = span('digit'), strip = span('digit__strip');
          for (let n = 0; n <= stop; n++) strip.append(span('', String(n % 10)));
          digit.append(strip);
          parts.push(digit);
          return { strip, stop, delay: (digits.length - 1 - i) * 90 };
        });
        if (suffix.trim()) parts.push(span('', suffix));
        parts.forEach((p) => p.setAttribute('aria-hidden', 'true'));
        num.append(...parts, span('sr-only', text.trim()));
      }
      // When the number lands: 150ms lead + the leftmost digit's stagger + the 1.8s roll (see .digit__strip).
      c.base = 150 + Math.max(0, c.strips.length - 1) * 90 + 1800;
      return c;
    });

    // Timing per illustration: speed (1× = lands with its number) and an easing curve
    // (cubic-bezier) applied to the drawing's whole timeline. Linear keeps the drawing's
    // own pacing. Presets are the standard easings.net set; the dock can also drag a custom curve.
    const PRESETS = [
      ['linear', 'Linear', [0, 0, 1, 1]],
      ['sineIn', 'Sine in', [0.12, 0, 0.39, 0]], ['sineOut', 'Sine out', [0.61, 1, 0.88, 1]], ['sineInOut', 'Sine in-out', [0.37, 0, 0.63, 1]],
      ['quadIn', 'Quad in', [0.11, 0, 0.5, 0]], ['quadOut', 'Quad out', [0.5, 1, 0.89, 1]], ['quadInOut', 'Quad in-out', [0.45, 0, 0.55, 1]],
      ['cubicIn', 'Cubic in', [0.32, 0, 0.67, 0]], ['cubicOut', 'Cubic out', [0.33, 1, 0.68, 1]], ['cubicInOut', 'Cubic in-out', [0.65, 0, 0.35, 1]],
      ['quartIn', 'Quart in', [0.5, 0, 0.75, 0]], ['quartOut', 'Quart out', [0.25, 1, 0.5, 1]], ['quartInOut', 'Quart in-out', [0.76, 0, 0.24, 1]],
      ['quintIn', 'Quint in', [0.64, 0, 0.78, 0]], ['quintOut', 'Quint out', [0.22, 1, 0.36, 1]], ['quintInOut', 'Quint in-out', [0.83, 0, 0.17, 1]],
      ['expoIn', 'Expo in', [0.7, 0, 0.84, 0]], ['expoOut', 'Expo out (number roll)', [0.16, 1, 0.3, 1]], ['expoInOut', 'Expo in-out', [0.87, 0, 0.13, 1]],
      ['circIn', 'Circ in', [0.55, 0, 1, 0.45]], ['circOut', 'Circ out', [0, 0.55, 0.45, 1]], ['circInOut', 'Circ in-out', [0.85, 0, 0.15, 1]],
      ['backIn', 'Back in', [0.36, 0, 0.66, -0.56]], ['backOut', 'Back out', [0.34, 1.56, 0.64, 1]], ['backInOut', 'Back in-out', [0.68, -0.6, 0.32, 1.6]],
    ];
    const LEGACY = { linear: 'linear', number: 'expoOut', out: 'quintOut', inOut: 'cubicInOut', in: 'circIn' }; // older saved names
    const presetCurve = (key) => (PRESETS.find((p) => p[0] === key) || PRESETS[0])[2].slice();
    const presetFor = (curve) => (PRESETS.find((p) => p[2].every((v, i) => Math.abs(v - curve[i]) < 1e-3)) || ['custom'])[0];
    const validCurve = (v) => Array.isArray(v) && v.length === 4 && v.every((n) => Number.isFinite(+n)) && +v[0] >= 0 && +v[0] <= 1 && +v[2] >= 0 && +v[2] <= 1;
    // Defaults (tuned in the dock, 2026-11-11). Unlisted illustrations: 1×, Linear.
    const TIMING_DEFAULTS = {
      timeline: { speed: 1.05, curve: [0.38, 0.01, 0.67, 0.99] },
      dial: { speed: 1, curve: presetCurve('linear') },
      zoom: { speed: 1.15, curve: [0.49, 0.02, 0.69, 1], stagger: 0.65 }, // curve: each bar's own run
      globe: { speed: 1.25, curve: [0.44, 0, 0.66, 0.99] },
    };
    const defaultsFor = (id) => {
      const d = TIMING_DEFAULTS[id] || { speed: 1, curve: presetCurve('linear') };
      const out = { speed: d.speed, curve: d.curve.slice() };
      if (d.stagger != null) out.stagger = d.stagger;
      return out;
    };
    const TIMING_KEY = 'lz-tune.r2v3.proof';
    const timing = {};
    let savedTiming = null;
    try { savedTiming = JSON.parse(localStorage.getItem(TIMING_KEY)); } catch (e) {}
    cells.forEach((c) => {
      const v = (savedTiming && savedTiming[c.id]) || {}, d = defaultsFor(c.id);
      timing[c.id] = {
        speed: +v.speed > 0 ? +v.speed : d.speed,
        curve: validCurve(v.curve) ? v.curve.map(Number) : LEGACY[v.ease] ? presetCurve(LEGACY[v.ease]) : d.curve,
      };
      // Staged drawings (zoom): Stagger = how far into one part's run the next part starts
      // (0 = all together, 1 = one after another).
      if (c.art.parts) timing[c.id].stagger = +v.stagger >= 0 && +v.stagger <= 1 ? +v.stagger : (d.stagger != null ? d.stagger : 0.5);
    });
    const easeFns = {};
    const easeOf = (id) => {
      const k = timing[id].curve.join(',');
      if (!easeFns[id] || easeFns[id].k !== k) easeFns[id] = { k, fn: bezier(...timing[id].curve) };
      return easeFns[id].fn;
    };
    const saveTiming = () => { try { localStorage.setItem(TIMING_KEY, JSON.stringify(timing)); } catch (e) {} };
    const runMs = (c) => c.base / timing[c.id].speed;

    const show = (c, ms) => { c.ms = ms; c.art.draw(ms); };
    const reset = (c) => {
      cancelAnimationFrame(c.raf);
      c.playing = false;
      show(c, 0);
      c.strips.forEach(({ strip }) => { strip.style.transition = 'none'; strip.style.transform = 'translateY(0)'; });
    };
    const play = (c) => {
      reset(c);
      void c.cell.offsetHeight; // commit the odometer's start state
      c.strips.forEach(({ strip, stop, delay }) => {
        strip.style.transition = '';
        strip.style.transitionDelay = `${150 + delay}ms`;
        strip.style.transform = `translateY(${-stop}em)`;
      });
      c.playing = true;
      c.t0 = performance.now();
      const tick = (now) => {
        const u = Math.min(1, (now - c.t0) / runMs(c));
        if (c.art.parts) {
          // Each part runs the curve over its own slice of the run, the next starting `stagger` of the way in.
          const n = c.art.parts, st = timing[c.id].stagger, d = 1 / (1 + (n - 1) * st);
          const local = Array.from({ length: n }, (_, i) => clamp01((u - i * st * d) / d));
          c.art.drawParts(local.map((p) => (p > 0 ? easeOf(c.id)(p) : 0)));
          // The graph's dot follows the part that's currently drawing.
          if (c.onTick) c.onTick(u < 1 ? local.find((p) => p < 1) : 1);
        } else {
          show(c, Math.max(0, easeOf(c.id)(u)) * c.art.dur);
          if (c.onTick) c.onTick(u);
        }
        if (u < 1) c.raf = requestAnimationFrame(tick);
        else { c.playing = false; if (c.onTick) c.onTick(null); }
      };
      c.raf = requestAnimationFrame(tick);
    };

    // Globe libraries + land, loaded once the section is within a screen of the window.
    let globeLoading = false;
    const loadGlobe = () => {
      const c = cells.find((x) => x.cell.dataset.proof === 'globe');
      if (!c || globeLoading) return;
      globeLoading = true;
      const script = (src) => new Promise((res, rej) => {
        const s = document.createElement('script');
        s.src = src; s.onload = res; s.onerror = rej;
        document.head.appendChild(s);
      });
      Promise.all([
        script('https://cdnjs.cloudflare.com/ajax/libs/d3/7.8.5/d3.min.js')
          .then(() => script('https://cdnjs.cloudflare.com/ajax/libs/topojson/3.0.2/topojson.min.js')),
        fetch('assets/land.json').then((r) => r.json()),
      ]).then(([, topo]) => {
        c.art.ready(window.d3, window.topojson.feature(topo, topo.objects.land));
        show(c, c.ms); // catch up with wherever its timeline is
      }).catch(() => {});
    };

    // Tuning dock section, per illustration: Speed, an easing preset, and a curve graph
    // (drag the two handles; a dot runs along the curve while it plays) with its
    // cubic-bezier() values, which can also be typed in. Play previews it.
    if (window.lzDock && !proof.closest('[data-parked]')) { // 2v3: no panel while Proof is parked
      const NAMES = { timeline: '25 yrs · Timeline', dial: '<4 ms · Dial', zoom: '10 µs · Zoom', globe: '1000s · Globe' };
      const sec = window.lzDock.add({ id: 'proof-timing', title: 'Proof · illustration timing', order: 0 });
      const css = document.createElement('style');
      css.textContent = `
        * { box-sizing: border-box; }
        button { background: rgba(255,255,255,.07); color: #e6e8ec; border: 1px solid rgba(255,255,255,.08); border-radius: 6px; padding: 5px 8px; font: inherit; font-size: 12px; cursor: pointer; }
        button:hover { background: rgba(255,255,255,.14); }
        .body { padding: 4px 12px 8px; }
        .grp { padding: 8px 0 10px; border-bottom: 1px solid rgba(255,255,255,.08); }
        .grp:last-child { border-bottom: 0; }
        .ghead { display: flex; align-items: center; justify-content: space-between; margin-bottom: 4px; font-weight: 600; font-size: 12px; }
        .ghead button { padding: 2px 8px; font-size: 11px; }
        .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 3px 0; font-size: 12px; }
        .row label { flex: 1; }
        .row .val { color: #9aa0aa; font-variant-numeric: tabular-nums; white-space: nowrap; font-size: 11px; }
        input[type=range] { width: 92px; accent-color: #5aa9ff; }
        select { background: #2a2d34; color: #e6e8ec; border: 1px solid rgba(255,255,255,.12); border-radius: 6px; font: inherit; font-size: 12px; padding: 3px 4px; width: 150px; }
        .graph { display: block; width: 100%; height: auto; margin-top: 6px; touch-action: none; user-select: none; }
        .grp:not(.is-open) .graph, .grp:not(.is-open) .bz { display: none; }
        .gname { all: unset; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
        .gname::after { content: ''; width: 6px; height: 6px; border-right: 1.5px solid #9aa0aa; border-bottom: 1.5px solid #9aa0aa; transform: rotate(-45deg); }
        .grp.is-open .gname::after { transform: rotate(45deg); }
        .graph .h { cursor: grab; }
        .graph .h:active { cursor: grabbing; }
        .bz { width: 100%; margin-top: 4px; background: #2a2d34; color: #e6e8ec; border: 1px solid rgba(255,255,255,.12); border-radius: 6px; font: 10.5px ui-monospace, Menlo, monospace; padding: 4px 6px; }
        .bz.bad { border-color: #e5484d; }
        .note { color: #9aa0aa; font-size: 11px; padding: 6px 0 2px; }
        .foot { display: flex; gap: 6px; padding: 8px 12px; }
        .foot button { flex: 1; }`;
      sec.root.appendChild(css);
      const SVGNS = 'http://www.w3.org/2000/svg';
      // Graph: the 0–1 unit square drawn true (U px on both axes), with room above and
      // below it for "back" overshoots (y −0.45 to 1.45).
      const U = 120, GW = 216, Y0 = -0.45, Y1 = 1.45, PADY = 8, GH = (Y1 - Y0) * U + 2 * PADY, PADX = (GW - U) / 2;
      const gx = (x) => PADX + x * U, gy = (y) => GH - PADY - (y - Y0) * U;
      const fromPx = (px, py) => [(px - PADX) / U, Y0 + (GH - PADY - py) / U];
      const r2 = (n) => Math.round(n * 100) / 100;
      const syncs = [];
      cells.forEach((c) => {
        const t = timing[c.id];
        const grp = document.createElement('div'); grp.className = 'grp';
        grp.innerHTML = `<div class="ghead"><button type="button" class="gname" title="Show / hide the curve"></button><button type="button">Play</button></div>
          <div class="row"><label>Speed</label><span class="val"></span><input type="range" min="0.25" max="3" step="0.05"></div>
          <div class="row"><label>Easing</label><select></select></div>
          ${c.art.parts ? '<div class="row stg"><label>Stagger</label><span class="val"></span><input type="range" min="0" max="1" step="0.05"></div>' : ''}
          <svg class="graph" viewBox="0 0 ${GW} ${GH}">
            <rect x="${gx(0)}" y="${gy(1)}" width="${gx(1) - gx(0)}" height="${gy(0) - gy(1)}" fill="rgba(255,255,255,.03)" stroke="rgba(255,255,255,.14)"/>
            <line x1="${gx(0)}" y1="${gy(0)}" x2="${gx(1)}" y2="${gy(1)}" stroke="rgba(255,255,255,.12)" stroke-dasharray="3 3"/>
            <line class="a1" stroke="#9aa0aa"/><line class="a2" stroke="#9aa0aa"/>
            <path class="curve" fill="none" stroke="#5aa9ff" stroke-width="2"/>
            <circle class="dot" r="3.5" fill="#d3633d" display="none"/>
            <circle class="h h1" r="6" fill="#e6e8ec" stroke="#1b1d22" stroke-width="1.5"/>
            <circle class="h h2" r="6" fill="#e6e8ec" stroke="#1b1d22" stroke-width="1.5"/>
          </svg>
          <input class="bz" spellcheck="false" aria-label="cubic-bezier values">`;
        grp.querySelector('.gname').textContent = NAMES[c.id] || c.id;
        if (!sec.body.querySelector('.grp')) grp.classList.add('is-open'); // first one starts open
        // One curve open at a time; opening one closes the others.
        const setOpen = (open) => {
          sec.body.querySelectorAll('.grp').forEach((g) => g.classList.remove('is-open'));
          grp.classList.toggle('is-open', open);
        };
        grp.querySelector('.gname').onclick = () => setOpen(!grp.classList.contains('is-open'));
        const range = grp.querySelector('input[type=range]'), sel = grp.querySelector('select'), val = grp.querySelector('.val');
        const stg = grp.querySelector('.stg input'), stgVal = grp.querySelector('.stg .val');
        const svg = grp.querySelector('.graph'), bz = grp.querySelector('.bz'), dot = svg.querySelector('.dot');
        const h = [svg.querySelector('.h1'), svg.querySelector('.h2')], arms = [svg.querySelector('.a1'), svg.querySelector('.a2')];
        sel.add(new Option('Custom', 'custom'));
        PRESETS.forEach(([k, label]) => sel.add(new Option(label, k)));
        const drawGraph = () => {
          const [x1, y1, x2, y2] = t.curve, fn = easeOf(c.id);
          let d = '';
          for (let i = 0; i <= 60; i++) { const u = i / 60; d += (i ? 'L' : 'M') + gx(u).toFixed(1) + ' ' + gy(fn(u)).toFixed(1); }
          svg.querySelector('.curve').setAttribute('d', d);
          [[x1, y1, 0, 0], [x2, y2, 1, 1]].forEach(([x, y, ax, ay], i) => {
            h[i].setAttribute('cx', gx(x)); h[i].setAttribute('cy', gy(y));
            arms[i].setAttribute('x1', gx(ax)); arms[i].setAttribute('y1', gy(ay));
            arms[i].setAttribute('x2', gx(x)); arms[i].setAttribute('y2', gy(y));
          });
        };
        const sync = () => {
          range.value = t.speed;
          val.textContent = `${t.speed.toFixed(2)}× · ${(runMs(c) / 1000).toFixed(2)}s`;
          if (stg) {
            stg.value = t.stagger;
            const each = runMs(c) / (1 + (c.art.parts - 1) * t.stagger);
            stgVal.textContent = `${t.stagger.toFixed(2)} · ${(each / 1000).toFixed(2)}s each`;
          }
          sel.value = presetFor(t.curve);
          if (document.activeElement !== bz && sec.root.activeElement !== bz) bz.value = `cubic-bezier(${t.curve.map(r2).join(',')})`;
          bz.classList.remove('bad');
          drawGraph();
        };
        c.onTick = (u) => {
          if (u == null) { dot.setAttribute('display', 'none'); return; }
          dot.setAttribute('display', '');
          dot.setAttribute('cx', gx(u)); dot.setAttribute('cy', gy(easeOf(c.id)(u)));
        };
        range.addEventListener('input', () => { t.speed = +range.value; sync(); saveTiming(); });
        range.addEventListener('change', () => play(c));
        if (stg) {
          stg.addEventListener('input', () => { t.stagger = +stg.value; sync(); saveTiming(); });
          stg.addEventListener('change', () => play(c));
        }
        // Picking an easing (Custom included) opens this illustration's curve, so it's there to drag.
        sel.addEventListener('change', () => {
          setOpen(true);
          if (sel.value !== 'custom') { t.curve = presetCurve(sel.value); sync(); saveTiming(); play(c); }
        });
        bz.addEventListener('change', () => {
          const n = (bz.value.match(/-?\d*\.?\d+/g) || []).map(Number);
          if (validCurve(n)) { t.curve = n; sync(); saveTiming(); play(c); } else bz.classList.add('bad');
        });
        // Drag a handle: x stays within 0–1 (a curve can't go back in time), y may overshoot.
        h.forEach((el, i) => {
          el.addEventListener('pointerdown', (e) => { el.setPointerCapture(e.pointerId); e.preventDefault(); });
          el.addEventListener('pointermove', (e) => {
            if (!el.hasPointerCapture(e.pointerId)) return;
            const m = svg.getScreenCTM().inverse(), p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m);
            const [x, y] = fromPx(p.x, p.y);
            t.curve[i * 2] = r2(Math.min(1, Math.max(0, x)));
            t.curve[i * 2 + 1] = r2(Math.min(Y1, Math.max(Y0, y)));
            sync();
          });
          el.addEventListener('pointerup', () => { saveTiming(); play(c); });
        });
        grp.querySelector('.ghead button:last-child').onclick = () => play(c);
        sync(); syncs.push(sync);
        sec.body.appendChild(grp);
      });
      const note = document.createElement('p'); note.className = 'note';
      note.textContent = '1× = lands with its number (≈2s); higher is faster. Linear keeps the drawing\'s own pacing. Drag the handles to shape the curve; the dot shows progress while it plays. Zoom: the curve shapes each bar on its own; Stagger sets how far into one bar the next begins (0 = together, 1 = one after another).';
      sec.body.appendChild(note);
      sec.foot.innerHTML = '<button type="button" data-all>Play all</button><button type="button" data-copy>Copy</button><button type="button" data-reset>Reset</button>';
      sec.root.querySelector('[data-all]').onclick = () => cells.forEach(play);
      sec.root.querySelector('[data-copy]').onclick = (e) => {
        const b = e.currentTarget;
        navigator.clipboard.writeText(JSON.stringify(timing, null, 2)).then(() => { b.textContent = 'Copied'; setTimeout(() => (b.textContent = 'Copy'), 1200); }, () => {});
      };
      sec.root.querySelector('[data-reset]').onclick = () => {
        cells.forEach((c) => Object.assign(timing[c.id], defaultsFor(c.id)));
        try { localStorage.removeItem(TIMING_KEY); } catch (e) {}
        syncs.forEach((f) => f());
      };
    }

    if (reduced || !('IntersectionObserver' in window)) {
      cells.forEach((c) => show(c, c.art.dur));
      loadGlobe();
    } else {
      cells.forEach((c) => {
        reset(c);
        c.cell.addEventListener('mouseenter', () => { if (!c.playing) play(c); });
      });
      const seen = new IntersectionObserver((entries) => entries.forEach((e) => {
        const c = cells.find((x) => x.cell === e.target);
        if (e.intersectionRatio >= 0.5 && !c.inView) { c.inView = true; play(c); }
        else if (!e.isIntersecting && c.inView) { c.inView = false; reset(c); }
      }), { threshold: [0, 0.5] });
      cells.forEach((c) => seen.observe(c.cell));
      const near = new IntersectionObserver(([e]) => { if (e.isIntersecting) { near.disconnect(); loadGlobe(); } }, { rootMargin: '100% 0px' });
      near.observe(proof);
    }
  }

  // Who it's for (desktop): the section pins for --pin-len of scrolling while the four
  // rows play in one frame. The current image narrows to 4 columns and fades out as the
  // next widens to 6 and fades in; text blocks cross over with no overlap.
  const section = document.querySelector('.industries');
  const industries = [...document.querySelectorAll('.industry')];
  const wideMQ = matchMedia('(min-width: 1024px)');
  if (section && industries.length > 1) {
    const n = industries.length;
    const HOLD = 0.2; // fraction at each end of a step where nothing changes
    // Extra hold (in steps) on the last row only. None on the first: the column keeps moving
    // the moment the section pins, so there's no dead patch coming out of the Ohio intro.
    const LEAD_IN = 0, LEAD_OUT = 0.3;
    const smooth = (t) => t * t * (3 - 2 * t);
    const clamp = (v) => Math.min(1, Math.max(0, v));

    const rail = section.querySelector('.industries__rail');
    const pin = section.querySelector('.industries__pin');
    // While 05 slides over the pinned frame (the last 100vh), the frame drifts up
    // at PARALLAX × scroll speed instead of holding still.
    const PARALLAX = 0.3;
    const texts = industries.map((el) => el.querySelector('.industry__text'));
    let pitch = 0, base = 0;
    // Row pitch and the rail offset that centres row 0 in the frame (measured unshifted).
    const measure = () => {
      rail.style.setProperty('--y', '0px');
      const r0 = industries[0].getBoundingClientRect();
      pitch = industries[1].getBoundingClientRect().top - r0.top;
      const rr = rail.getBoundingClientRect();
      base = (rr.height - r0.height) / 2 - (r0.top - rr.top);
    };

    let queued = false;
    const update = () => {
      queued = false;
      if (!wideMQ.matches) {
        rail.style.removeProperty('--y');
        pin.style.removeProperty('transform');
        industries.forEach((el, i) => {
          el.style.removeProperty('--w'); el.style.removeProperty('--t'); el.removeAttribute('data-hidden');
          texts[i].style.removeProperty('--shift');
        });
        return;
      }
      if (!pitch) measure();
      const r = section.getBoundingClientRect();
      const range = r.height - 2 * window.innerHeight; // last 100vh: held while 05 covers it
      const prog = range > 0 ? clamp(-r.top / range) : 0;
      const cover = clamp((-r.top - range) / window.innerHeight);
      pin.style.transform = cover > 0 ? `translateY(${(-PARALLAX * cover * window.innerHeight).toFixed(1)}px)` : '';
      const p = Math.min(n - 1, Math.max(0, prog * (n - 1 + LEAD_IN + LEAD_OUT) - LEAD_IN));
      const k = Math.min(n - 2, Math.floor(p));
      const t = smooth(clamp((p - k - HOLD) / (1 - 2 * HOLD)));
      // The column moves 1:1 with scroll (linear), so it reads as scrolling; the
      // width / fade changes are eased and happen around the mid-point between rows.
      const pos = p;
      rail.style.setProperty('--y', `${(base - pos * pitch).toFixed(2)}px`);
      industries.forEach((el, i) => {
        const w = i === k ? 1 - t : i === k + 1 ? t : 0;
        const txt = i === k ? clamp(1 - t * 2) : i === k + 1 ? clamp(t * 2 - 1) : 0;
        el.style.setProperty('--w', w.toFixed(4));
        el.style.setProperty('--t', txt.toFixed(4));
        el.toggleAttribute('data-hidden', txt < 0.05);
        texts[i].style.setProperty('--shift', `${((pos - i) * pitch).toFixed(2)}px`);
      });
    };
    const queue = () => { if (!queued) { queued = true; requestAnimationFrame(update); } };
    window.addEventListener('scroll', queue, { passive: true });
    window.addEventListener('resize', () => { pitch = 0; queue(); });
    update();
  }

  // 02 What we make: product media fades in, and the text fades up, as they enter the
  // viewport; both reset once fully out (so they replay). Each view menu rides along with
  // its media (CSS: .product__media.is-in ~ .views), so it's there as soon as the model is.
  if ('IntersectionObserver' in window && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const assets = document.querySelectorAll('.products .product__media');
    // Text: the header and each product's info + copy blocks fade up, children staggered.
    const texts = document.querySelectorAll('.products__header, .products .product__info, .products .product__text');
    const all = [...assets, ...texts];
    assets.forEach((el) => el.classList.add('fade-in'));
    texts.forEach((el) => {
      [...el.children].forEach((c, i) => c.style.setProperty('--i', i));
      el.classList.add('fade-up');
    });

    // Trigger: an element plays once its top passes a line TRIGGER% up from the
    // bottom of the window. Reset: a separate observer clears it once it's fully
    // off screen, so it replays next time.
    const TRIGGER = 30; // % up from the bottom of the window
    let trigger = null;
    const watch = (pct) => {
      if (trigger) trigger.disconnect();
      trigger = new IntersectionObserver((entries) => entries.forEach((e) => {
        if (e.isIntersecting) e.target.classList.add('is-in');
      }), { rootMargin: `0px 0px -${pct}% 0px` });
      all.forEach((el) => trigger.observe(el));
    };
    const reset = new IntersectionObserver((entries) => entries.forEach((e) => {
      if (!e.isIntersecting) e.target.classList.remove('is-in');
    }));
    all.forEach((el) => reset.observe(el));

    watch(TRIGGER);
  }

  // 03 Manufacturing intro (storyboard 300:4934). Desktop: the stage pins for --pin of scrolling
  // while the aerial photo takes over. Two phases over the first (1 − HOLD) of the pin:
  //   a  Frame 1 → 2: the slanted strip in columns 1–2 (left edge on the first rule, a foot
  //      cut at the bottom-left, the right edge the Z's diagonal) widens: its diagonal sweeps
  //      right (x 101 → 810 at the top) and the frame grows from columns 1–2, full height, to
  //      the inset frame (54…1387 × 0…891: the top stays flush with the window). The photo
  //      eases to its larger crop, its top edge held still.
  //   b  Frame 2 → 3: the diagonal and the foot sweep out of the frame — full-width photo.
  //   c  The photo grows out from the centre of that frame to fill the whole window.
  // The heading stays on top throughout, and the column rules stay visible on the photo (a light
  // copy, clipped to it); then the page scrolls on to the rows.
  {
    const ohio = document.querySelector('[data-ohio]');
    if (ohio) {
      const stage = ohio.querySelector('.ohio__stage');
      const box = ohio.querySelector('[data-ohio-box]');
      const slash = ohio.querySelector('[data-ohio-slash]');
      const photo = ohio.querySelector('[data-ohio-photo]');
      const side = ohio.querySelector('.ohio__side');
      const grid = ohio.querySelector('[data-ohio-grid]');
      const S = 0.637;                       // diagonal: x per y (Figma px)
      // vh of pinned scroll (3 phases). No hold on the full-screen photo: the pin lets go as soon as
      // it fills the window, so the scroll runs straight on into the rows (was 225vh with a 10% hold).
      const PIN = 202.5, HOLD = 0;
      // The photo's top stays put (y) as it widens, so it never drifts down off the top of the window.
      // Full-frame crop is zoomed in (was w 2613.2, same centre) so the horizon drops below the
      // heading and "roofs." sits in the sky.
      const PHOTO = [{ x: -630.4, y: -31.2, w: 2375.6 }, { x: -604.3, y: -31.2, w: 3050 }];
      const wide = matchMedia('(min-width: 1024px)');
      const clamp = (v) => Math.min(1, Math.max(0, v));
      const lerp = (a, b, t) => a + (b - a) * t;
      const ease = (t) => 0.5 - 0.5 * Math.cos(Math.PI * t);
      let queued = false;
      const clear = () => { [box, slash, photo, side, grid].forEach((el) => el.removeAttribute('style')); };
      const update = () => {
        queued = false;
        ohio.style.setProperty('--pin', `${PIN}vh`);
        if (!wide.matches) { clear(); return; }
        const W = stage.clientWidth, H = stage.clientHeight, X = W / 1440, u = Math.min(X, H / 919);
        const r = ohio.getBoundingClientRect();
        const range = r.height - window.innerHeight;
        const t = range > 0 ? clamp(-r.top / range / (1 - HOLD)) : 0;
        const a = ease(clamp(t * 3)), b = ease(clamp(t * 3 - 1)), c = ease(clamp(t * 3 - 2));
        // Frame box (Figma px → px)
        const L = lerp(54 * X, 0, c), R = lerp(lerp(943, 1387.33, a) * X, W, c);
        const T = 0, B = lerp(lerp(919, 891, a) * u, H, c); // top stays flush with the window (no inset gap)
        Object.assign(box.style, { left: `${L}px`, top: `${T}px`, width: `${R - L}px`, height: `${B - T}px` });
        side.style.opacity = (1 - clamp(a * 1.6)).toFixed(3);   // the copy is covered by the photo; fade it so nothing peeks below
        // Strip, in stage coordinates (the slash layer is offset back to the stage origin)
        const r0 = 101 + 709 * a + 640 * b;            // diagonal's x at y = 0
        const fy = 613 + 1500 * b;                     // where the foot cut starts (off the bottom = gone)
        const Y0 = -60, Y1 = 2000;
        const x0 = lerp(54, -200, c);                  // strip's left edge (opens up in phase c)
        const P = (x, y) => `${(x * X - L).toFixed(1)}px ${(y * u - T).toFixed(1)}px`;
        const pts = [P(x0, Y0), P(r0 + S * Y0, Y0), P(r0 + S * Y1, Y1)];
        if (fy < Y1) pts.push(P(x0 + S * (Y1 - fy), Y1), P(x0, fy)); else pts.push(P(x0, Y1));
        slash.style.cssText = `left:0;top:0;width:${R - L}px;height:${B - T}px;clip-path:polygon(${pts.join(',')})`;
        const ph = { x: lerp(PHOTO[0].x, PHOTO[1].x, a), y: lerp(PHOTO[0].y, PHOTO[1].y, a), w: lerp(PHOTO[0].w, PHOTO[1].w, a) };
        photo.style.cssText = `left:${(ph.x * X - L).toFixed(1)}px;top:${(ph.y * u - T).toFixed(1)}px;width:${(ph.w * X).toFixed(1)}px`;
        grid.style.cssText = `left:${(-L).toFixed(1)}px;top:${(-T).toFixed(1)}px;width:${W}px;height:${H}px`;
      };
      const queue = () => { if (!queued) { queued = true; requestAnimationFrame(update); } };
      window.addEventListener('scroll', queue, { passive: true });
      window.addEventListener('resize', queue);
      wide.addEventListener('change', queue);
      update();
    }
  }

  // 05 Industries (dark): the photo steps through the four industries on a timer, like the
  // product view menu. The open item's bar fills over DWELL_MS while the section is on
  // screen, then the next photo fades in. Hovering (or clicking) an item opens it; the
  // timer holds while the pointer is on the menu. Reduced motion: no auto-advance.
  {
    const root = document.querySelector('[data-sectors]');
    const menu = root && root.querySelector('[data-sector-views]');
    if (root && menu) {
      const DWELL_MS = 6000;
      const buttons = [...menu.querySelectorAll('.views__item')];
      const imgs = [...root.querySelectorAll('.sectors__media img')];
      const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
      let index = 0, elapsed = 0, visible = false, hovering = false, last = 0, raf = 0;
      const paint = () => buttons.forEach((b, i) => b.style.setProperty('--p', i !== index ? 0 : still ? 1 : Math.min(1, elapsed / DWELL_MS).toFixed(4)));
      const select = (i) => {
        index = i; elapsed = 0;
        buttons.forEach((b, j) => b.setAttribute('aria-pressed', String(j === i)));
        imgs.forEach((im, j) => im.classList.toggle('is-on', j === i));
        paint();
      };
      const tick = (now) => {
        raf = 0;
        if (!visible || hovering || still) return;
        elapsed += Math.min(100, now - last); last = now;
        if (elapsed >= DWELL_MS) select((index + 1) % buttons.length); else paint();
        raf = requestAnimationFrame(tick);
      };
      const run = () => { if (!raf && visible && !hovering && !still) { last = performance.now(); raf = requestAnimationFrame(tick); } };
      buttons.forEach((b, i) => {
        b.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch' && i !== index) select(i); });
        b.addEventListener('click', () => { if (i !== index) select(i); });
      });
      menu.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') { hovering = true; } });
      menu.addEventListener('pointerleave', () => { hovering = false; run(); });
      new IntersectionObserver(([e]) => { visible = e.intersectionRatio >= 0.33; run(); }, { threshold: [0, 0.33] }).observe(root);
      select(0);
    }
  }

  // 08 Talk to an engineer (storyboard 300:3954). Desktop: the section's stage pins for --pin of
  // scrolling while the LZ shrinks and its crosshair "rebuilds" the page grid:
  //   Start  the LZ (photo) spans from the heading's left edge to its fixed right edge (x 1381.6);
  //          the crosshair's vertical rule sits on the 1st grid rule (the left edge).
  //   ...    as the rule passes the 2nd grid rule (one column in, as in the sections above), a copy
  //          of it stays there; the tracking rule keeps going.
  //   End    the rule lands on the 3rd grid rule and the LZ (now black) stops shrinking there, so
  //          the module ends on the same columns as the rest of the page; the pin then lets go.
  // The crosshair keeps a fixed padding to the LZ (the 10px heading inset) on both sides: its
  // horizontal rule never moves, and its vertical rule rides the LZ's left edge. The logo's width
  // interpolates in log space so the shrink reads evenly; past inkFrom the photo inks to black.
  // The heading and copy block stay put.
  {
    const contact = document.querySelector('[data-contact]');
    if (contact) {
      const RIGHT = 1381.645;      // logo's right edge, in page columns (Figma px × --X)
      const PARALLAX = 0.35;       // text drift vs scroll while the footer slides over
      const TUNE_KEY = 'lz-tune.r2v3.contact';
      const DEFAULTS = { pin: 150, hold: 0, inkFrom: 0.6, gap: 120 };
      let tune = { ...DEFAULTS };
      try { tune = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(TUNE_KEY)) }; } catch (e) {}
      const wide = matchMedia('(min-width: 1024px)');
      const frame = contact.querySelector('.contact__frame');
      const copy = contact.querySelector('[data-grid-copy]');   // the 2nd grid rule, left behind
      const clamp = (v) => Math.min(1, Math.max(0, v));
      const lerp = (a, b, t) => a + (b - a) * t;
      const ease = (t) => 0.5 - 0.5 * Math.cos(Math.PI * t);       // sine in-out over the whole move
      const smooth = (t) => t * t * (3 - 2 * t);
      const set = (k, v) => contact.style.setProperty(k, typeof v === 'number' ? v.toFixed(3) : v);

      let queued = false;
      const update = () => {
        queued = false;
        contact.style.setProperty('--pin', `${tune.pin}vh`);
        contact.style.setProperty('--gap', tune.gap);
        if (!wide.matches) { ['--lw', '--lg', '--hg', '--hline', '--drift'].forEach((k) => contact.style.removeProperty(k)); set('--ink', 0); return; }
        // Start state from the live layout (the CSS mixes page-width x's with fitted sizes).
        const F = frame.clientWidth, X = F / 1440, u = Math.min(X, window.innerHeight / 858);
        const css = getComputedStyle(frame);
        // Grid rules (px), placed like .rules in the sections above: 1st, 2nd, 3rd, 4th.
        const railL = parseFloat(css.getPropertyValue('--rail-l')) / 100 * F;
        const railR = F - parseFloat(css.getPropertyValue('--rail-r')) / 100 * F;
        const grid = [0, 1, 2].map((k) => railL + (railR - railL) * k / 3);
        const pad = parseFloat(css.getPropertyValue('--col-pad')) || 0;        // heading inset from a rule
        const startW = (RIGHT * X - grid[0] - pad) / u;                        // crosshair on the 1st rule
        const endW = (RIGHT * X - grid[2] - pad) / u;                          // crosshair on the 3rd rule
        const startGap = pad / u;
        const r = contact.getBoundingClientRect();
        const range = r.height - 2 * window.innerHeight;   // the last 100vh: held while the footer covers it
        const p = range > 0 ? clamp(-r.top / range) : 0;
        const e = ease(clamp(p / (1 - tune.hold)));
        // While the footer covers the stage (the last 100vh), the heading, copy and buttons drift
        // up at PARALLAX × the scroll speed, and so does the LZ; the grid lines + crosshair hold still.
        const cover = clamp((-r.top - range) / window.innerHeight);
        set('--drift', `${(-PARALLAX * cover * window.innerHeight).toFixed(1)}px`);
        const w = Math.exp(lerp(Math.log(startW), Math.log(endW), e));
        set('--lw', w);
        const g = startGap;                            // crosshair ↔ LZ padding: one fixed value, both ways
        set('--hg', g);                                // CSS: horizontal rule sits g above the LZ's top (fixed)
        set('--lg', w + g);                            // CSS: left = 1381.6 (page columns) − these (fitted size)
        set('--ink', smooth(clamp((e - tune.inkFrom) / (0.95 - tune.inkFrom))));
        const trackX = RIGHT * X - (w + g) * u;                                 // the moving rule, px
        if (copy) copy.classList.toggle('is-on', trackX >= grid[1] - 0.5);
        // Landing on the 3rd grid rule: the horizontal rule fades out over the last stretch.
        set('--hline', 1 - smooth(clamp((trackX - grid[1]) / (grid[2] - grid[1]) * 4 - 3)));
      };
      const queue = () => { if (!queued) { queued = true; requestAnimationFrame(update); } };
      window.addEventListener('scroll', queue, { passive: true });
      window.addEventListener('resize', queue);
      wide.addEventListener('change', queue);
      update();

      // Tuning dock: pin length, end hold, and where the photo starts to ink over.
      if (window.lzDock) {
        const sec = window.lzDock.add({ id: 'contact-pin', title: 'Contact · pin', order: 1 });
        const css = document.createElement('style');
        css.textContent = `
          * { box-sizing: border-box; }
          .body { padding: 6px 12px 8px; }
          .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 0; font-size: 12px; }
          .row label { flex: 1; }
          .val { color: #9aa0aa; font-variant-numeric: tabular-nums; font-size: 11px; min-width: 38px; text-align: right; }
          input[type=range] { width: 100px; accent-color: #5aa9ff; }
          .foot { display: flex; gap: 6px; padding: 8px 12px; }
          button { flex: 1; background: rgba(255,255,255,.07); color: #e6e8ec; border: 1px solid rgba(255,255,255,.08); border-radius: 6px; padding: 5px 8px; font: inherit; font-size: 12px; cursor: pointer; }
          button:hover { background: rgba(255,255,255,.14); }`;
        sec.root.appendChild(css);
        const ROWS = [
          { k: 'gap', label: 'Heading → LZ', min: 40, max: 240, step: 1, fmt: (v) => `${v}px` },
          { k: 'pin', label: 'Pin length', min: 50, max: 400, step: 10, fmt: (v) => `${v}vh` },
          { k: 'hold', label: 'End hold', min: 0, max: 0.4, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
          { k: 'inkFrom', label: 'Ink starts', min: 0.3, max: 0.9, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
        ];
        const save = () => { try { localStorage.setItem(TUNE_KEY, JSON.stringify(tune)); } catch (e) {} };
        const inputs = ROWS.map((row) => {
          const el = document.createElement('div'); el.className = 'row';
          el.innerHTML = `<label>${row.label}</label><span class="val"></span><input type="range" min="${row.min}" max="${row.max}" step="${row.step}">`;
          const input = el.querySelector('input'), val = el.querySelector('.val');
          const show = () => { input.value = tune[row.k]; val.textContent = row.fmt(tune[row.k]); };
          input.addEventListener('input', () => { tune[row.k] = +input.value; show(); save(); queue(); });
          sec.body.appendChild(el);
          return show;
        });
        inputs.forEach((f) => f());
        const copy = document.createElement('button'); copy.type = 'button'; copy.textContent = 'Copy';
        copy.onclick = () => navigator.clipboard && navigator.clipboard.writeText(JSON.stringify(tune));
        const reset = document.createElement('button'); reset.type = 'button'; reset.textContent = 'Reset';
        reset.onclick = () => { tune = { ...DEFAULTS }; save(); inputs.forEach((f) => f()); queue(); };
        sec.foot.append(copy, reset);
      }
    }
  }
})();
