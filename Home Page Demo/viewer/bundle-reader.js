export function createBundleReader() {
  let worker = null, sequence = 0;
  const pending = new Map();
  return (bytes, kind, mode = 'decode') => new Promise((resolve, reject) => {
    if (!worker) {
      worker = new Worker(new URL('./bundle-worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }) => {
        const job = pending.get(data.id);
        if (!job) return;
        pending.delete(data.id);
        if (data.error) job.reject(new Error(data.error)); else job.resolve(data.result);
        if (!pending.size) { worker.terminate(); worker = null; }
      };
      worker.onerror = (event) => {
        for (const job of pending.values()) job.reject(new Error('ZIP worker failed: ' + event.message));
        pending.clear(); worker.terminate(); worker = null;
      };
    }
    const id = ++sequence, copy = bytes.slice();
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, bytes: copy, kind, mode }, [copy.buffer]);
  });
}
