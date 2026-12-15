// Checks of the Clue connection test (api/clue-status, shared/clueApi.js) against a
// stand-in for Clue. Nothing here reaches the real one.
// Run: node dev/api-tests/clue-status.test.js api
const assert = require('assert');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const h = require('./harness')(apiDir);
const clueApi = require(path.join(apiDir, 'shared/clueApi.js'));

const admin = { id: 'u-admin', email: 'pm@example.com', name: 'Pat Manager', role: 'admin' };
const hand = { id: 'u-hand', email: 'hand@example.com', name: 'Field Hand', role: 'user' };
const SECRET = 'not-a-real-token';
let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });

let calls = [], answer;
global.fetch = async (url, opts) => { calls.push({ url: String(url), opts }); return answer(String(url), opts); };
const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => { if (body === undefined) throw new SyntaxError('not JSON'); return body; } });
const good = () => reply(200, { success: true, data: [{ firstName: 'Robin', lastName: 'Sample', phoneNumber: '+15555550100' }], total: 42 });
const test = (user) => { calls = []; return h.call('clue-status', user, {}); };
const why = (r) => r.body.checks.map((c) => c.why);

(async () => {
  delete process.env.CLUE_TOKEN_NAME; delete process.env.CLUE_TOKEN;
  answer = good;
  await ok('signed out and non-admins get nothing, and Clue is not called', async () => {
    assert.strictEqual((await test(null)).status, 401);
    assert.strictEqual((await test(hand)).status, 403);
    assert.strictEqual(calls.length, 0);
  });
  await ok('settings not filled in are named, and Clue is not called', async () => {
    assert.deepStrictEqual((await test(admin)).body, { ok: false, missing: ['CLUE_TOKEN_NAME', 'CLUE_TOKEN'], checks: [] });
    process.env.CLUE_TOKEN_NAME = 'field-assistant'; process.env.CLUE_TOKEN = '  ';
    assert.deepStrictEqual((await test(admin)).body.missing, ['CLUE_TOKEN']);
    assert.strictEqual(calls.length, 0);
  });
  process.env.CLUE_TOKEN = ' ' + SECRET + '\n';   // pasted with a stray space and line end
  await ok('connected: a count for each list, and no records or token in the answer', async () => {
    const r = await test(admin);
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.ok, true);
    assert.deepStrictEqual(r.body.checks.map((c) => [c.key, c.ok, c.count]), [['people', true, 42], ['projects', true, 42], ['equipment', true, 42], ['planner', true, 42]]);
    assert.ok(!/Robin|5550100|not-a-real/.test(JSON.stringify(r.body)));
  });
  await ok('every call is a GET to Clue, signed with the token, and never follows a redirect', async () => {
    assert.strictEqual(calls.length, 4);
    calls.forEach((c) => {
      assert.ok(c.url.startsWith('https://public.getclue.com/v1/')); assert.strictEqual(c.opts.method, 'GET'); assert.strictEqual(c.opts.redirect, 'error');
      assert.strictEqual(Buffer.from(c.opts.headers.Authorization.slice(6), 'base64').toString(), 'field-assistant:' + SECRET);
      assert.ok(!c.url.includes(SECRET)); assert.ok(/page_size=1(&|$)/.test(c.url));
    });
    assert.ok(calls.some((c) => /planner\/projects\?start_date=\d{4}-\d\d-\d\d&end_date=\d{4}-\d\d-\d\d/.test(c.url)));
    await assert.rejects(clueApi.clueGet('workorders'), /Not a Clue list/); await assert.rejects(clueApi.clueGet('constructor'), /Not a Clue list/);
  });
  await ok('a refused token is reported in the body, never as this call\'s own 401', async () => {
    answer = () => reply(401, { success: false });
    const r = await test(admin);
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.ok, false); assert.deepStrictEqual(why(r), ['token', 'token', 'token', 'token']);
  });
  await ok('each other failure has its own reason, and one failing list does not hide the rest', async () => {
    answer = (u) => {
      if (/users/.test(u)) return reply(403); if (/v1\/projects/.test(u)) return reply(429);
      if (/assets/.test(u)) { const e = new Error('slow'); e.name = 'TimeoutError'; throw e; }
      throw new TypeError('fetch failed');
    };
    assert.deepStrictEqual(why(await test(admin)), ['denied', 'busy', 'timeout', 'network']);
    answer = (u) => (/users/.test(u) ? reply(500) : /v1\/projects/.test(u) ? reply(200) : /assets/.test(u) ? reply(200, { success: false, data: [] }) : reply(200, { success: true, data: [] }));
    const r = await test(admin);
    assert.deepStrictEqual(why(r).slice(0, 3), ['error', 'error', 'error']); assert.strictEqual(r.body.ok, false);
    assert.deepStrictEqual([r.body.checks[3].ok, r.body.checks[3].count], [true, null], 'answered, but gave no count');
  });
  await ok('the token is never written to the log', async () => {
    const text = JSON.stringify(h.logs);
    assert.ok(/clue-status/.test(text)); assert.ok(!text.includes(SECRET)); assert.ok(!text.includes(Buffer.from('field-assistant:' + SECRET).toString('base64')));
  });
  console.log(passed + ' passed');
})();
