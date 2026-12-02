import { lightingDefaults, validateLighting } from './look-settings.js';

export const viewerOverrideDefaults = Object.freeze({
  version: 1, enabled: true, aaMode: 'msaa4', ssaoEnabled: true, dofEnabled: false,
  aoStrength: lightingDefaults.aoStrength, aoRadius: lightingDefaults.aoRadius, aoBias: lightingDefaults.aoBias,
  aoDistance: lightingDefaults.aoDistance, aoQuality: lightingDefaults.aoQuality,
  aoRangeEnabled: lightingDefaults.aoRangeEnabled, aoMaxDistance: lightingDefaults.aoMaxDistance,
  aoFalloff: lightingDefaults.aoFalloff, aoBackdropFloorOnly: lightingDefaults.aoBackdropFloorOnly,
  dofAutoFocus: lightingDefaults.dofAutoFocus, dofFocusDistance: lightingDefaults.dofFocusDistance,
  dofFocusRange: lightingDefaults.dofFocusRange, dofStrength: lightingDefaults.dofStrength, dofMaxBlur: lightingDefaults.dofMaxBlur,
});

export function validateViewerOverrides(input) {
  if (!input || input.version !== 1) throw new Error('Unsupported viewer override settings.');
  if (!['off', 'fxaa', 'msaa2', 'msaa4', 'msaa8'].includes(input.aaMode)) throw new Error('Invalid viewer anti-aliasing mode.');
  for (const key of ['enabled', 'ssaoEnabled', 'dofEnabled']) {
    if (typeof input[key] !== 'boolean') throw new Error('Invalid viewer override: ' + key);
  }
  const fields = Object.keys(viewerOverrideDefaults).filter((key) => !['version', 'enabled'].includes(key));
  const values = Object.fromEntries(fields.map((key) => [key, Object.hasOwn(input, key) ? input[key] : viewerOverrideDefaults[key]]));
  const { lighting } = validateLighting({ version: 1, lighting: { ...lightingDefaults, ...values } });
  return { version: 1, enabled: input.enabled, ...Object.fromEntries(fields.map((key) => [key, lighting[key]])) };
}

export function overrideViewerLighting(lighting, overrides) {
  if (overrides === null) return { ...lighting };
  const { version, enabled, ...settings } = validateViewerOverrides(overrides);
  return enabled ? { ...lighting, ...settings } : { ...lighting };
}
