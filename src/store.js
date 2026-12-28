// Searches live in IndexedDB on this device.
const open = new Promise((ok, no) => {
  const r = indexedDB.open('bible-search', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('jobs', { keyPath: 'id' });
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
async function tx(mode, fn) {
  const db = await open;
  return new Promise((ok, no) => {
    const t = db.transaction('jobs', mode);
    const req = fn(t.objectStore('jobs'));
    t.oncomplete = () => ok(req.result);
    t.onerror = t.onabort = () => no(t.error);
  });
}
export const saveJob = (job) => tx('readwrite', (s) => s.put(job));
export const deleteJob = (id) => tx('readwrite', (s) => s.delete(id));
export const allJobs = async () => (await tx('readonly', (s) => s.getAll())).sort((a, b) => b.created - a.created);
