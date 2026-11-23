// Shared by the browser and the local persistence API.
export const shadowDefaults = {
  keyEnabled: true, keyIntensity: 1.2, keyColor: '#ffffff', keyAzimuth: -45, keyElevation: 50,
  shadowsEnabled: true, shadowStrength: 0.5, shadowSoft: 6.6, shadowFade: 0.36,
  shadowFadeDistance: 3.5, shadowContact: 0.05, shadowBias: -0.00002, shadowNormalBias: 1.5, shadowMapSize: 2048,
};
export const lightingRanges = {
  hdrRotation: [-180, 180], exposure: [0.1, 3], aoStrength: [0, 3],
  aoRadius: [0.1, 20], aoBias: [0.01, 1], aoDistance: [1, 50],
  keyIntensity: [0, 10], keyAzimuth: [-180, 180], keyElevation: [5, 85],
  shadowStrength: [0, 1], shadowSoft: [0, 24], shadowFade: [0, 1],
  shadowFadeDistance: [0.1, 20], shadowContact: [0, 0.5], shadowBias: [-0.005, 0.005], shadowNormalBias: [0, 5],
};
export const lightingDefaults = {
  hdrRotation: 0, exposure: 1, aaMode: 'msaa4', ssaoEnabled: false,
  aoStrength: 1, aoRadius: 2, aoBias: 0.05, aoDistance: 10, aoQuality: 0.5,
  ...shadowDefaults,
};
export const breakupDefaults = {
  breakupEnabled: false, breakupCoordinates: 'uv',
  breakupScaleU: 1, breakupScaleV: 1, breakupOffsetU: 0, breakupOffsetV: 0, breakupRotation: 0,
  breakupDistance: 0.15, breakupContrast: 4, breakupSteps: 8, breakupStepBlend: 0.5, breakupStepSoftness: 0.1,
};
export const cameraDefaults = {
  cameraSaved: false, cameraFov: 45, cameraX: 2, cameraY: 1.6, cameraZ: 2.5,
  targetX: 0, targetY: 0, targetZ: 0,
};
export const sceneRanges = {
  positionX: [-10000, 10000], positionY: [-10000, 10000], positionZ: [-10000, 10000],
  rotationX: [-180, 180], rotationY: [-180, 180], rotationZ: [-180, 180],
  scaleX: [0.001, 1000], scaleY: [0.001, 1000], scaleZ: [0.001, 1000],
  roughness: [0, 1], metalness: [0, 1], clearcoat: [0, 1],
  envIntensity: [0, 5], glow: [0, 3], strength: [0, 1],
  angle: [-180, 180], centerX: [-2, 3], centerY: [-2, 3],
  size: [0.01, 5], aspect: [0.05, 10], offset: [-2, 2],
  falloff: [0.1, 8], smoothness: [0, 1], middle: [0.01, 0.99],
  breakupScaleU: [0.05, 50], breakupScaleV: [0.05, 50],
  breakupOffsetU: [-10, 10], breakupOffsetV: [-10, 10], breakupRotation: [-180, 180],
  breakupDistance: [0, 2], breakupContrast: [0.1, 10], breakupSteps: [2, 64],
  breakupStepBlend: [0, 1], breakupStepSoftness: [0, 1],
  cameraFov: [10, 120], cameraX: [-10000, 10000], cameraY: [-10000, 10000], cameraZ: [-10000, 10000],
  targetX: [-10000, 10000], targetY: [-10000, 10000], targetZ: [-10000, 10000],
};
export const sceneDefaults = {
  visible: true,
  positionX: 0, positionY: 0, positionZ: 0,
  rotationX: 0, rotationY: 0, rotationZ: 0, scaleX: 1, scaleY: 1, scaleZ: 1,
  tint: '#ffffff', roughness: 0.8, metalness: 0, clearcoat: 0, envIntensity: 1, glow: 0,
  type: 'linear', mapping: 'xy', colorA: '#17243d', colorB: '#6586a6', colorC: '#d9e3eb',
  strength: 1, angle: 90, centerX: 0.5, centerY: 0.5, size: 1, aspect: 1, offset: 0,
  falloff: 1, smoothness: 1, middle: 0.5, reverse: false, repeat: 'clamp',
  ...breakupDefaults,
  ...cameraDefaults,
};

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object.`);
}
function numericSettings(input, ranges) {
  object(input, 'Settings');
  const result = {};
  for (const [key, [min, max]] of Object.entries(ranges)) {
    const value = input[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      throw new Error(`${key} must be between ${min} and ${max}.`);
    }
    result[key] = value;
  }
  return result;
}
function choice(value, options, label) {
  if (!options.includes(value)) throw new Error(`Invalid ${label}.`);
  return value;
}
function boolean(value, label) {
  if (typeof value !== 'boolean') throw new Error(`${label} must be a boolean.`);
  return value;
}
function color(value, label) {
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`Invalid ${label} color.`);
  return value;
}
export function validateLighting(document) {
  object(document, 'Lighting document');
  if (document.version !== 1) throw new Error('Unsupported lighting version.');
  object(document.lighting, 'Lighting settings');
  // Version 1 lighting files created before the key light keep their HDR/SSAO settings.
  const input = { ...shadowDefaults, ...document.lighting }, result = numericSettings(input, lightingRanges);
  result.aaMode = choice(input.aaMode, ['off', 'fxaa', 'msaa2', 'msaa4', 'msaa8'], 'anti-aliasing mode');
  result.aoQuality = choice(input.aoQuality, [0.5, 1], 'SSAO resolution');
  result.ssaoEnabled = boolean(input.ssaoEnabled, 'SSAO enabled');
  result.keyEnabled = boolean(input.keyEnabled, 'Key light enabled');
  result.shadowsEnabled = boolean(input.shadowsEnabled, 'Shadows enabled');
  result.keyColor = color(input.keyColor, 'Key light');
  result.shadowMapSize = choice(input.shadowMapSize, [1024, 2048, 4096], 'shadow resolution');
  return { version: 1, lighting: result };
}
export function validateSceneSettings(input) {
  object(input, 'Scene settings');
  input = { ...breakupDefaults, ...cameraDefaults, ...input };
  const result = numericSettings(input, sceneRanges);
  for (const key of ['tint', 'colorA', 'colorB', 'colorC']) {
    result[key] = color(input[key], key);
  }
  result.visible = boolean(input.visible, 'Backdrop visibility');
  result.reverse = boolean(input.reverse, 'Gradient reversal');
  result.type = choice(input.type, ['linear', 'radial', 'conic'], 'gradient type');
  result.mapping = choice(input.mapping, ['xy', 'xz', 'yz', 'uv'], 'gradient mapping');
  result.repeat = choice(input.repeat, ['clamp', 'repeat', 'mirror'], 'gradient repeat');
  result.breakupEnabled = boolean(input.breakupEnabled, 'Gradient breakup');
  result.breakupCoordinates = choice(input.breakupCoordinates, ['uv', 'projection'], 'breakup coordinates');
  if (!Number.isInteger(result.breakupSteps)) throw new Error('Breakup steps must be a whole number.');
  result.cameraSaved = boolean(input.cameraSaved, 'Saved camera');
  if (result.cameraSaved && Math.hypot(result.cameraX - result.targetX, result.cameraY - result.targetY, result.cameraZ - result.targetZ) < 0.000001) {
    throw new Error('Camera position and orbit target must be different.');
  }
  return result;
}
export function validateScenePresets(document) {
  object(document, 'Scene document');
  if (document.version !== 1) throw new Error('Unsupported scene version.');
  if (!Array.isArray(document.presets) || document.presets.length > 48) throw new Error('Use at most 48 scene looks.');
  const names = new Set();
  const presets = document.presets.map((preset) => {
    object(preset, 'Scene look');
    const name = preset.name;
    if (typeof name !== 'string' || !name.trim() || name !== name.trim() || name.length > 80) {
      throw new Error('Look names must be 1-80 characters without surrounding spaces.');
    }
    if (names.has(name.toLowerCase())) throw new Error('Look names must be unique.');
    names.add(name.toLowerCase());
    return { name, settings: validateSceneSettings(preset.settings) };
  });
  if (document.selected !== null && !presets.some((preset) => preset.name === document.selected)) {
    throw new Error('The selected scene look does not exist.');
  }
  return { version: 1, selected: document.selected, presets };
}

export async function settingsRequest(resource, document) {
  const response = await fetch('/api/' + resource, document === undefined ? undefined : {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(document),
  });
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('Saving/loading settings requires Mesh Optimizer.exe or node desktop/server.js.');
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `Settings request failed (${response.status}).`);
  return result;
}
