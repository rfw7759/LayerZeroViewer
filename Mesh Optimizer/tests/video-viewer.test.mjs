import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupVideoViewers } from '../../Home Page Demo/video-viewer.js';

class Element extends EventTarget {
  constructor() {
    super();
    this.attributes = new Map(); this.children = []; this.dataset = {};
    this.style = { setProperty(name, value) { this[name] = value; } };
  }
  setAttribute(name, value) { this.attributes.set(name, value); }
  getAttribute(name) { return this.attributes.get(name); }
  append(...children) { this.children.push(...children); }
  contains(element) { return this.children.includes(element); }
  matches(selector) { return selector === ':focus-visible' && Boolean(this.focusVisible); }
}

class Video extends Element {
  constructor() {
    super();
    this.paused = true; this.currentTime = 0; this.duration = 1; this.readyState = 0; this.src = '';
    this.videoWidth = this.videoHeight = 2048;
    this.frames = new Map(); this.frameSequence = 0;
  }
  pause() { this.paused = true; }
  play() {
    if (this.blockNextPlay) {
      this.blockNextPlay = false;
      return Promise.reject(new DOMException('Autoplay blocked', 'NotAllowedError'));
    }
    this.paused = false; this.dispatchEvent(new Event('playing'));
    return Promise.resolve();
  }
  load() {
    this.currentTime = 0; this.ended = false;
    this.readyState = this.src ? 4 : 0;
    if (this.src) {
      this.dispatchEvent(new Event('loadedmetadata'));
      this.dispatchEvent(new Event('loadeddata'));
    }
  }
  removeAttribute(name) { if (name === 'src') this.src = ''; }
  requestVideoFrameCallback(callback) { this.frames.set(++this.frameSequence, callback); return this.frameSequence; }
  cancelVideoFrameCallback(id) { this.frames.delete(id); }
  present() {
    for (const [id, callback] of [...this.frames]) if (this.frames.delete(id)) callback();
  }
  finish() {
    this.currentTime = this.duration; this.ended = this.paused = true;
    this.dispatchEvent(new Event('ended'));
  }
}

class Canvas extends Element {
  getContext() {
    return { drawImage: (video) => { this.captured = { source: video.src, time: video.currentTime }; } };
  }
}

function fixture(reduced = false, start = -1) {
  let now = 0, sequence = 0;
  const callbacks = new Map();
  const motion = Object.assign(new EventTarget(), { matches: reduced });
  const view = Object.assign(new EventTarget(), {
    innerWidth: 1000, innerHeight: 800, performance: { now: () => now },
    matchMedia: () => motion,
    requestAnimationFrame: (fn) => { callbacks.set(++sequence, fn); return sequence; },
    cancelAnimationFrame: (id) => callbacks.delete(id),
  });
  const roots = [100, 1200].map((top) => {
    const root = new Element(), media = new Element(), video = new Video(), menu = new Element();
    const buttons = Array.from({ length: 4 }, () => new Element());
    buttons[start]?.setAttribute('aria-pressed', 'true');
    media.top = top;
    media.getBoundingClientRect = () => ({ top: media.top, bottom: media.top + 400, height: 400, left: 0, right: 600 });
    menu.append(...buttons);
    root.dataset.videoBase = 'video/Product';
    root.querySelector = (selector) => ({ video, '.product__media': media, '[data-views]': menu })[selector];
    root.querySelectorAll = () => buttons;
    return Object.assign(root, { video, media, menu, buttons });
  });
  const document = Object.assign(new EventTarget(), {
    defaultView: view, hidden: false, createElement: (tag) => tag === 'canvas' ? new Canvas() : new Element(),
    querySelectorAll: () => roots,
  });
  setupVideoViewers(document);
  const advance = (ms) => {
    for (let elapsed = 0; elapsed < ms; elapsed += 100) {
      now += 100;
      for (const [id, fn] of [...callbacks]) if (callbacks.delete(id)) fn(now);
    }
  };
  return { roots, document, view, advance };
}

test('clips play completely, hold until six seconds, and wrap Front -> Doors -> Perspective -> Top', () => {
  const { roots: [{ video }], advance } = fixture();
  assert.match(video.src, /_Front\.mp4$/);
  advance(6000);
  assert.match(video.src, /_Front\.mp4$/);
  for (const next of ['Doors', 'Perspective', 'Top', 'Front']) {
    video.finish(); advance(6000);
    assert.ok(video.src.endsWith(`_${next}.mp4`));
  }
});

test('starts on the view marked pressed in markup, then continues the cycle order', () => {
  const { roots: [{ video, buttons }], advance } = fixture(false, 2);
  assert.match(video.src, /_Perspective\.mp4$/);
  assert.equal(buttons[2].getAttribute('aria-pressed'), 'true');
  for (const next of ['Top', 'Front', 'Doors', 'Perspective']) {
    video.finish(); advance(6000);
    assert.ok(video.src.endsWith(`_${next}.mp4`));
  }
});

test('direct selection, hover holding, and pause/resume retain the selected view', () => {
  const { roots: [root], advance } = fixture();
  root.buttons[3].dispatchEvent(new Event('click'));
  assert.match(root.video.src, /_Top\.mp4$/);
  assert.equal(root.buttons[3].getAttribute('aria-pressed'), 'true');
  const enter = new Event('pointerenter'); enter.pointerType = 'mouse';
  root.menu.dispatchEvent(enter);
  root.video.finish(); advance(10000);
  assert.match(root.video.src, /_Top\.mp4$/);
  root.menu.dispatchEvent(new Event('pointerleave'));
  const toggle = root.media.children[1];
  toggle.dispatchEvent(new Event('click')); advance(10000);
  assert.match(root.video.src, /_Top\.mp4$/);
  toggle.dispatchEvent(new Event('click')); advance(6000);
  assert.match(root.video.src, /_Front\.mp4$/);
});

test('only one visible module plays; leaving the window unloads and returning replays the starting view', () => {
  const { roots: [a, b], view, document, advance } = fixture(false, 2);
  assert.equal(b.video.src, '');
  b.media.top = 450;
  b.buttons[1].dispatchEvent(new Event('click'));
  assert.equal(a.video.paused, true);
  assert.equal(b.video.paused, false);
  b.video.currentTime = 0.5;
  a.media.top = -3000; b.media.top = -2500;
  view.dispatchEvent(new Event('scroll')); advance(100);
  assert.equal(a.video.src, '');
  assert.equal(b.video.src, '');
  b.media.top = 100;
  view.dispatchEvent(new Event('scroll')); advance(100);
  assert.match(b.video.src, /_Perspective\.mp4$/);
  assert.equal(b.video.currentTime, 0);
  assert.equal(b.buttons[2].getAttribute('aria-pressed'), 'true');
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(b.video.paused, true);
});

test('scrolling just out of view and back replays the starting view, but staying in view does not', () => {
  const { roots: [root], view, advance } = fixture(false, 2);
  root.video.finish(); advance(6000);
  assert.match(root.video.src, /_Top\.mp4$/);
  root.media.top = 300;
  view.dispatchEvent(new Event('scroll')); advance(100);
  assert.match(root.video.src, /_Top\.mp4$/);
  root.media.top = -450;
  view.dispatchEvent(new Event('scroll')); advance(100);
  assert.equal(root.video.src, '');
  assert.match(root.video.poster, /_Perspective\.first\.webp$/);
  root.media.top = 100;
  view.dispatchEvent(new Event('scroll')); advance(100);
  assert.match(root.video.src, /_Perspective\.mp4$/);
  assert.equal(root.video.paused, false);
});

test('touch focus does not stop cycling, but keyboard focus holds until it leaves the menu', () => {
  const { roots: [root], advance } = fixture();
  root.menu.dispatchEvent(new Event('focusin'));
  root.video.finish(); advance(6000);
  assert.match(root.video.src, /_Doors\.mp4$/);
  root.menu.focusVisible = true;
  root.menu.dispatchEvent(new Event('focusin'));
  root.video.finish(); advance(6000);
  assert.match(root.video.src, /_Doors\.mp4$/);
  root.menu.dispatchEvent(new Event('focusout')); advance(6000);
  assert.match(root.video.src, /_Perspective\.mp4$/);
});

test('switches preview the first frame, and completed clips hold the last frame', () => {
  const { roots: [root], view, advance } = fixture();
  root.buttons[1].dispatchEvent(new Event('click'));
  assert.match(root.video.poster, /_Doors\.first\.webp$/);
  root.video.finish();
  view.dispatchEvent(new Event('resize')); advance(100);
  assert.match(root.video.poster, /_Doors\.webp$/);
  advance(6000);
  assert.match(root.video.src, /_Perspective\.mp4$/);
  assert.match(root.video.poster, /_Perspective\.first\.webp$/);
});

test('holds the outgoing decoded frame until an incoming video frame is presented, not merely loaded', () => {
  const { roots: [root] } = fixture();
  root.video.finish();
  root.buttons[1].dispatchEvent(new Event('click'));
  const handoff = root.media.children[2];
  assert.deepEqual(handoff.captured, { source: 'video/Product_Front.mp4', time: 1 });
  assert.equal(handoff.hidden, false);
  assert.equal(root.video.readyState, 4);
  root.video.present();
  assert.equal(handoff.hidden, true);
  assert.equal(handoff.width * handoff.height, 0);
});

test('rapid selection retains the visible outgoing frame and ignores obsolete presentation callbacks', () => {
  const { roots: [root] } = fixture();
  root.video.finish();
  root.buttons[1].dispatchEvent(new Event('click'));
  const handoff = root.media.children[2];
  const obsolete = [...root.video.frames.values()][0];
  root.buttons[3].dispatchEvent(new Event('click'));
  assert.deepEqual(handoff.captured, { source: 'video/Product_Front.mp4', time: 1 });
  obsolete();
  assert.equal(handoff.hidden, false);
  root.video.present();
  assert.equal(handoff.hidden, true);
  assert.match(root.video.src, /_Top\.mp4$/);
});

test('reduced motion starts paused and blocked autoplay offers a working Play action', async () => {
  const { roots: [root] } = fixture(true);
  assert.equal(root.video.paused, true);
  root.video.blockNextPlay = true;
  root.buttons[2].dispatchEvent(new Event('click'));
  await Promise.resolve();
  assert.match(root.media.children[0].textContent, /Tap Play/);
  root.media.children[1].dispatchEvent(new Event('click'));
  assert.equal(root.video.paused, false);
  assert.match(root.video.src, /_Perspective\.mp4$/);
});
