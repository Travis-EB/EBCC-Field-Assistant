// ============================================================================
// READING FROM CLUE (fleet / dispatch / payroll) over its public API.
// READ THIS BEFORE CHANGING IT.
// ============================================================================
// Docs: https://public.getclue.com/v1/swagger-ui (release notes: /v1/changelog).
// Sign-in is Basic auth: the token's NAME is the user name, the token the password.
// Both are app settings — CLUE_TOKEN_NAME and CLUE_TOKEN. They stay on the server:
// never send them to the browser, log them, or put them in an error message.
//
// THIS APP ONLY READS. Travis, 2026-12-15: nothing in Clue is to be changed unless he
// gives permission for it. Clue's token form offers no scopes (2026-12-15), so the token
// itself could change people, projects and equipment in Clue. What keeps that from
// happening is this file: clueGet() is the only way out to Clue, it only sends GET,
// and only to the lists named in LISTS. Keep it that way — do not add another method.
const BASE = 'https://public.getclue.com/v1/';
const LISTS = {
  people: 'users',
  projects: 'projects',
  equipment: 'assets',
  planner: 'planner/projects',
  hours: 'dailycalculations',   // one record a machine a day: operating and idle hours (the CEO Dashboard, shared/dashboardHours.js)
};
const TIMEOUT_MS = 20000;   // the platform cuts a request off at 45 s

const setting = (name) => String(process.env[name] || '').trim();
// The names of the settings that are not filled in ([] = ready to call).
const missingSettings = () => ['CLUE_TOKEN_NAME', 'CLUE_TOKEN'].filter((n) => !setting(n));

// One page of one list. Resolves to { ok: true, data: [...], total } or
// { ok: false, why, status? } — it never throws. why: 'settings' | 'token' (401) |
// 'denied' (403) | 'busy' (429) | 'timeout' | 'network' | 'error' (anything else).
async function clueGet(list, query) {
  if (!Object.prototype.hasOwnProperty.call(LISTS, list)) throw new Error('Not a Clue list this app reads: ' + list);
  if (missingSettings().length) return { ok: false, why: 'settings' };
  const url = new URL(BASE + LISTS[list]);
  Object.keys(query || {}).forEach((k) => url.searchParams.set(k, String(query[k])));
  const auth = 'Basic ' + Buffer.from(setting('CLUE_TOKEN_NAME') + ':' + setting('CLUE_TOKEN'), 'utf8').toString('base64');
  let res;
  try {
    // redirect: 'error' — the token is never carried on to another address
    res = await fetch(url, { method: 'GET', headers: { Authorization: auth, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return { ok: false, status: res.status, why: { 401: 'token', 403: 'denied', 429: 'busy' }[res.status] || 'error' };
    const body = await res.json();
    if (!body || body.success === false || !Array.isArray(body.data)) return { ok: false, status: res.status, why: 'error' };
    return { ok: true, data: body.data, total: Number.isFinite(body.total) ? body.total : null };
  } catch (e) {
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) return { ok: false, why: 'timeout' };
    return res ? { ok: false, status: res.status, why: 'error' } : { ok: false, why: 'network' };
  }
}

// What to tell somebody when a list could not be read ({what} = people, projects).
const SAYS = {
  settings: 'The database is not set up in the app\'s Azure settings yet.',
  token: 'The database refused the token. Check CLUE_TOKEN_NAME and CLUE_TOKEN in the app\'s Azure settings.',
  denied: 'The database token is not allowed to read {what}.',
  busy: 'The database is busy. Try again in a minute.',
  timeout: 'The database took too long to answer. Try again.',
  network: 'Could not reach the database. Try again in a minute.',
  error: 'The database answered with an error. Try again in a minute.',
};
const PAGE_SIZE = 100, MAX_PAGES = 30;

// A whole list: { rows } or { error }. All of it or an error, never a part.
// size = how many to ask for at a time (Clue allows up to 1000). idField = the field that tells one
// record from another, or a function that gives that key. filter = what else to ask the list for
// (a date range, the machines wanted): only ever part of a GET.
async function readAll(list, idField, what, size, filter) {
  const PAGE = size || PAGE_SIZE, keyOf = typeof idField === 'function' ? idField : (x) => x[idField];
  const byId = new Map();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const r = await clueGet(list, Object.assign({}, filter, { page_number: page, page_size: PAGE }));
    if (!r.ok) return { error: (SAYS[r.why] || SAYS.error).replace('{what}', what) };
    const before = byId.size;
    r.data.forEach((x) => { const k = x ? keyOf(x) : null; if (k != null) byId.set(String(k), x); });
    if (r.total != null ? byId.size >= r.total : r.data.length < PAGE) return { rows: [...byId.values()] };
    if (byId.size === before) break;   // nothing new on this page, yet Clue says there are more
  }
  return { error: 'The database sent only part of its ' + what + ' list, so nothing was brought in. Try again.' };
}

module.exports = { BASE, LISTS, missingSettings, clueGet, readAll };
