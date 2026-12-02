let sources = {};
const loadedAssets = new Map();
export function setPreviewAssetSources(value) { sources = { ...value }; }
export function getPreviewAssetSources() { return { ...sources }; }
export function snapshotPreviewAssets() { return Object.fromEntries(loadedAssets); }
export function rememberPreviewAsset(filename, bytes) { loadedAssets.set(filename, bytes); }
export function getPreviewAssetBytes(filename) {
  const bytes = loadedAssets.get(filename);
  if (!bytes) throw new Error(`${filename} has not loaded successfully. Update the asset before exporting.`);
  return bytes;
}
async function fetchPreviewAsset(filename) {
  if (sources[filename] instanceof Uint8Array) {
    return new Response(sources[filename], { headers: { 'X-Preview-Asset-Source': 'imported project ZIP' } });
  }
  const response = await fetch(sources[filename] || './assets/' + filename + '?reload=' + Date.now(), { cache: 'no-store' });
  if (!response.ok) throw new Error(`${filename} could not be read (${response.status}).`);
  return response;
}

export async function loadPreviewFbx(loader, filename) {
  const response = await fetchPreviewAsset(filename);
  const bytes = await response.arrayBuffer();
  try {
    const object = loader.parse(bytes, './assets/');
    return { object, bytes: new Uint8Array(bytes),
      source: response.headers.get('X-Preview-Asset-Source') || 'served assets folder' };
  } catch (error) {
    throw new Error(`${filename} could not be decoded: ${error.message || 'invalid or unsupported file.'}`);
  }
}

export async function loadPreviewTexture(loader, filename) {
  const response = await fetchPreviewAsset(filename);
  const bytes = await response.arrayBuffer();
  const url = URL.createObjectURL(new Blob([bytes]));
  try {
    const texture = await loader.loadAsync(url);
    return { texture, bytes: new Uint8Array(bytes), source: response.headers.get('X-Preview-Asset-Source') || 'served assets folder' };
  } catch (error) {
    throw new Error(`${filename} could not be decoded: ${error.message || 'invalid or unsupported file.'}`);
  } finally { URL.revokeObjectURL(url); }
}
