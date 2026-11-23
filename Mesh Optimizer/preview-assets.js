export async function loadPreviewTexture(loader, filename) {
  const response = await fetch('./assets/' + filename + '?reload=' + Date.now(), { cache: 'no-store' });
  if (!response.ok) throw new Error(`${filename} could not be read (${response.status}).`);
  const url = URL.createObjectURL(await response.blob());
  try {
    const texture = await loader.loadAsync(url);
    return { texture, source: response.headers.get('X-Preview-Asset-Source') || 'served assets folder' };
  } catch (error) {
    throw new Error(`${filename} could not be decoded: ${error.message || 'invalid or unsupported file.'}`);
  } finally { URL.revokeObjectURL(url); }
}
