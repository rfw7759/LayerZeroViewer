import { parseGlb, serializeGlb } from './pipeline.js';
import { validateAnimationViews } from './look-settings.js';

function validate(value) {
  const document = validateAnimationViews(value);
  if (document.models.length !== 1) throw new Error('GLB saved views must describe exactly one model.');
  return document;
}

export function readGlbViews(buffer) {
  const value = parseGlb(buffer).json.asset?.extras?.layerzeroAnimationViews;
  return value === undefined ? null : validate(value);
}

export function writeGlbViews(buffer, views) {
  const document = validate(views), { json, bin } = parseGlb(buffer);
  const extras = json.asset.extras;
  if (extras !== undefined && (!extras || typeof extras !== 'object' || Array.isArray(extras))) {
    throw new Error('Cannot add saved views: GLB asset extras must be an object.');
  }
  json.asset.extras = { ...extras, layerzeroAnimationViews: document };
  return serializeGlb(json, bin);
}
