import { viewerOverrideDefaults, validateViewerOverrides } from './runtime/viewer-overrides.js';
import { lightingRanges } from './runtime/look-settings.js';
import { isCurrentViewerMessage } from './viewer-scheduler.js';

const storageKey = 'layerzero-viewer-render-overrides-v1';
const aaNames = { off: 'Off', fxaa: 'FXAA', msaa2: 'MSAA 2x', msaa4: 'MSAA 4x', msaa8: 'MSAA 8x', native: 'Browser MSAA' };

export function setupViewerSettings(document) {
  const panel = document.querySelector('[data-viewer-settings]');
  const status = panel.querySelector('[data-render-status]'), results = panel.querySelector('[data-render-results]');
  const controls = [
    ['aoStrength', 'Strength', 0.01], ['aoRadius', 'Radius (%)', 0.1], ['aoBias', 'Bias (%)', 0.01],
    ['aoDistance', 'Depth distance (%)', 0.1], ['aoQuality', 'Resolution', [[0.5, 'Half'], [1, 'Full']]],
    ['aoRangeEnabled', 'Limit AO distance'], ['aoMaxDistance', 'Maximum distance (radii)', 0.01],
    ['aoFalloff', 'Distance falloff (%)', 1], ['aoBackdropFloorOnly', 'Backdrop floor only'],
    ['dofAutoFocus', 'Auto focus on target'], ['dofFocusDistance', 'Focus distance (radii)', 0.01],
    ['dofFocusRange', 'In-focus range (radii)', 0.01], ['dofStrength', 'Strength', 0.01], ['dofMaxBlur', 'Maximum blur (px)', 0.1],
  ];
  for (const [key, title, options] of controls) {
    const label = document.createElement('label'), text = document.createElement('span');
    const input = document.createElement(Array.isArray(options) ? 'select' : 'input');
    text.textContent = title; input.name = key; label.append(text);
    if (typeof viewerOverrideDefaults[key] === 'boolean') { input.type = 'checkbox'; label.className = 'viewer-toggle'; label.prepend(input); }
    else if (Array.isArray(options)) {
      for (const [value, title] of options) { const option = document.createElement('option'); option.value = value; option.textContent = title; input.append(option); }
      label.append(input);
    } else {
      const inputs = document.createElement('div'), number = document.createElement('input');
      inputs.className = 'viewer-range'; input.type = 'range'; number.type = 'number';
      [input.min, input.max] = [number.min, number.max] = lightingRanges[key]; input.step = number.step = options;
      number.dataset.numberFor = key; number.setAttribute('aria-label', title + ' value');
      inputs.append(input, number); label.append(inputs);
    }
    panel.querySelector(key.startsWith('ao') ? '[data-ao-controls]' : '[data-dof-controls]').append(label);
  }
  const fields = Object.fromEntries(Object.keys(viewerOverrideDefaults).filter((key) => key !== 'version').map((key) => [key, panel.querySelector(`[name="${key}"]`)]));
  const view = document.defaultView;
  let settings = { ...viewerOverrideDefaults };
  const report = (text, error = false) => {
    status.textContent = text; status.setAttribute('role', error ? 'alert' : 'status');
    status.classList.toggle('is-error', error);
    if (error) console.error(text);
  };
  const refresh = () => {
    for (const [key, input] of Object.entries(fields)) {
      if (typeof viewerOverrideDefaults[key] === 'boolean') input.checked = settings[key]; else input.value = settings[key];
      input.disabled = key !== 'enabled' && !settings.enabled;
      if (key.startsWith('ao') && !settings.ssaoEnabled || key.startsWith('dof') && key !== 'dofEnabled' && !settings.dofEnabled) input.disabled = true;
      if (['aoMaxDistance', 'aoFalloff'].includes(key) && !settings.aoRangeEnabled || key === 'dofFocusDistance' && settings.dofAutoFocus) input.disabled = true;
      const number = panel.querySelector(`[data-number-for="${key}"]`);
      if (number) { number.value = settings[key]; number.disabled = input.disabled; }
    }
  };
  try {
    const saved = view.localStorage.getItem(storageKey);
    if (saved !== null) settings = validateViewerOverrides(JSON.parse(saved));
    report('');
  } catch (error) { report('Could not restore global settings: ' + error.message + ' Using the displayed defaults.', true); }
  refresh();
  const frames = () => [...document.querySelectorAll('iframe[data-viewer], iframe[data-src]')];
  const send = (frame) => frame.contentWindow?.postMessage({ source: 'lz-page', cmd: 'render-settings', value: settings }, view.location.origin);
  const applied = new Map();
  const showResults = () => {
    results.replaceChildren();
    for (const [frame, result] of applied) {
      if (!frame.isConnected) continue;
      const source = new URL(frame.dataset.src || frame.src, view.location.href);
      const row = document.createElement('li');
      row.textContent = `${(source.searchParams.get('id') || 'Viewer').toUpperCase()}: AA ${aaNames[result.aaMode] || result.aaMode}, SSAO ${result.ssaoEnabled ? 'on' : 'off'}, DOF ${result.dofEnabled ? 'on' : 'off'}`;
      if (settings.enabled && result.aaMode !== settings.aaMode) row.textContent += ` (${aaNames[settings.aaMode]} unavailable on this GPU)`;
      results.append(row);
    }
  };
  view.addEventListener('message', (event) => {
    if (event.origin !== view.location.origin || event.data?.source !== 'lz-viewer') return;
    const frame = frames().find((frame) => frame.contentWindow === event.source);
    if (!frame || !isCurrentViewerMessage(frame, event.data)) return;
    if (event.data.status === 'ready' || event.data.status === 'settings-request') send(frame);
    else if (event.data.status === 'settings-applied') { applied.set(frame, event.data.value); showResults(); }
    else if (event.data.status === 'settings-error') report('Viewer settings failed: ' + event.data.value, true);
  });
  document.addEventListener('load', (event) => {
    if (event.target.matches?.('iframe[data-viewer], iframe[data-src]')) send(event.target);
  }, true);
  const commit = (next) => {
    try {
      const validated = validateViewerOverrides(next);
      view.localStorage.setItem(storageKey, JSON.stringify(validated));
      settings = validated; refresh(); showResults(); frames().forEach(send);
      report(settings.enabled ? 'Saved.' : 'Overrides off.');
    } catch (error) { refresh(); report('Global settings update failed: ' + error.message, true); }
  };
  for (const input of Object.values(fields)) input.addEventListener(input.type === 'range' ? 'input' : 'change', () => {
    commit({ version: 1, ...Object.fromEntries(Object.entries(fields).map(([key, input]) =>
      [key, typeof viewerOverrideDefaults[key] === 'boolean' ? input.checked : typeof viewerOverrideDefaults[key] === 'number' ? Number(input.value) : input.value])) });
  });
  for (const number of panel.querySelectorAll('[data-number-for]')) number.addEventListener('change', () => commit({ ...settings, [number.dataset.numberFor]: number.valueAsNumber }));
  panel.querySelector('[data-render-reset]').addEventListener('click', () => commit({ ...viewerOverrideDefaults }));
  const tabs = [...document.querySelectorAll('[data-viewer-tab]')];
  const select = (tab) => {
    for (const item of tabs) {
      const selected = item === tab;
      item.setAttribute('aria-selected', String(selected)); item.tabIndex = selected ? 0 : -1;
      document.getElementById(item.getAttribute('aria-controls')).hidden = !selected;
    }
  };
  for (const tab of tabs) {
    tab.addEventListener('click', () => select(tab));
    tab.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
        : (tabs.indexOf(tab) + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
      select(tabs[index]); tabs[index].focus();
    });
  }
  frames().forEach(send);
}
