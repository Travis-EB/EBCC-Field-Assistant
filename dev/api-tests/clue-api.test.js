// Checks of the one way out to Clue (shared/clueApi.js) against a stand-in for Clue.
// Nothing here reaches the real one.
// Run: node dev/api-tests/clue-api.test.js api
const assert = require('assert');
const path = require('path');
const { clueGet } = require(path.join(path.resolve(process.argv[2]), 'shared/clueApi.js'));

const SECRET = 'not-a-real-token';
let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });

let calls = [], answer;
global.fetch = async (url, opts) => { calls.push({ url: String(url), opts }); return answer(); };
const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => { if (body === undefined) throw new SyntaxError('not JSON'); return body; } });
const why = async (a) => { answer = a; const r = await clueGet('people', {}); assert.strictEqual(r.ok, false); return r.why; };

(async () => {
  delete process.env.CLUE_TOKEN_NAME; delete process.env.CLUE_TOKEN;
  answer = () => reply(200, { success: true, data: [{ firstName: 'Robin' }], total: 42 });
  await ok('without both settings Clue is not called', async () => {
    assert.deepStrictEqual(await clueGet('people', {}), { ok: false, why: 'settings' });
    process.env.CLUE_TOKEN_NAME = 'field-assistant'; process.env.CLUE_TOKEN = '  ';
    assert.deepStrictEqual(await clueGet('people', {}), { ok: false, why: 'settings' });
    assert.strictEqual(calls.length, 0);
  });
  process.env.CLUE_TOKEN = ' ' + SECRET + '\n';   // pasted with a stray space and line end
  await ok('a call is a GET to Clue, signed with the token, and never follows a redirect', async () => {
    assert.deepStrictEqual(await clueGet('people', { page_number: 1, page_size: 1 }), { ok: true, data: [{ firstName: 'Robin' }], total: 42 });
    assert.strictEqual(calls.length, 1);
    const c = calls[0];
    assert.strictEqual(c.url, 'https://public.getclue.com/v1/users?page_number=1&page_size=1');
    assert.strictEqual(c.opts.method, 'GET'); assert.strictEqual(c.opts.redirect, 'error');
    assert.strictEqual(Buffer.from(c.opts.headers.Authorization.slice(6), 'base64').toString(), 'field-assistant:' + SECRET);
  });
  await ok('only the named lists can be asked for', async () => {
    await assert.rejects(clueGet('workorders'), /Not a Clue list/); await assert.rejects(clueGet('constructor'), /Not a Clue list/);
    assert.strictEqual(calls.length, 1);
  });
  await ok('each failure has its own reason, and none of them throws', async () => {
    assert.strictEqual(await why(() => reply(401, { success: false })), 'token');
    assert.strictEqual(await why(() => reply(403)), 'denied');
    assert.strictEqual(await why(() => reply(429)), 'busy');
    assert.strictEqual(await why(() => { const e = new Error('slow'); e.name = 'TimeoutError'; throw e; }), 'timeout');
    assert.strictEqual(await why(() => { throw new TypeError('fetch failed'); }), 'network');
    assert.strictEqual(await why(() => reply(500)), 'error');
    assert.strictEqual(await why(() => reply(200)), 'error', 'not JSON');
    assert.strictEqual(await why(() => reply(200, { success: false, data: [] })), 'error');
    answer = () => reply(200, { success: true, data: [] });
    assert.deepStrictEqual(await clueGet('people', {}), { ok: true, data: [], total: null }, 'answered, but gave no count');
  });
  console.log(process.exitCode ? '\nFAILED' : '\n' + passed + ' checks passed');
})();
