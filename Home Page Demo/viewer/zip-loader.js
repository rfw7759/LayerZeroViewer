import { readBundleZip } from './runtime/project-bundle.js';
import { createBundleReader } from './bundle-reader.js';

export const moduleIds = ['hero', 'sts', 'pdu', 'rpp'];

export function resolveModuleBundles(records, id) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(id) || id === 'all') throw new Error('Unknown product module.');
  return Object.fromEntries(['model', 'scene'].map((kind) =>
    [kind, records.get(`${id}:${kind}`) || records.get(`all:${kind}`) || null]));
}

export function readZipSelection(bytes, kind) {
  if (!['model', 'scene'].includes(kind)) throw new Error('Unknown ZIP type.');
  return readBundleZip(bytes, kind);
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('layerzero-viewer-bundles', 2);
    request.onupgradeneeded = () => {
      for (const name of ['bundles', 'metadata']) if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name, { keyPath: 'key' });
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Close other Home Page tabs so ZIP storage can open.'));
    request.onsuccess = () => resolve(request.result);
  });
}

function transaction(database, mode, action, store = 'bundles') {
  return new Promise((resolve, reject) => {
    const tx = database.transaction(store, mode);
    const request = action(tx.objectStore(store));
    tx.oncomplete = () => resolve(request?.result);
    tx.onerror = () => reject(tx.error || request?.error || new Error('ZIP storage failed.'));
    tx.onabort = () => reject(tx.error || new Error('ZIP storage was cancelled.'));
  });
}

function writeRecords(database, updates, remove = []) {
  return new Promise((resolve, reject) => {
    const tx = database.transaction(['bundles', 'metadata'], 'readwrite');
    for (const record of updates) {
      tx.objectStore('bundles').put({ key: record.key, name: record.name, bytes: record.bytes });
      tx.objectStore('metadata').put({ key: record.key, name: record.name, project: record.project });
    }
    for (const key of remove) for (const store of ['bundles', 'metadata']) tx.objectStore(store).delete(key);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('ZIP storage was cancelled.'));
  });
}

export async function setupZipLoader(document) {
  const form = document.querySelector('[data-zip-loader]');
  if (!form) throw new Error('Home Page ZIP loader controls are missing.');
  const status = form.querySelector('[data-zip-status]');
  const target = form.querySelector('[name="zip-target"]');
  const apply = form.querySelector('[data-zip-apply]'), reset = form.querySelector('[data-zip-reset]');
  const report = (text, error = false) => {
    status.textContent = text; status.setAttribute('role', error ? 'alert' : 'status');
    status.classList.toggle('is-error', error);
    if (error) console.error(text);
  };
  try {
    const database = await openDatabase();
    database.onversionchange = () => database.close();
    const readBundle = createBundleReader();
    const saved = await transaction(database, 'readonly', (store) => store.getAll(), 'metadata');
    const records = new Map(saved.map((record) => [record.key, record]));
    const keys = await transaction(database, 'readonly', (store) => store.getAllKeys());
    for (const key of keys) {
      if (records.has(key)) continue;
      report('Indexing existing ZIP metadata...');
      const record = await transaction(database, 'readonly', (store) => store.get(key));
      const kind = key.split(':').pop();
      const { project } = await readBundle(record.bytes, kind, 'manifest');
      const metadata = { key, name: record.name, project };
      await transaction(database, 'readwrite', (store) => store.put(metadata), 'metadata');
      records.set(key, metadata);
    }
    const ids = [...new Set([...moduleIds, ...[...document.querySelectorAll('iframe[data-viewer], iframe[data-src]')]
      .map((frame) => new URL(frame.dataset.src || frame.src, document.defaultView.location.href).searchParams.get('id')).filter(Boolean)])];
    for (const id of ids) {
      if (![...target.options].some((option) => option.value === id)) {
        const option = document.createElement('option'); option.value = id; option.textContent = id.toUpperCase(); target.append(option);
      }
    }
    const rows = form.querySelector('[data-zip-assignments]');
    for (const id of ids) {
      const pair = resolveModuleBundles(records, id);
      const row = document.createElement('li');
      row.textContent = `${id.toUpperCase()}: model ${pair.model?.name || '(not set)'}; scene ${pair.scene?.name || '(not set)'}`;
      rows.append(row);
    }
    report('Choose both ZIPs for All modules to replace the hero and all three products. Later choose just one ZIP to update it independently.');
    apply.disabled = reset.disabled = false;
    let saving = false;
    apply.addEventListener('click', async () => {
      if (saving) return;
      saving = true; apply.disabled = reset.disabled = true;
      try {
        const updates = [];
        for (const kind of ['model', 'scene']) {
          const file = form.querySelector(`[name="zip-${kind}"]`).files[0];
          if (!file) continue;
          report(`Checking ${file.name}...`);
          const bytes = new Uint8Array(await file.arrayBuffer());
          const { project } = await readBundle(bytes, kind, 'validate');
          updates.push({ key: `${target.value}:${kind}`, bytes, name: file.name, project });
        }
        if (!updates.length) throw new Error('Choose a model ZIP, a scene ZIP, or both.');
        await writeRecords(database, updates);
        report('ZIPs saved in this browser. Reloading modules...');
        location.reload();
      } catch (error) { report('ZIP update failed: ' + error.message, true); }
      finally { saving = false; apply.disabled = reset.disabled = false; }
    });
    reset.addEventListener('click', async () => {
      if (saving) return;
      saving = true; apply.disabled = reset.disabled = true;
      try {
        await writeRecords(database, [], ['model', 'scene'].map((kind) => `${target.value}:${kind}`));
        location.reload();
      } catch (error) { report('ZIP reset failed: ' + error.message, true); }
      finally { saving = false; apply.disabled = reset.disabled = false; }
    });
    const pending = new Map();
    const read = (metadata, kind) => {
      if (!pending.has(metadata.key)) {
        const job = (async () => {
          const record = await transaction(database, 'readonly', (store) => store.get(metadata.key));
          if (!record) throw new Error('Saved ZIP is missing: ' + metadata.name);
          return readBundle(record.bytes, kind);
        })().finally(() => pending.delete(metadata.key));
        pending.set(metadata.key, job);
      }
      return pending.get(metadata.key);
    };
    const assignments = new Map();
    for (const id of ids) {
      const pair = resolveModuleBundles(records, id);
      if (pair.model && pair.scene) assignments.set(id, {
        project: pair.model.project,
        async load() {
          const [model, scene] = await Promise.all([read(pair.model, 'model'), read(pair.scene, 'scene')]);
          return { model, scene };
        },
      });
    }
    return assignments;
  } catch (error) {
    report('ZIP storage/load failed: ' + error.message + ' Serve the demo over HTTP and allow browser storage.', true);
    throw error;
  }
}
