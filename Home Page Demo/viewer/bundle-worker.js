import { readBundleZip } from './runtime/project-bundle.js';

self.onmessage = ({ data: { id, bytes, kind, mode } }) => {
  try {
    const bundle = readBundleZip(bytes, kind, { manifestOnly: mode === 'manifest' });
    const result = mode === 'decode' ? bundle : { project: bundle.project };
    const transfer = mode === 'decode' ? [result.model, result.pieces, ...Object.values(result.assets).map((a) => a.buffer)].filter(Boolean) : [];
    self.postMessage({ id, result }, [...new Set(transfer)]);
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
};
