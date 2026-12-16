// What the service worker does with a notification (public/service-worker.js), with a
// stand-in for the browser around it.
// Run: node dev/api-tests/service-worker.test.js api
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const src = fs.readFileSync(path.resolve(process.argv[2], '../public/service-worker.js'), 'utf8');
let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });

function worker(windows) {
  const on = {}, did = { shown: [], opened: [], stores: {}, deleted: [] };
  const store = (n) => (did.stores[n] = did.stores[n] || {});
  const self = { addEventListener: (k, f) => { on[k] = f; }, location: { origin: 'https://app' }, skipWaiting() {},
    registration: { showNotification: async (title, o) => { did.shown.push(Object.assign({ title }, o)); } },
    clients: { matchAll: async () => windows || [], openWindow: async (u) => { did.opened.push(u); }, claim: async () => {} } };
  const caches = { open: async (n) => ({ put: async (k, r) => { store(n)[k] = await r.text(); } }), keys: async () => ['ebcc-shell-v1', 'ebcc-link'], delete: async (n) => { did.deleted.push(n); } };
  vm.runInNewContext(src, { self, caches, URL, Response, Promise, Date, JSON, encodeURIComponent, fetch: async () => {} });
  did.fire = async (k, e) => { let p; on[k](Object.assign({ waitUntil: (x) => { p = x; } }, e)); await p; };
  return did;
}
const tap = (job) => ({ notification: { close() {}, data: { job } } });
(async () => {
  await ok('a message is shown, whatever is in it', async () => {
    const w = worker();
    await w.fire('push', { data: { json: () => ({ title: 'Scope item done', body: 'TEX JOB: Lime', job: '26-1', tag: 'done:1' }) } });
    await w.fire('push', { data: null });
    assert.deepStrictEqual(w.shown.map((x) => [x.title, x.body, x.data.job, x.tag]), [['Scope item done', 'TEX JOB: Lime', '26-1', 'done:1'], ['EBCC Field Assistant', '', '', undefined]]);
  });
  await ok('a tap opens the app on the job when it is closed', async () => {
    const w = worker(); await w.fire('notificationclick', tap('26-1&x')); await w.fire('notificationclick', tap(''));
    assert.deepStrictEqual(w.opened, ['/?job=26-1%26x', '/']);
  });
  await ok('an app that is open is brought forward and told, not reloaded', async () => {
    const seen = []; const w = worker([{ focus: async () => { seen.push('focus'); }, postMessage: (m) => seen.push(m.type) }]);
    await w.fire('notificationclick', tap('26-1'));
    assert.deepStrictEqual([w.opened, seen], [[], ['focus', 'open-job']]); assert.strictEqual(JSON.parse(w.stores['ebcc-link']['/open-job']).code, '26-1');
  });
  await ok('an update clears the old shell and leaves a waiting link alone', async () => {
    const w = worker(); await w.fire('activate', {}); assert.deepStrictEqual(w.deleted, ['ebcc-shell-v1']);
  });
  console.log(passed + ' passed');
})();
