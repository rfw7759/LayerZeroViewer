import * as THREE from 'three';
import { createModelAnimation, interpolateSection, interpolateCamera } from './animation-model.js';
import { animationDefaults, animationRanges, validateAnimationPose, validateAnimationViews, settingsRequest } from './look-settings.js';

const $ = (id) => document.getElementById(id);
const mix = THREE.MathUtils.lerp;
const ease = (t) => t * t * (3 - 2 * t);
export function createAnimationPreview(root, uniforms, cameraTools, callbacks) {
  const model = createModelAnimation(root, uniforms);
  let viewDocument = { version: 1, models: [] }, modelName = '', persistenceReady = false, saving = false;
  let pendingSave = Promise.resolve(null);
  let tween = null, cameraBase = null, activeView = null;
  const fields = [];
  function message(text, error = false) {
    $('animationStatus').textContent = text;
    $('animationStatus').classList.toggle('error', error);
    if (error) callbacks.log('Animation: ' + text);
  }
  function poseChanged() {
    callbacks.pauseClips(model.active);
    callbacks.boundsChanged();
  }
  function normalized(pose) {
    const validated = validateAnimationPose(pose);
    validated.doors = model.pose.doors.map((door) => validated.doors.find((saved) => saved.path === door.path) || { ...door, angle: 0 });
    return validated;
  }
  function refresh() { for (const update of fields) update(); }
  function setPose(pose) { model.apply(normalized(pose)); poseChanged(); refresh(); }
  function cancel() {
    const transitioning = tween !== null;
    if (tween?.cameraTo) cameraTools.apply({ ...cameraTools.capture(), cameraAutoClip: tween.cameraFrom.cameraAutoClip });
    tween = null;
    callbacks.pauseClips(model.active);
    if (transitioning) renderViews();
  }
  cameraTools.controls.addEventListener('start', cancel);
  function section(title) {
    const group = window.document.createElement('details'), summary = window.document.createElement('summary');
    group.className = 'group'; group.open = true; summary.textContent = title;
    group.append(summary); $('animationControls').append(group);
    return group;
  }
  function field(parent, key, title, options = null, type = 'range', doorPath = null) {
    const row = window.document.createElement('label'), label = window.document.createElement('span');
    const input = window.document.createElement(options ? 'select' : 'input'), value = window.document.createElement('span');
    row.className = 'row'; value.className = 'val'; label.textContent = title;
    input.setAttribute('aria-label', doorPath ? `${title} ${doorPath}` : title);
    input.id = 'animation-' + key + (doorPath ? '-' + doorPath.replaceAll('/', '-') : '');
    if (options) for (const [key, name] of options) input.add(new Option(name, key));
    else {
      input.type = type;
      const range = doorPath ? [0, 170] : animationRanges[key];
      if (range) { [input.min, input.max] = range; input.step = doorPath ? 1 : key === 'bdRowGap' || key === 'bdRowFan' || key === 'bdRowCore' ? 0.5 : 0.005; }
    }
    const update = () => {
      const pose = model.pose, data = doorPath ? pose.doors.find((door) => door.path === doorPath) : pose;
      if (!data) return;
      if (type === 'checkbox') input.checked = data[key]; else input.value = data[key];
      if (type === 'range' && !options) value.textContent = String(Number(Number(data[key]).toFixed(3)));
      input.disabled = !model.loaded;
    };
    input.addEventListener(type === 'range' && !options ? 'input' : 'change', () => {
      const pose = model.pose, data = doorPath ? pose.doors.find((door) => door.path === doorPath) : pose;
      data[key] = type === 'checkbox' ? input.checked : options ? input.value : input.valueAsNumber;
      try { cancel(); setPose(pose); activeView = null; message('Preview pose changed. Save a view to keep it.'); }
      catch (error) { message(error.message, true); }
    });
    row.append(label, value, input); parent.append(row);
    fields.push(update); update();
  }
  const explode = section('Exploded view');
  field(explode, 'explode', 'Explode amount');
  field(explode, 'explodeDir', 'Direction', [['all', 'All axes'], ['xz', 'Horizontal'], ['y', 'Vertical'], ['x', 'X only'], ['z', 'Z only']]);
  const doors = section('Doors');
  const doorControls = window.document.createElement('div'); doors.append(doorControls);
  const doorButtons = window.document.createElement('div'); doorButtons.className = 'btns';
  for (const [text, angle] of [['Open all', 112], ['Close all', 0]]) {
    const button = window.document.createElement('button'); button.type = 'button'; button.textContent = text;
    button.disabled = true;
    button.addEventListener('click', () => animateTo({ ...model.pose, doors: model.pose.doors.map((door) => ({ ...door, angle })) }));
    doorButtons.append(button);
  }
  doors.append(doorButtons);
  const breakdown = section('Breakdown');
  for (const [key, title] of [['breakdown', 'Front to back'], ['bdSide', 'Side to side'], ['bdLift', 'Lift'],
    ['bdRow', 'Line-up'], ['bdRowGap', 'Line-up spacing (%)'], ['bdRowWings', 'Wings in (%)'],
    ['bdRowFan', 'Line-up turn (deg)'], ['bdRowCore', 'Core turn (deg)']]) field(breakdown, key, title);
  const cut = section('Section cut');
  field(cut, 'section', 'Enable section cut', null, 'checkbox');
  field(cut, 'secAxis', 'Section axis', [['x', 'X'], ['y', 'Y'], ['z', 'Z']]);
  field(cut, 'secPos', 'Section position');
  field(cut, 'secFlip', 'Flip kept side', null, 'checkbox');
  field(cut, 'secMode', 'Remove piece if', [['center', 'Center is past'], ['any', 'Any part past'], ['all', 'Fully past']]);
  const transitions = section('Transitions');
  field(transitions, 'transitionSeconds', 'Transition seconds');
  const permanentFields = fields.length;
  let viewLoaded = () => {};
  function loadView(view) {
    let camera = view.camera;
    if (camera) { $('animationSaveCamera').checked = true; if (!cameraBase) cameraBase = cameraTools.capture(); }
    else if (cameraBase) { camera = cameraBase; cameraBase = null; }
    const missing = model.setHidden(view.hidden);
    callbacks.visibilityChanged();
    animateTo(view.pose, camera); activeView = view.name;
    const available = new Set(model.panels.map((panel) => panel.path));
    const missingDoors = view.pose.doors.filter((door) => !available.has(door.path)).length;
    tween.warning = missing.length || missingDoors ? ' Some saved nodes no longer exist in this model.' : '';
    message(`Loading view: ${view.name}` + tween.warning, !!tween.warning);
  }
  function animateTo(pose, camera = null) {
    cancel();
    activeView = null;
    tween = { from: model.pose, to: normalized(pose), started: performance.now(),
      duration: model.pose.transitionSeconds * 1000, cameraFrom: camera ? cameraTools.capture() : null, cameraTo: camera };
    callbacks.pauseClips(true);
    renderViews();
  }
  function viewsForModel() { return viewDocument.models.find((entry) => entry.name.toLowerCase() === modelName.toLowerCase())?.views || []; }
  function renderViews() {
    const list = $('animationViews'); list.replaceChildren();
    for (const view of viewsForModel()) {
      const row = window.document.createElement('div'); row.className = 'btns';
      for (const [text, action] of [[view.name, 'load'], ['Update', 'update'], ['Delete', 'delete']]) {
        const button = window.document.createElement('button'); button.type = 'button'; button.textContent = text;
        button.setAttribute('aria-label', `${action} view ${view.name}`);
        button.disabled = saving || !persistenceReady || !model.loaded || action === 'update' && tween !== null;
        if (action !== 'load') button.style.flex = '0';
        else { button.style.minWidth = '0'; button.style.overflow = 'hidden'; button.style.textOverflow = 'ellipsis'; button.title = view.name; }
        button.addEventListener('click', () => {
          if (action === 'delete') return saveViews(viewsForModel().filter((entry) => entry.name !== view.name), `Deleted view: ${view.name}`);
          if (action === 'update') {
            const updated = capture(view.name);
            return saveViews(viewsForModel().map((entry) => entry.name === view.name ? updated : entry),
              `Updated view: ${view.name}` + (updated.camera ? '' : ' (camera excluded)'));
          }
          loadView(view);
        });
        row.append(button);
      }
      list.append(row);
    }
    if (!list.children.length) list.textContent = modelName ? 'No saved views for this model.' : 'Import a model to use saved views.';
    $('saveAnimationView').disabled = !persistenceReady || saving || !model.loaded || tween !== null;
  }
  function capture(name) {
    return { name, pose: model.pose, hidden: model.hidden(), camera: $('animationSaveCamera').checked ? cameraTools.capture() : null };
  }
  function saveViews(views, text) {
    if (!persistenceReady || saving || !model.loaded) return;
    saving = true; renderViews();
    pendingSave = (async () => {
      try {
        const models = viewDocument.models.filter((entry) => entry.name.toLowerCase() !== modelName.toLowerCase());
        if (views.length) models.push({ name: modelName, views });
        const next = validateAnimationViews({ version: 1, models });
        await settingsRequest('views', next); viewDocument = next;
        message(text);
        return null;
      } catch (error) { message('Views save failed: ' + error.message, true); return error; }
      finally { saving = false; renderViews(); }
    })();
  }
  $('saveAnimationView').addEventListener('click', () => {
    const name = $('animationViewName').value.trim();
    if (!name) { message('Enter a view name.', true); return; }
    const views = viewsForModel(), existing = views.findIndex((view) => view.name.toLowerCase() === name.toLowerCase());
    const next = [...views], view = capture(name);
    if (existing < 0) next.push(view); else next[existing] = view;
    saveViews(next, `Saved view: ${name}` + (view.camera ? '' : ' (camera excluded)'));
  });
  $('resetAnimation').addEventListener('click', () => {
    model.setHidden([]); callbacks.visibilityChanged();
    animateTo({ ...animationDefaults, doors: model.pose.doors.map((door) => ({ ...door, angle: 0 })) });
  });
  $('showAnimationParts').addEventListener('click', () => {
    model.setHidden([]); callbacks.visibilityChanged(); poseChanged();
  });
  const ready = (async () => {
    try { viewDocument = validateAnimationViews(await settingsRequest('views')); persistenceReady = true; renderViews(); message('Saved views loaded.'); }
    catch (error) { message('Views load failed: ' + error.message, true); }
  })();
  renderViews();
  return {
    model, ready, cancel,
    get transitioning() { return tween !== null; },
    async waitForSave() { const error = await pendingSave; if (error) throw error; },
    get views() { return { version: 1, models: [{ name: modelName, views: structuredClone(viewsForModel()) }] }; },
    get viewDocument() { return structuredClone(viewDocument); },
    setViews(value) {
      viewDocument = validateAnimationViews(value);
      if (!saving) pendingSave = Promise.resolve(null);
      persistenceReady = true; renderViews();
    },
    applyState(state) {
      cancel();
      const available = new Set(model.panels.map((panel) => panel.path));
      if (state.pose.doors.some((door) => !available.has(door.path))) throw new Error('Project references missing door nodes.');
      const missing = model.setHidden(state.hidden);
      if (missing.length) throw new Error('Project references missing model nodes.');
      callbacks.visibilityChanged(); setPose(state.pose);
    },
    loadView(index) {
      const view = viewsForModel()[index];
      if (!view) throw new Error('Saved view index does not exist in this project.');
      loadView(view);
    },
    onViewLoaded(callback) { viewLoaded = callback; },
    setModel(object, name) {
      if (!saving) pendingSave = Promise.resolve(null);
      cancel(); cameraBase = null; activeView = null; modelName = name;
      model.setModel(object);
      poseChanged();
      fields.length = permanentFields; doorControls.replaceChildren();
      for (const panel of model.panels) {
        const group = window.document.createElement('details'), summary = window.document.createElement('summary');
        group.className = 'group'; summary.textContent = panel.name; group.append(summary); doorControls.append(group);
        field(group, 'angle', 'Open angle (deg)', null, 'range', panel.path);
        field(group, 'axis', 'Hinge axis', [['x', 'X'], ['y', 'Y'], ['z', 'Z']], 'select', panel.path);
        field(group, 'reverse', 'Reverse swing', null, 'checkbox', panel.path);
      }
      if (!model.panels.length) doorControls.textContent = 'No Panels group found. Put each door assembly under Panels with its hinge pivot.';
      for (const button of doorButtons.children) button.disabled = !model.panels.length;
      $('resetAnimation').disabled = $('showAnimationParts').disabled = !model.loaded;
      $('animationModelInfo').textContent = `${name}: ${model.assemblyCount} assemblies, ${model.panels.length} panels.`
        + (model.skinnedCount ? ' Skinned meshes stay together within their assemblies during explode.' : '');
      refresh(); renderViews();
    },
    frame(now) {
      if (!tween) return;
      const progress = Math.min(1, (now - tween.started) / tween.duration), t = ease(progress);
      const pose = { ...tween.to };
      for (const key of Object.keys(animationRanges)) pose[key] = mix(tween.from[key], tween.to[key], t);
      pose.doors = tween.to.doors.map((door) => {
        const from = tween.from.doors.find((entry) => entry.path === door.path) || { ...door, angle: 0 };
        if (from.axis !== door.axis || from.reverse !== door.reverse) return t < 0.5 ? { ...from, angle: from.angle * (1 - t * 2) } : { ...door, angle: door.angle * (t * 2 - 1) };
        return { ...door, angle: mix(from.angle, door.angle, t) };
      });
      interpolateSection(tween.from, tween.to, t, pose);
      model.apply(pose); poseChanged(); refresh();
      if (tween.cameraTo) cameraTools.apply(interpolateCamera(tween.cameraFrom, tween.cameraTo, progress === 1 ? 1 : t));
      if (progress === 1) {
        const warning = tween.warning || '';
        model.apply(tween.to); tween = null; poseChanged(); refresh(); renderViews();
        message((activeView ? `Loaded view: ${activeView}` : 'Pose transition complete.') + warning, !!warning);
        if (activeView) viewLoaded(viewsForModel().findIndex((view) => view.name === activeView));
      }
    },
    toggleVisibility(object) { cancel(); model.toggleVisibility(object); callbacks.visibilityChanged(); poseChanged(); },
  };
}
