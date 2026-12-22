/* EBCC Field Assistant — auth gate + record sync + admin console.
 * Loaded (deferred) after the main app script. Adds a backend without changing
 * any existing calculator/ticket logic. Records mirror the app's localStorage
 * keys up to Azure; calculators stay local.
 */
(function () {
  'use strict';

  // localStorage key  ->  server record type
  var SYNC_MAP = {
    'ebcc_trucking_tickets_v1': 'trucking_tickets',
    'ebcc_load_count_v1': 'load_count',
    'ebcc_ewt_records_v1': 'ewt_records',
    'ebcc_ewt_drafts_v1': 'ewt_drafts',
    // Daily per-project JHAs — created on one device, signed on another,
    // so they merge both directions like EWT drafts.
    'ebcc_jha_records_v1': 'jha_records',
    // Incident reports — same by-id merge as JHAs
    'ebcc_incident_reports_v1': 'incident_reports',
    // Tailgate talks (attendance records) — same by-id merge
    'ebcc_toolbox_records_v1': 'toolbox_records',
    // Posted spreads (explicit snapshots for admin review)
    'ebcc_cpy_posts_v1': 'cpy_posts',
    'ebcc_flat_posts_v1': 'flat_posts',
    'ebcc_lime_posts_v1': 'lime_posts',
    'ebcc_flexbase_posts_v1': 'flexbase_posts',
    // Calculator tabs — synced so the admin can review them per user
    'ebcc_cpy_state_v1': 'cpy_state',
    'ebcc_flat_state_v1': 'flat_state',
    'ebcc_lime_state_v1': 'lime_state',
    'ebcc_flexbase_state_v1': 'flexbase_state',
    // Saved contacts for the Send boxes — added on any device, so they merge like drafts
    'ebcc_saved_contacts_v1': 'saved_contacts'
  };
  var EWT_KEY = 'ebcc_ewt_records_v1';
  var DRAFTS_KEY = 'ebcc_ewt_drafts_v1';
  var JHA_KEY = 'ebcc_jha_records_v1';
  var IR_KEY = 'ebcc_incident_reports_v1';
  var TB_KEY = 'ebcc_toolbox_records_v1';
  var CONTACTS_KEY = 'ebcc_saved_contacts_v1';
  var PENDING_KEY = 'ebcc_sync_pending';
  var HYDRATED_FLAG = 'ebcc_hydrated_once';

  var ME = null;
  var pushTimers = {};
  // The native localStorage.setItem, captured before installSyncHooks wraps it.
  // (Kept in a closure var — properties assigned onto localStorage itself get
  // stringified, which would turn this function into useless text.)
  var origSetItem = localStorage.setItem.bind(localStorage);

  // ---------- small helpers ----------
  function apiFetch(url, opts) {
    opts = opts || {};
    opts.headers = opts.headers || {};
    if (opts.body && typeof opts.body !== 'string') {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }
    return fetch(url, opts);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function getPending() {
    try { return JSON.parse(localStorage.getItem(PENDING_KEY) || '{}'); } catch (e) { return {}; }
  }
  function setPending(p) {
    try { localStorage.setItem(PENDING_KEY, JSON.stringify(p)); } catch (e) {}
  }

  // ---------- auth gate ----------
  // Two answers decide what happens at start-up:
  //   /.auth/me  — does Microsoft sign-in say this browser is signed in?
  //   /api/me    — does OUR server recognise the user?
  // The sign-in page forwards a signed-in browser straight back here, so this
  // gate must never send a signed-in browser there: when the two answers
  // disagree that is an endless app -> sign-in -> app loop. In that case try one
  // fresh sign-in, and if the server still will not answer, run on this
  // device's data and say so.
  var RELOGIN_KEY = 'ebcc_relogin_at';
  var RELOGIN_URL = '/.auth/login/aad?post_login_redirect_uri=/';
  var RELOGIN_EVERY_MS = 10 * 60 * 1000;
  var retryTimer = null;
  var retryDelay = 15000;
  var lastIdentity = null;

  function fetchIdentity() {
    return fetch('/.auth/me', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; })
      .then(function (auth) {
        // 'yes' / 'no' only when the sign-in layer actually answered.
        var signedIn = (auth && typeof auth === 'object' && 'clientPrincipal' in auth)
          ? (auth.clientPrincipal ? 'yes' : 'no') : 'unknown';
        // Read the user's full name from the login ticket claims and pass it along
        // so the server can store a friendly display name instead of the email.
        var name = '';
        try {
          var claims = (auth && auth.clientPrincipal && auth.clientPrincipal.claims) || [];
          for (var i = 0; i < claims.length; i++) {
            var t = claims[i].typ;
            if (t === 'name' || t === 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name') {
              name = claims[i].val || '';
              break;
            }
          }
        } catch (e) {}
        return apiFetch('/api/me' + (name ? '?name=' + encodeURIComponent(name.slice(0, 80)) : ''), { cache: 'no-store' })
          .then(function (r) {
            return r.text().then(function (txt) {
              var me = null;
              try { me = JSON.parse(txt); } catch (e) {}
              if (!me || typeof me !== 'object') me = null;
              return { signedIn: signedIn, status: r.status, txt: txt, me: me };
            });
          });
      });
  }

  // What the two answers add up to.
  function judgeIdentity(id) {
    var me = id.me;
    if (me && me.authenticated !== false && (me.disabled || me.userId)) return 'ok';
    var rejected = id.status === 401 || id.status === 403 || (me && me.authenticated === false);
    if (id.signedIn === 'yes') {
      // Signed in with Microsoft, but our server did not hand back an identity.
      if (rejected || (!me && id.status < 500)) return 'unrecognised';
      return 'trouble';
    }
    if (me && me.authenticated !== false) return 'trouble'; // a server error it reported as JSON
    // The sign-in layer did not answer either and the server is erroring: an
    // outage, not a signed-out user — the sign-in page could not help.
    if (id.signedIn === 'unknown' && !rejected && id.status >= 500) return 'trouble';
    return 'signin';
  }

  function boot() {
    var debug = /[?&]debug=1/.test(window.location.search);
    fetchIdentity().then(function (id) {
      lastIdentity = id;
      if (debug) showDebug(id.status, '/.auth/me signed in: ' + id.signedIn + ' | ' + id.txt);
      var verdict = judgeIdentity(id);
      if (verdict === 'ok') { signedInAs(id.me); return; }
      if (verdict === 'signin') {
        if (!debug) window.location.replace('/login.html');
        return;
      }
      if (verdict === 'unrecognised' && !debug && reloginAllowed()) {
        // A fresh sign-in ticket clears a stale session; Microsoft does it
        // without a prompt when the account is already signed in. Once per
        // ten minutes at most, so this can never become a loop of its own.
        try { origSetItem(RELOGIN_KEY, String(Date.now())); } catch (e) {}
        window.location.replace(RELOGIN_URL);
        return;
      }
      runOnDevice(verdict);
    }).catch(function (e) {
      // Offline: let the app run on local data, and keep checking for the
      // server. The moment it answers the app signs in and syncs — without
      // that, anything filed after signal came back went out as a PDF but
      // never reached the account (the sync only runs once signed in).
      if (debug) showDebug(0, 'fetch failed: ' + (e && e.message));
      runOnDevice('');
    });
  }

  function reloginAllowed() {
    var last = 0;
    try { last = parseInt(localStorage.getItem(RELOGIN_KEY) || '0', 10) || 0; } catch (e) { return false; }
    return Math.abs(Date.now() - last) > RELOGIN_EVERY_MS;
  }

  function signedInAs(me) {
    if (me.disabled) { showDisabled(me); return; }
    ME = me;
    window.EBCC_ME = me; // page features (e.g. JHA "Prepared By") read the signed-in name
    // The CEO Dashboard is only in the menu for executives (the server checks every figure).
    if (me.dash) document.querySelectorAll('.dash-only').forEach(function (el) { el.style.display = ''; });
    maybeRequireName(me);

    renderAccountMenu(me);
    renderProfileTab(me);
    pushRefresh();
    if (me.isAdmin) enableAdmin();
    // The schedule drew before we knew who this is: redraw it so its edit controls
    // match what this account may change (me.sched).
    try { if (typeof window.ajRefresh === 'function' && (window.EBCC_PROJECTS || []).length) window.ajRefresh(); } catch (e) {}
    hydrateFromServer().then(function () {
      installSyncHooks();
      flushPending();
      // Signed in and merged with the account: the page sends any safety
      // record that is still owed a PDF (see safetySweep in index.html).
      try { window.dispatchEvent(new CustomEvent('ebcc-ready')); } catch (e) {}
    });
  }

  // The server is not giving us an identity. Keep the app usable on what this
  // device already holds (nothing is pushed while ME is empty — changes stay
  // flagged as pending), tell the user, and keep checking in the background.
  var deviceModeListening = false;
  function runOnDevice(verdict) {
    installSyncHooks();
    if (verdict) showServerNotice(verdict);   // '' = plain offline start: no notice, just keep watching
    scheduleIdentityRetry();
    if (deviceModeListening) return;
    deviceModeListening = true;
    window.addEventListener('online', function () { checkIdentityAgain(false); });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') checkIdentityAgain(false);
    });
  }

  function scheduleIdentityRetry() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(function () { checkIdentityAgain(false); }, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 5 * 60 * 1000);
  }

  var checkingIdentity = false;
  var serverIsBack = false;
  function checkIdentityAgain(byHand) {
    if (ME || checkingIdentity || serverIsBack) return;
    checkingIdentity = true;
    var note = document.getElementById('server-notice-msg');
    if (byHand && note) note.textContent = 'Checking…';
    fetchIdentity().then(function (id) {
      checkingIdentity = false;
      lastIdentity = id;
      var verdict = judgeIdentity(id);
      if (verdict === 'ok') {
        clearTimeout(retryTimer);
        if (byHand) { window.location.reload(); return; }
        // Sign in right here, in the background. Everything entered meanwhile
        // is flagged "not yet synced" and goes up now. (This used to wait for
        // someone to tap Reload — a report filed before they did had its PDF
        // sent but never reached the account.)
        serverIsBack = true;
        if (document.getElementById('server-notice')) showServerNotice('back');
        signedInAs(id.me);
        return;
      }
      if (verdict === 'signin') { window.location.replace('/login.html'); return; }
      showServerNotice(verdict);
      scheduleIdentityRetry();
    }).catch(function () {
      checkingIdentity = false;
      if (byHand) showServerNotice('offline');
      scheduleIdentityRetry();
    });
  }

  function showServerNotice(kind) {
    var bar = document.getElementById('server-notice');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'server-notice';
      bar.setAttribute('role', 'status');
      bar.style.cssText = 'position:sticky;top:0;z-index:1200;background:#92400e;color:#fff;padding:10px 14px;font:13px/1.45 Inter,system-ui,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.25)';
      var btn = 'font:600 12px/1 Inter,system-ui,sans-serif;padding:8px 11px;border-radius:7px;border:1px solid rgba(255,255,255,.55);background:transparent;color:#fff;cursor:pointer;text-decoration:none;display:inline-block';
      bar.innerHTML =
        '<div style="max-width:980px;margin:0 auto">' +
          '<div id="server-notice-msg" style="font-weight:600"></div>' +
          '<div id="server-notice-sub" style="opacity:.9;margin-top:2px"></div>' +
          '<div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px">' +
            '<button type="button" id="server-notice-retry" style="' + btn + ';background:#fff;color:#92400e;border-color:#fff">Try again</button>' +
            '<a id="server-notice-signin" href="' + RELOGIN_URL + '" style="' + btn + '">Sign in again</a>' +
            '<button type="button" id="server-notice-more" style="' + btn + '">Details</button>' +
          '</div>' +
          '<pre id="server-notice-detail" style="display:none;margin:8px 0 0;padding:8px 10px;background:rgba(0,0,0,.28);border-radius:7px;font:11px/1.45 ui-monospace,Consolas,monospace;white-space:pre-wrap;word-break:break-all;max-height:30vh;overflow:auto;user-select:text;-webkit-user-select:text"></pre>' +
        '</div>';
      document.body.insertBefore(bar, document.body.firstChild);
      document.getElementById('server-notice-retry').addEventListener('click', function () {
        if (bar.getAttribute('data-kind') === 'back') { window.location.reload(); return; }
        checkIdentityAgain(true);
      });
      document.getElementById('server-notice-more').addEventListener('click', function () {
        var d = document.getElementById('server-notice-detail');
        d.style.display = d.style.display === 'none' ? 'block' : 'none';
      });
    }
    bar.setAttribute('data-kind', kind);
    var msg = document.getElementById('server-notice-msg');
    var sub = document.getElementById('server-notice-sub');
    var retry = document.getElementById('server-notice-retry');
    var signin = document.getElementById('server-notice-signin');
    var more = document.getElementById('server-notice-more');
    retry.textContent = 'Try again';
    retry.style.display = 'inline-block';
    signin.style.display = 'inline-block';
    more.style.display = 'inline-block';
    bar.style.background = '#92400e';
    retry.style.color = '#92400e';
    var local = 'You can keep working — what you enter is saved on this device and syncs once the server answers. Sending and Job Books need the server.';
    if (kind === 'back') {
      bar.style.background = '#065f46';
      retry.style.color = '#065f46';
      msg.textContent = 'The server is back — you are signed in.';
      sub.textContent = 'What you entered is syncing now.';
      retry.style.display = 'none';
      signin.style.display = 'none';
      setTimeout(function () { var gone = document.getElementById('server-notice'); if (gone && gone.getAttribute('data-kind') === 'back') gone.remove(); }, 8000);
      more.style.display = 'none';
      document.getElementById('server-notice-detail').style.display = 'none';
    } else if (kind === 'offline') {
      msg.textContent = 'No connection to the server.';
      sub.textContent = local;
    } else if (kind === 'unrecognised') {
      msg.textContent = 'You are signed in, but the server is not recognising your sign-in.';
      sub.textContent = local;
    } else {
      msg.textContent = 'The server is not answering properly.';
      sub.textContent = local;
    }
    var id = lastIdentity || {};
    var d = document.getElementById('server-notice-detail');
    d.textContent = 'Send this to Travis:\n' +
      new Date().toLocaleString() + '\n' +
      'Microsoft sign-in: ' + (id.signedIn || '?') + '\n' +
      '/api/me status: ' + (id.status == null ? '?' : id.status) + '\n' +
      String(id.txt == null ? '' : id.txt).replace(/\s+/g, ' ').slice(0, 600);
  }

  // ---------- first-login name gate ----------
  // Entra doesn't always send a name claim and not everyone is on the company
  // contact list, so an account can land with its email as the display name.
  // When that happens, block the app behind a required "your full name" prompt
  // once; the server marks the answer user-set and never overwrites it.
  function maybeRequireName(me) {
    if (!me) return;
    var n = String(me.name || '').trim();
    if (n && n.toLowerCase() !== String(me.email || '').trim().toLowerCase()) return;
    if (document.getElementById('name-gate')) return;
    var ov = document.createElement('div');
    ov.id = 'name-gate';
    ov.style.cssText = 'position:fixed;inset:0;z-index:2000;background:rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;padding:16px';
    ov.innerHTML =
      '<div style="background:var(--card,#fff);color:var(--dark,#1f2937);border-radius:14px;padding:20px;max-width:420px;width:100%;box-shadow:0 18px 50px rgba(0,0,0,.35)">' +
        '<div style="font-weight:700;font-size:17px;margin-bottom:4px">Welcome to the Field Assistant</div>' +
        '<p style="font-size:13px;color:var(--gray,#6b7280);margin:0 0 12px">Enter your full name — it goes on your tickets, JHA sign-offs, and reports.</p>' +
        '<input id="name-gate-input" type="text" autocomplete="name" placeholder="First Last" style="width:100%;box-sizing:border-box;padding:11px 12px;border:1px solid var(--border,#e5e7eb);border-radius:8px;font-size:15px;font-family:inherit;background:var(--card,#fff);color:inherit">' +
        '<div id="name-gate-err" style="color:#dc2626;font-size:12px;min-height:16px;margin:6px 0 2px"></div>' +
        '<button id="name-gate-save" style="width:100%;padding:11px;border:none;border-radius:8px;background:var(--blue,#2563eb);color:#fff;font-weight:600;font-size:15px;font-family:inherit;cursor:pointer">Save name</button>' +
      '</div>';
    document.body.appendChild(ov);
    var input = document.getElementById('name-gate-input');
    var err = document.getElementById('name-gate-err');
    var btn = document.getElementById('name-gate-save');
    setTimeout(function () { try { input.focus(); } catch (e) {} }, 50);
    function save() {
      var v = input.value.replace(/\s+/g, ' ').trim();
      if (v.length < 2 || v.indexOf(' ') < 0) { err.textContent = 'Type your first and last name.'; return; }
      btn.disabled = true;
      err.textContent = '';
      apiFetch('/api/me', { method: 'POST', body: { name: v } })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (res) {
          if (res && res.name) {
            ME.name = res.name;
            window.EBCC_ME = ME;
            try { renderAccountMenu(ME); renderProfileTab(ME); } catch (e) {}
            ov.remove();
          } else {
            btn.disabled = false;
            err.textContent = 'Could not save — try again.';
          }
        })
        .catch(function () {
          btn.disabled = false;
          err.textContent = navigator.onLine ? 'Could not save — try again.' : 'Offline — reconnect and try again.';
        });
    }
    btn.addEventListener('click', save);
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') save(); });
  }
  window.__ebccNameGate = maybeRequireName; // exposed for the dev harness

  function showDebug(status, txt) {
    var box = document.createElement('div');
    box.style.cssText = 'position:fixed;left:10px;right:10px;bottom:10px;z-index:99999;background:#111827;color:#e5e7eb;border-radius:12px;padding:14px;font:12px/1.5 monospace;box-shadow:0 8px 30px rgba(0,0,0,.4);word-break:break-all;max-height:45vh;overflow:auto';
    function localCount(key) {
      try { var v = JSON.parse(localStorage.getItem(key) || 'null'); return Array.isArray(v) ? v.length : (v ? 1 : 0); }
      catch (e) { return '?'; }
    }
    var syncLine = 'pending: ' + JSON.stringify(getPending()) +
      ' | local — spreads: ' + localCount('ebcc_cpy_posts_v1') +
      ', flat posts: ' + localCount('ebcc_flat_posts_v1') +
      ', ewt: ' + localCount('ebcc_ewt_records_v1') +
      ' | status: ' + ((document.getElementById('sync-status') || {}).textContent || '(menu closed)');
    box.innerHTML = '<div style="color:#fbbf24;font-weight:700;margin-bottom:6px">DIAGNOSTIC — /api/me (tap to close)</div>' +
      '<div>HTTP status: <b>' + status + '</b></div>' +
      '<div style="margin-top:6px">' + esc(String(txt).slice(0, 1200)) + '</div>' +
      '<div style="margin-top:6px;color:#93c5fd">SYNC — ' + esc(syncLine) + '</div>';
    box.addEventListener('click', function () { box.remove(); });
    document.body.appendChild(box);
  }

  function showDisabled(me) {
    var o = document.createElement('div');
    o.style.cssText = 'position:fixed;inset:0;z-index:9999;background:#1851a2;color:#fff;display:flex;align-items:center;justify-content:center;padding:24px;text-align:center;font-family:Inter,system-ui,sans-serif';
    o.innerHTML = '<div style="max-width:340px"><img src="/icons/icon-192.png" style="width:72px;height:72px;border-radius:16px;background:#fff;padding:6px"><h1 style="font-size:20px;margin:16px 0 8px">Access paused</h1>' +
      '<p style="font-size:14px;color:rgba(255,255,255,.8);line-height:1.5">Your account (' + esc(me.email) + ') is currently disabled. Contact your administrator to restore access.</p>' +
      '<a href="/.auth/logout?post_logout_redirect_uri=/login.html" style="display:inline-block;margin-top:20px;background:#fff;color:#1f2937;text-decoration:none;padding:10px 18px;border-radius:10px;font-weight:600">Sign out</a></div>';
    document.body.appendChild(o);
  }

  function applyTheme(mode) {
    if (mode === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
    else document.documentElement.removeAttribute('data-theme');
    try { localStorage.setItem('ebcc_theme', mode); } catch (e) {}
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', mode === 'dark' ? '#14181e' : '#e8ebef');
    // The switch in the sidebar (index.html) shows the same state
    try { if (typeof window.ebccThemeSync === 'function') window.ebccThemeSync(); } catch (e) {}
    // The toggle also lives in two more places (avatar popup + Profile tab) — keep both true
    ['theme-toggle', 'profile-theme-toggle'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.checked = mode === 'dark';
    });
  }

  // ---------- Phone notifications ----------
  // Turned on per device, by the person holding it. The browser gives out an address for
  // this device, which /api/push keeps with the account; the service worker shows what
  // arrives. PUSH_KEY remembers on this device whose notifications it gets.
  var PUSH_KEY = 'ebcc_push_v1', PUSH_NO = 'ebcc_push_not_now';
  var PUSH_IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  var pushBusy = false;
  function pushMine() { try { return JSON.parse(localStorage.getItem(PUSH_KEY) || 'null') || {}; } catch (e) { return {}; } }
  // 'on' | 'off' | 'blocked' | 'install' (an iPhone, outside the Home Screen app) | 'none'
  function pushState() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      return PUSH_IOS && !(navigator.standalone || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)) ? 'install' : 'none';
    }
    if (Notification.permission === 'denied') return 'blocked';
    return Notification.permission === 'granted' && ME && pushMine().user === ME.userId ? 'on' : 'off';
  }
  function pushDevice() { return /iPhone/.test(navigator.userAgent) ? 'iPhone' : PUSH_IOS ? 'iPad' : /Android/.test(navigator.userAgent) ? 'Android' : 'Computer'; }
  function pushThis() { return /iPhone|iPad/.test(pushDevice()) ? 'this ' + pushDevice() : pushDevice() === 'Android' ? 'this phone' : 'this computer'; }
  function pushPost(body) { return apiFetch('/api/push', { method: 'POST', body: body }).then(function (r) { return r.json(); }).then(function (j) { if (!j || !j.ok) throw new Error((j && j.error) || 'The server did not answer.'); return j; }); }
  function pushReg() {
    return Promise.race([navigator.serviceWorker.ready, new Promise(function (_, no) { setTimeout(function () { no(new Error('The app is not finished installing. Close it, open it again, and try once more.')); }, 10000); })]);
  }
  // Gets this device's address and leaves it with the account.
  function pushConnect() {
    return Promise.all([pushReg(), apiFetch('/api/push').then(function (r) { if (!r.ok) throw new Error('The server did not answer.'); return r.json(); })]).then(function (a) {
      var pad = a[1].publicKey.replace(/-/g, '+').replace(/_/g, '/'), raw = atob(pad + '==='.slice((pad.length + 3) % 4)), key = new Uint8Array(raw.length);
      for (var i = 0; i < raw.length; i++) key[i] = raw.charCodeAt(i);
      var pm = a[0].pushManager;
      return pm.getSubscription().then(function (sub) {
        var same = sub && sub.options && sub.options.applicationServerKey && String(new Uint8Array(sub.options.applicationServerKey)) === String(key);
        if (sub && same) return sub;
        return (sub ? sub.unsubscribe() : Promise.resolve()).then(function () { return pm.subscribe({ userVisibleOnly: true, applicationServerKey: key }); });
      });
    }).then(function (sub) {
      return pushPost({ mode: 'on', sub: sub.toJSON(), device: pushDevice() }).then(function () { localStorage.setItem(PUSH_KEY, JSON.stringify({ user: ME.userId, at: Date.now() })); });
    });
  }
  function pushOn() {   // straight from a tap: the question has to be asked inside it
    return Promise.resolve(Notification.requestPermission()).then(function (p) {
      if (p !== 'granted') throw new Error(p === 'denied' ? 'Notifications are blocked for this app on ' + pushThis() + '.' : 'Notifications were not allowed.');
      return pushConnect();
    });
  }
  function pushOff() {
    localStorage.removeItem(PUSH_KEY);
    return pushReg().then(function (reg) { return reg.pushManager.getSubscription(); }).then(function (sub) {
      if (!sub) return;
      var endpoint = sub.endpoint;
      return sub.unsubscribe().then(function () { return pushPost({ mode: 'off', endpoint: endpoint }); });
    });
  }
  // Once a day: an address can change without a word, so it is handed in again. When
  // somebody else has signed in on this device, the last person's notifications stop here.
  function pushRefresh() {
    var mine = pushMine();
    if (!mine.user || !ME || !navigator.onLine) return;
    if (mine.user !== ME.userId) { pushOff().catch(function () {}); return; }
    if (pushState() === 'on' && !(Date.now() - mine.at < 24 * 3600 * 1000)) pushConnect().catch(function () {});
  }
  var PUSH_HOME = 'On an iPhone or iPad, notifications only work from the Home Screen. In Safari, tap Share, then Add to Home Screen. Open the app from its new icon and turn them on there.';
  // The card on the Profile page.
  function pushCard(say, bad) {
    var el = document.getElementById('profile-push'); if (!el) return;
    var s = pushState();
    var line = s === 'on' ? 'On for ' + pushThis() + '. You are notified when a scope item is assigned to you' + (ME && (ME.pm || []).length ? ', and when one is checked off on your jobs' : '') + '.'
      : s === 'blocked' ? 'Blocked on ' + pushThis() + '. Allow notifications for Field Assistant in its settings, then come back here.'
      : s === 'install' ? PUSH_HOME
      : s === 'none' ? 'This browser cannot show notifications, so you get an email instead.'
      : 'Off for ' + pushThis() + ', so you get an email instead. Turn them on for each phone or computer you use.';
    el.innerHTML = '<div style="font-weight:600;font-size:14px">Phone notifications</div><div style="font-size:13px;color:var(--gray);line-height:1.4;margin:3px 0">' + esc(line) + '</div>' +
      (s === 'on' || s === 'off' ? '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">' + (s === 'on'
        ? '<button type="button" class="btn" data-push="test">Send a test</button><button type="button" class="btn" data-push="off">Turn off</button>'
        : '<button type="button" class="btn btn-primary" data-push="on">Turn on</button>') + '</div>' : '') +
      '<div role="status" style="font-size:12.5px;font-weight:600;margin-top:6px;color:' + (bad ? 'var(--red)' : 'var(--gray)') + '">' + esc(say || '') + '</div>';
  }
  // The line on a job's Scope/Action Items, until it is on or waved off.
  function pushAsk(el, say) {
    if (!el) return;
    var s = pushState(), no = false;
    try { no = !!localStorage.getItem(PUSH_NO); } catch (e) {}
    if (!ME || no || (s !== 'off' && s !== 'install')) { el.innerHTML = ''; return; }
    el.innerHTML = '<div class="push-ask"><div>' + esc(say || (s === 'install' ? 'Get notified when a scope item is assigned to you. ' + PUSH_HOME : 'Get a notification on ' + pushThis() + ' when a scope item is assigned to you.')) + '</div><div style="display:flex;gap:8px">' +
      (s === 'off' ? '<button type="button" class="btn btn-primary aj-mini" data-push="on">Turn on</button>' : '') + '<button type="button" class="btn aj-mini" data-push="no">Not now</button></div></div>';
  }
  window.ebccPush = { ask: pushAsk };
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('[data-push]') : null;
    if (!b || pushBusy) return;
    var what = b.getAttribute('data-push'), ask = b.closest('#aj-push-ask');
    if (what === 'no') { try { localStorage.setItem(PUSH_NO, '1'); } catch (err) {} pushAsk(ask); return; }
    pushBusy = true; b.disabled = true;
    (what === 'on' ? pushOn().then(function () { return 'Notifications are on. Send a test to see one.'; })
      : what === 'off' ? pushOff().then(function () { return ''; })
      : pushPost({ mode: 'test' }).then(function (j) { if (!j.sent) throw new Error('The test could not be delivered. Turn notifications off and on again.'); return 'Test sent. It should show up in a few seconds.'; }))
      .then(function (say) { pushBusy = false; pushCard(say); pushAsk(ask); }, function (err) {
        pushBusy = false;
        var why = (err && err.message) || 'That did not work. Try again.';
        pushCard(why, true); pushAsk(ask, why);
      });
  });

  window.ebccSetTheme = applyTheme;   // the sidebar's dark mode switch calls this

  // The Profile tab (Settings > Profile) — same account info as the avatar popup,
  // as a full page that's reachable from the nav.
  function renderProfileTab(me) {
    var body = document.getElementById('profile-body');
    if (!body) return;
    var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    var initials = (me.name || me.email || '?').trim().slice(0, 1).toUpperCase();
    body.innerHTML =
      '<div style="display:flex;align-items:center;gap:14px;margin-bottom:14px">' +
        '<div style="width:52px;height:52px;border-radius:50%;background:#23272e;color:#fff;font-weight:700;font-size:22px;display:flex;align-items:center;justify-content:center;flex-shrink:0">' + esc(initials) + '</div>' +
        '<div style="min-width:0">' +
          '<div style="font-weight:650;font-size:16px">' + esc(me.name || me.email) + '</div>' +
          (me.title ? '<div style="font-size:13.5px;font-weight:600">' + esc(me.title) + '</div>' : '') +
          '<div style="font-size:13px;color:var(--gray)">' + esc(me.email) + '</div>' +
          '<div style="font-size:12px;color:var(--gray);margin-top:2px">Role: ' + esc(me.role === 'executive' ? 'Executive' : me.isAdmin ? 'Admin' : (me.role || 'user')) + '</div>' +
        '</div>' +
      '</div>' +
      '<div id="profile-sync-status" style="font-size:12px;color:#059669;margin-bottom:14px;padding:8px 10px;background:var(--soft,#f4f5f7);border-radius:8px">All changes saved</div>' +
      '<div id="profile-push" style="margin:0 0 14px;padding:10px;border:1px solid var(--border);border-radius:10px"></div>' +
      '<label style="display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:14px;font-weight:600;margin:0 0 16px;cursor:pointer;padding:10px;border:1px solid var(--border);border-radius:10px">Dark mode' +
        '<input type="checkbox" id="profile-theme-toggle"' + (isDark ? ' checked' : '') + ' style="width:20px;height:20px;accent-color:var(--orange,#d97706);cursor:pointer">' +
      '</label>' +
      '<a href="/.auth/logout?post_logout_redirect_uri=/login.html" style="display:block;text-align:center;background:var(--soft,#f3f4f6);color:var(--ink,#1f2937);text-decoration:none;padding:10px;border-radius:10px;font-size:14px;font-weight:600">Sign out</a>';
    pushCard();
    var tt = document.getElementById('profile-theme-toggle');
    if (tt) tt.addEventListener('change', function () { applyTheme(tt.checked ? 'dark' : 'light'); });
    // keep the popup's sync line and this one in step with the latest status
    var pop = document.getElementById('sync-status');
    var mine = document.getElementById('profile-sync-status');
    if (pop && mine) { mine.textContent = pop.textContent; mine.style.color = pop.style.color || '#059669'; }
  }

  function renderAccountMenu(me) {
    var el = document.getElementById('account-menu');
    if (!el) return;
    var initials = (me.name || me.email || '?').trim().slice(0, 1).toUpperCase();
    var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    el.innerHTML =
      '<button id="acct-btn" title="' + esc(me.email) + '" style="width:34px;height:34px;border-radius:50%;border:none;background:#23272e;color:#fff;font-weight:600;cursor:pointer;font-family:inherit">' + esc(initials) + '</button>' +
      '<div id="acct-pop" style="display:none;position:absolute;right:12px;margin-top:6px;background:var(--card,#fff);color:var(--ink,#1f2937);border:1px solid var(--border,#e5e7eb);border-radius:12px;box-shadow:0 8px 24px rgba(16,24,40,.16);padding:10px;min-width:200px;z-index:50">' +
        '<div style="font-weight:600;font-size:14px">' + esc(me.name || '') + '</div>' +
        '<div style="font-size:12px;color:var(--gray,#6b7280);margin-bottom:8px">' + esc(me.email) + (me.role === 'executive' ? ' · Executive' : me.isAdmin ? ' · Admin' : '') + '</div>' +
        '<div id="sync-status" style="font-size:11px;color:#059669;margin-bottom:8px">All changes saved</div>' +
        '<label style="display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:13px;font-weight:600;margin:0 0 10px;cursor:pointer">Dark mode' +
          '<input type="checkbox" id="theme-toggle"' + (isDark ? ' checked' : '') + ' style="width:18px;height:18px;accent-color:var(--orange,#2563eb);cursor:pointer">' +
        '</label>' +
        '<a href="/.auth/logout?post_logout_redirect_uri=/login.html" style="display:block;text-align:center;background:var(--soft,#f3f4f6);color:var(--ink,#1f2937);text-decoration:none;padding:8px;border-radius:8px;font-size:13px;font-weight:600">Sign out</a>' +
      '</div>';
    var btn = document.getElementById('acct-btn');
    var pop = document.getElementById('acct-pop');
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      pop.style.display = pop.style.display === 'none' ? 'block' : 'none';
    });
    pop.addEventListener('click', function (e) { e.stopPropagation(); });
    document.addEventListener('click', function () { if (pop) pop.style.display = 'none'; });
    var tt = document.getElementById('theme-toggle');
    if (tt) tt.addEventListener('change', function () { applyTheme(tt.checked ? 'dark' : 'light'); });
  }

  function setSyncStatus(text, color) {
    ['sync-status', 'profile-sync-status'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) { el.textContent = text; el.style.color = color || '#059669'; }
    });
  }

  // ---------- EWT drafts: two-way merge across devices ----------
  // Same rules as the server: merge by draft id, newest savedAt wins, a
  // tombstone (deleted anywhere) always beats a live copy.
  function mergeDrafts(a, b) {
    var byId = {}, order = [];
    function consider(d) {
      if (!d || !d.id) return;
      var cur = byId[d.id];
      if (!cur) { byId[d.id] = d; order.push(d.id); return; }
      if (d.tombstone && !cur.tombstone) { byId[d.id] = d; return; }
      if (cur.tombstone && !d.tombstone) return;
      if (String(d.savedAt || d.deletedAt || '') > String(cur.savedAt || cur.deletedAt || '')) byId[d.id] = d;
    }
    (Array.isArray(a) ? a : []).forEach(consider);
    (Array.isArray(b) ? b : []).forEach(consider);
    var out = order.map(function (id) { return byId[id]; });
    out.sort(function (x, y) { return String(x.savedAt || x.deletedAt || '').localeCompare(String(y.savedAt || y.deletedAt || '')); });
    return out;
  }
  function readDraftsLocal() {
    try { var v = JSON.parse(localStorage.getItem(DRAFTS_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
  }
  // Adopt a merged list locally (without re-triggering a push) and tell the
  // page so the Drafts list re-renders in place.
  function adoptDrafts(merged) {
    var before = localStorage.getItem(DRAFTS_KEY) || '[]';
    var after = JSON.stringify(merged);
    if (after === before) return false;
    // Use the ORIGINAL setItem so this write doesn't queue another push.
    origSetItem(DRAFTS_KEY, after);
    try { window.dispatchEvent(new CustomEvent('ebcc-drafts-updated')); } catch (e) {}
    return true;
  }
  var pullingDrafts = false;
  function pullDrafts() {
    if (!ME || pullingDrafts) return Promise.resolve();
    pullingDrafts = true;
    return apiFetch('/api/records').then(function (r) { return r.ok ? r.json() : null; }).then(function (res) {
      var server = res && res.records && res.records.ewt_drafts;
      var serverArr = server && Array.isArray(server.data) ? server.data : [];
      var local = readDraftsLocal();
      var merged = mergeDrafts(serverArr, local);
      adoptDrafts(merged);
      // If this device knew something the server didn't, push the merged view.
      if (JSON.stringify(merged) !== JSON.stringify(serverArr)) queuePush(DRAFTS_KEY);
    }).catch(function () {}).then(function () { pullingDrafts = false; });
  }
  window.addEventListener('ebcc-drafts-pull', function () { pullDrafts(); });

  // ---------- JHA merge/pull (same laptop-to-phone flow as drafts) ----------
  function mergeJha(a, b) {
    var byId = {}, order = [];
    function consider(j) {
      if (!j || !j.id) return;
      var cur = byId[j.id];
      if (!cur) { byId[j.id] = j; order.push(j.id); return; }
      if (String(j.updatedAt || '') > String(cur.updatedAt || '')) byId[j.id] = j;
    }
    (Array.isArray(a) ? a : []).forEach(consider);
    (Array.isArray(b) ? b : []).forEach(consider);
    var out = order.map(function (id) { return byId[id]; });
    out.sort(function (x, y) { return String(x.date || '').localeCompare(String(y.date || '')) || String(x.createdAt || '').localeCompare(String(y.createdAt || '')); });
    return out;
  }
  function readJhaLocal() {
    try { var v = JSON.parse(localStorage.getItem(JHA_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
  }
  function adoptJha(merged) {
    var before = localStorage.getItem(JHA_KEY) || '[]';
    var after = JSON.stringify(merged);
    if (after === before) return false;
    origSetItem(JHA_KEY, after);
    try { window.dispatchEvent(new CustomEvent('ebcc-jha-updated')); } catch (e) {}
    return true;
  }
  var pullingJha = false;
  function pullJha() {
    if (!ME || pullingJha) return Promise.resolve();
    pullingJha = true;
    return apiFetch('/api/records').then(function (r) { return r.ok ? r.json() : null; }).then(function (res) {
      var server = res && res.records && res.records.jha_records;
      var serverArr = server && Array.isArray(server.data) ? server.data : [];
      var merged = mergeJha(serverArr, readJhaLocal());
      adoptJha(merged);
      if (JSON.stringify(merged) !== JSON.stringify(serverArr)) queuePush(JHA_KEY);
    }).catch(function () {}).then(function () { pullingJha = false; });
  }
  window.addEventListener('ebcc-jha-pull', function () { pullJha(); });

  // ---------- Incident reports merge/pull (same shape as JHAs) ----------
  function readIrLocal() {
    try { var v = JSON.parse(localStorage.getItem(IR_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
  }
  function adoptIr(merged) {
    var before = localStorage.getItem(IR_KEY) || '[]';
    var after = JSON.stringify(merged);
    if (after === before) return false;
    origSetItem(IR_KEY, after);
    try { window.dispatchEvent(new CustomEvent('ebcc-ir-updated')); } catch (e) {}
    return true;
  }
  var pullingIr = false;
  function pullIr() {
    if (!ME || pullingIr) return Promise.resolve();
    pullingIr = true;
    return apiFetch('/api/records').then(function (r) { return r.ok ? r.json() : null; }).then(function (res) {
      var server = res && res.records && res.records.incident_reports;
      var serverArr = server && Array.isArray(server.data) ? server.data : [];
      var merged = mergeJha(serverArr, readIrLocal());
      adoptIr(merged);
      if (JSON.stringify(merged) !== JSON.stringify(serverArr)) queuePush(IR_KEY);
    }).catch(function () {}).then(function () { pullingIr = false; });
  }
  window.addEventListener('ebcc-ir-pull', function () { pullIr(); });

  // ---------- Tailgate talks merge/pull (same shape as JHAs) ----------
  function readTbLocal() {
    try { var v = JSON.parse(localStorage.getItem(TB_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
  }
  function adoptTb(merged) {
    var before = localStorage.getItem(TB_KEY) || '[]';
    var after = JSON.stringify(merged);
    if (after === before) return false;
    origSetItem(TB_KEY, after);
    try { window.dispatchEvent(new CustomEvent('ebcc-tb-updated')); } catch (e) {}
    return true;
  }
  var pullingTb = false;
  function pullTb() {
    if (!ME || pullingTb) return Promise.resolve();
    pullingTb = true;
    return apiFetch('/api/records').then(function (r) { return r.ok ? r.json() : null; }).then(function (res) {
      var server = res && res.records && res.records.toolbox_records;
      var serverArr = server && Array.isArray(server.data) ? server.data : [];
      var merged = mergeJha(serverArr, readTbLocal());
      adoptTb(merged);
      if (JSON.stringify(merged) !== JSON.stringify(serverArr)) queuePush(TB_KEY);
    }).catch(function () {}).then(function () { pullingTb = false; });
  }
  window.addEventListener('ebcc-tb-pull', function () { pullTb(); });

  // ---------- Saved contacts merge (the addresses the Send boxes offer again) ----------
  // [{ e: address, at: when saved or taken off, gone?: taken off }] — for each address the
  // newer entry wins, the same rule the server uses (api/shared/savedContacts.js). The
  // server answers every push with its merged list, so a push is also a pull; the first
  // one comes back with the addresses this person's past reports went to.
  function mergeContacts(a, b) {
    var by = {};
    (Array.isArray(a) ? a : []).concat(Array.isArray(b) ? b : []).forEach(function (c) {
      if (!c || !c.e) return;
      var cur = by[c.e];
      if (!cur || String(c.at || '') > String(cur.at || '')) by[c.e] = c;
    });
    return Object.keys(by).sort().map(function (e) { return by[e]; });
  }
  // The same list, whatever order it is in?
  function contactsSame(a, b) {
    var k = function (l) { return (Array.isArray(l) ? l : []).map(function (c) { return c.e + '|' + (c.at || '') + '|' + (c.gone ? 1 : 0); }).sort().join(','); };
    return k(a) === k(b);
  }
  var contactsEcho = 0;   // pushes made only because the answer and this device disagreed
  function readContactsLocal() {
    try { var v = JSON.parse(localStorage.getItem(CONTACTS_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
  }
  function adoptContacts(merged) {
    var before = localStorage.getItem(CONTACTS_KEY) || '[]';
    var after = JSON.stringify(merged);
    if (after === before) return false;
    origSetItem(CONTACTS_KEY, after);   // the original setItem: this write must not queue another push
    try { window.dispatchEvent(new CustomEvent('ebcc-contacts-updated')); } catch (e) {}
    return true;
  }

  // ---------- hydrate local from server (first device / cross-device) ----------
  function hydrateFromServer() {
    return apiFetch('/api/records').then(function (r) { return r.ok ? r.json() : null; }).then(function (res) {
      if (!res || !res.records) return;
      var changed = false;
      Object.keys(SYNC_MAP).forEach(function (lsKey) {
        var type = SYNC_MAP[lsKey];
        var server = res.records[type];
        if (!server || server.data == null) return;
        // Drafts always merge (both directions) — a foreman writes them on a
        // laptop and needs them on the phone even after the phone has its own.
        if (lsKey === DRAFTS_KEY) { adoptDrafts(mergeDrafts(server.data, readDraftsLocal())); return; }
        if (lsKey === JHA_KEY) { adoptJha(mergeJha(server.data, readJhaLocal())); return; }
        if (lsKey === IR_KEY) { adoptIr(mergeJha(server.data, readIrLocal())); return; }
        if (lsKey === TB_KEY) { adoptTb(mergeJha(server.data, readTbLocal())); return; }
        if (lsKey === CONTACTS_KEY) { adoptContacts(mergeContacts(server.data, readContactsLocal())); return; }
        var local = localStorage.getItem(lsKey);
        var localEmpty = !local || local === '[]' || local === '{}' || local === 'null';
        // Only hydrate when local is empty — never clobber unsynced local edits.
        if (localEmpty) {
          localStorage.setItem(lsKey, JSON.stringify(server.data));
          changed = true;
        }
      });
      if (changed && !sessionStorage.getItem(HYDRATED_FLAG)) {
        sessionStorage.setItem(HYDRATED_FLAG, '1');
        window.location.reload();
      }
    }).catch(function () {});
  }

  // ---------- push local -> server ----------
  var syncHooksInstalled = false;
  function installSyncHooks() {
    if (syncHooksInstalled) return;
    syncHooksInstalled = true;
    var origSet = origSetItem;
    localStorage.setItem = function (key, value) {
      origSet(key, value);
      if (SYNC_MAP[key]) queuePush(key);
    };
    installEwtCapture();
    installSimpleCalcPersistence();
    // Reconcile EVERY synced type at boot: anything written before this hook was
    // installed (fast user, slow network) has no pending flag and would otherwise
    // sit on the device forever. One small push per type guarantees consistency.
    // Saved contacts are pushed even when this device has none: the answer is the
    // account's list, filled the first time from this person's past reports.
    Object.keys(SYNC_MAP).forEach(function (k) {
      if (localStorage.getItem(k) || k === CONTACTS_KEY) queuePush(k);
    });
    offloadPendingEwtPdfs();
    window.addEventListener('online', flushPending);
    window.addEventListener('pagehide', flushNow);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') flushNow();
      // Coming BACK from the share sheet / mail app: retry anything the
      // phone killed while the app was backgrounded — including PDF offloads —
      // and pick up drafts written on another device in the meantime.
      if (document.visibilityState === 'visible') { flushPending(); offloadPendingEwtPdfs(); pullDrafts(); pullJha(); pullIr(); pullTb(); pushKey(CONTACTS_KEY); }
    });
  }

  // Lime & Flex Base inputs aren't persisted by the core app — save/restore them
  // here so they survive reloads and sync for admin review.
  function installSimpleCalcPersistence() {
    var CALCS = [
      { key: 'ebcc_lime_state_v1', ids: ['lime-rate', 'lime-area'] },
      { key: 'ebcc_flexbase_state_v1', ids: ['fb-area', 'fb-depth', 'fb-truck-tons'] }
    ];
    CALCS.forEach(function (cfg) {
      // Restore first (before attaching listeners), then let the app recalculate.
      var st = null;
      try { st = JSON.parse(localStorage.getItem(cfg.key) || 'null'); } catch (e) {}
      if (st) {
        cfg.ids.forEach(function (id) {
          var el = document.getElementById(id);
          // Saved values win over built-in defaults (e.g. fb-truck-tons defaults to 22).
          if (el && st[id] != null && st[id] !== '' && el.value !== st[id]) {
            el.value = st[id];
            el.dispatchEvent(new Event('input', { bubbles: true }));
          }
        });
      }
      cfg.ids.forEach(function (id) {
        var el = document.getElementById(id);
        if (el) el.addEventListener('input', function () {
          var out = {};
          cfg.ids.forEach(function (i2) {
            var e2 = document.getElementById(i2);
            out[i2] = e2 ? e2.value : '';
          });
          localStorage.setItem(cfg.key, JSON.stringify(out)); // synced via the hook above
        });
      });
    });
  }

  function queuePush(lsKey) {
    var p = getPending(); p[lsKey] = 1; setPending(p);
    setSyncStatus('Saving…', '#d97706');
    clearTimeout(pushTimers[lsKey]);
    pushTimers[lsKey] = setTimeout(function () { pushKey(lsKey); }, 1200);
  }

  function pushKey(lsKey) {
    if (!ME) return; // not signed in / offline
    var type = SYNC_MAP[lsKey];
    var raw = localStorage.getItem(lsKey);
    var data;
    try { data = raw ? JSON.parse(raw) : null; } catch (e) { return; }
    if (lsKey === CONTACTS_KEY && !Array.isArray(data)) data = [];
    // Enforce EWT retention caps at push time too — bundles saved under older,
    // looser caps can exceed the database's 2MB doc limit and fail every sync.
    if (lsKey === EWT_KEY && Array.isArray(data)) {
      data = trimEwtArray(data);
      var trimmed = JSON.stringify(data);
      if (trimmed !== raw) { try { localStorage.setItem(lsKey, trimmed); } catch (e) {} }
    }
    return apiFetch('/api/records', { method: 'POST', body: { type: type, data: data } })
      .then(function (r) {
        // Only a JSON answer from our own API counts as saved. A lapsed sign-in
        // answers with the sign-in PAGE (HTTP 200, HTML) after a redirect —
        // treating that as success would drop the "not yet synced" flag.
        var isJson = /json/i.test((r.headers && r.headers.get('content-type')) || '');
        if (r.ok && !isJson) {
          setSyncStatus('Not synced — sign in again', '#dc2626');
          return;
        }
        if (r.ok) {
          var p = getPending(); delete p[lsKey]; setPending(p);
          if (Object.keys(getPending()).length === 0) setSyncStatus('All changes saved', '#059669');
          // Drafts: the server replies with the merged list (ours + other
          // devices'); adopt it so a push doubles as a pull.
          if (lsKey === DRAFTS_KEY) {
            r.json().then(function (j) {
              if (j && Array.isArray(j.data)) adoptDrafts(mergeDrafts(j.data, readDraftsLocal()));
            }).catch(function () {});
          }
          // JHAs merge the same way — a push doubles as a pull.
          if (lsKey === JHA_KEY) {
            r.json().then(function (j) {
              if (j && Array.isArray(j.data)) adoptJha(mergeJha(j.data, readJhaLocal()));
            }).catch(function () {});
          }
          if (lsKey === IR_KEY) {
            r.json().then(function (j) {
              if (j && Array.isArray(j.data)) adoptIr(mergeJha(j.data, readIrLocal()));
            }).catch(function () {});
          }
          if (lsKey === TB_KEY) {
            r.json().then(function (j) {
              if (j && Array.isArray(j.data)) adoptTb(mergeJha(j.data, readTbLocal()));
            }).catch(function () {});
          }
          if (lsKey === CONTACTS_KEY) {
            r.json().then(function (j) {
              if (!j || !Array.isArray(j.data)) return;
              // Something saved on this device while the push was in the air is not in
              // the answer yet: keep it, and send it.
              var merged = mergeContacts(j.data, readContactsLocal());
              adoptContacts(merged);
              if (contactsSame(merged, j.data)) contactsEcho = 0;
              else if (++contactsEcho <= 3) queuePush(CONTACTS_KEY);   // never a loop, whatever the two sides hold
            }).catch(function () {});
          }
        } else {
          // Surface the server's actual complaint so failures are diagnosable.
          r.text().then(function (t) {
            var msg = 'Sync error ' + r.status + ' (' + type + ')';
            try { var j = JSON.parse(t); if (j && j.error) msg += ': ' + j.error; } catch (e2) {}
            try { console.warn('[sync] ' + msg, t.slice(0, 300)); } catch (e3) {}
            setSyncStatus(msg, '#dc2626');
          }).catch(function () { setSyncStatus('Sync error ' + r.status + ' (' + type + ')', '#dc2626'); });
        }
      })
      .catch(function () { setSyncStatus('Offline — saved locally', '#6b7280'); });
  }

  function flushPending() {
    var p = getPending();
    Object.keys(p).forEach(function (lsKey) { if (SYNC_MAP[lsKey]) pushKey(lsKey); });
  }
  function flushNow() {
    Object.keys(pushTimers).forEach(function (k) { clearTimeout(pushTimers[k]); });
    flushPending();
  }

  // ---------- EWT capture (store finalized Extra Work Tickets + their PDFs) ----------
  var EWT_PDF_KEEP = 10;  // newest N un-offloaded tickets keep their full PDF (stays under Cosmos' 2MB doc cap)
  var EWT_MAX = 100;
  var EWT_PDF_SINGLE_MAX = 600 * 1024;  // any single PDF bigger than this gets dropped (broken-era monsters)
  var EWT_PDF_BUDGET = 1500 * 1024;     // total PDF bytes kept across the whole bundle

  // Size-aware retention. A record whose PDF is parked in Blob Storage
  // (pdfBlob) never needs the inline copy; a record still WAITING for its
  // blob upload keeps the inline copy so a retry can still park it — only
  // blanked as a last resort when the bundle wouldn't fit the 2MB doc cap.
  // The server merges pushes by (ticketNo, date), so a trimmed push can no
  // longer destroy a PDF the server already has.
  function trimEwtArray(data) {
    if (!Array.isArray(data)) return data;
    if (data.length > EWT_MAX) data = data.slice(data.length - EWT_MAX);
    var budget = EWT_PDF_BUDGET, kept = 0;
    for (var i = data.length - 1; i >= 0; i--) {
      var rec = data[i];
      if (!rec || !rec.pdf) continue;
      if (rec.pdfBlob) { rec.pdf = ''; continue; }  // safely parked — inline copy redundant
      var len = rec.pdf.length;
      if (kept >= EWT_PDF_KEEP || len > EWT_PDF_SINGLE_MAX || len > budget) {
        rec.pdf = '';
      } else {
        budget -= len; kept++;
      }
    }
    return data;
  }

  function installEwtCapture() {
    installEwtAutoNumber();
  }

  // Posted Cost Per Yard spreads: the app dispatches 'ebcc-spread-posted' with a
  // computed snapshot (producers, dirt/rock yards, CPY, days). Stored + synced
  // immediately so the admin sees it the moment Post spread is pressed.
  var SPREADS_KEY = 'ebcc_cpy_posts_v1';
  var FLAT_POSTS_KEY = 'ebcc_flat_posts_v1';
  function storePost(key, snap) {
    var arr;
    try { arr = JSON.parse(localStorage.getItem(key) || '[]'); } catch (err) { arr = []; }
    arr.push(snap);
    if (arr.length > 20) arr = arr.slice(arr.length - 20);
    localStorage.setItem(key, JSON.stringify(arr));
    // Mark pending explicitly — the setItem hook may not be installed yet if the
    // user posted within seconds of opening the app. Pending survives restarts.
    try { var p = getPending(); p[key] = 1; setPending(p); } catch (err) {}
    try { flushNow(); } catch (err) {}
  }
  window.addEventListener('ebcc-spread-posted', function (e) {
    try { if (e.detail && e.detail.producers) storePost(SPREADS_KEY, e.detail); } catch (err) {}
  });
  window.addEventListener('ebcc-flat-posted', function (e) {
    try { if (e.detail && e.detail.items) storePost(FLAT_POSTS_KEY, e.detail); } catch (err) {}
  });
  // Posted Lime Trucks / Flex Base calcs (the 'Post calc' buttons)
  var LIME_POSTS_KEY = 'ebcc_lime_posts_v1';
  var FB_POSTS_KEY = 'ebcc_flexbase_posts_v1';
  window.addEventListener('ebcc-lime-posted', function (e) {
    try { if (e.detail && e.detail.rate) storePost(LIME_POSTS_KEY, e.detail); } catch (err) {}
  });
  window.addEventListener('ebcc-flexbase-posted', function (e) {
    try { if (e.detail && e.detail.depthIn) storePost(FB_POSTS_KEY, e.detail); } catch (err) {}
  });

  // The app dispatches 'ebcc-ewt-finalized' (with the collected ticket + PDF data URI)
  // whenever a ticket is previewed or emailed. Attached at load — never misses one.
  window.addEventListener('ebcc-ewt-finalized', function (e) {
    try {
      var d = e.detail || {};
      var t = d.ticket || {};
      var rec = {
        ts: new Date().toISOString(),
        ticketNo: t.ticketNo || '', date: t.date || '',
        customer: t.customer || '', jobAddress: t.jobAddress || '',
        city: t.city || '', state: t.state || '',
        po: t.po || '', jobNum: t.jobNum || '', phase: t.phase || '',
        description: t.description || '', printName: t.printName || '', title: t.title || '',
        labor: t.labor || [], equipment: t.equipment || [], materials: t.materials || [],
        attachments: (t.attachments || []).map(function (f) { return { project: f.project, folder: f.folder || '', name: f.name }; }),   // files in a job book
        signed: !!t.acceptedBy,   // the signature image itself is inside the PDF
        pdf: d.pdf || ''
      };
      if (!rec.ticketNo && !rec.customer && !rec.description) return; // empty form
      var arr;
      try { arr = JSON.parse(localStorage.getItem(EWT_KEY) || '[]'); } catch (err) { arr = []; }
      var idx = arr.findIndex(function (x) { return x.ticketNo === rec.ticketNo && x.date === rec.date; });
      if (idx >= 0) arr[idx] = rec; else arr.push(rec);
      arr = trimEwtArray(arr);
      localStorage.setItem(EWT_KEY, JSON.stringify(arr));
      // Mark pending explicitly (hook may not be installed yet), then push NOW —
      // the share sheet is about to background the app, and a debounced upload
      // would be killed by the phone. Boot + foreground flushes retry the rest.
      try { var pp = getPending(); pp[EWT_KEY] = 1; setPending(pp); } catch (err) {}
      try { flushNow(); } catch (err) {}
      // Park the PDF in Blob Storage; the record then carries a tiny reference
      // instead of the file, so PDFs are kept forever with no size budgets.
      // Sweep ALL waiting tickets, not just this one — earlier uploads the
      // phone killed get retried on the very next finalize.
      offloadPendingEwtPdfs();
    } catch (err) {}
  });

  function uploadEwtPdf(rec) {
    if (!rec || !rec.pdf || rec.pdfBlob) return;
    apiFetch('/api/ewt-pdf', { method: 'POST', body: { ticketNo: rec.ticketNo, date: rec.date, pdf: rec.pdf } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (res) {
        if (!res || !res.ok || !res.path) {
          try { console.warn('[sync] EWT PDF offload failed for ' + rec.ticketNo + (res && res.reason ? ' (' + res.reason + ')' : '')); } catch (e) {}
          return; // blob not configured / failed — inline copy stays for the next retry
        }
        var arr;
        try { arr = JSON.parse(localStorage.getItem(EWT_KEY) || '[]'); } catch (e) { arr = []; }
        var idx = arr.findIndex(function (x) { return x && x.ticketNo === rec.ticketNo && x.date === rec.date; });
        if (idx >= 0) {
          arr[idx].pdfBlob = res.path;
          arr[idx].pdf = '';
          localStorage.setItem(EWT_KEY, JSON.stringify(arr));
          try { flushNow(); } catch (e) {}
        }
      })
      .catch(function () {}); // offline — boot retry will pick it up
  }

  // Boot retry: any ticket still carrying an inline PDF gets offloaded to Blob.
  function offloadPendingEwtPdfs() {
    var arr;
    try { arr = JSON.parse(localStorage.getItem(EWT_KEY) || '[]'); } catch (e) { return; }
    if (!Array.isArray(arr)) return;
    arr.forEach(function (rec) { if (rec && rec.pdf && !rec.pdfBlob) uploadEwtPdf(rec); });
  }

  // Auto-generate the EWT ticket number (company-wide sequence from the server,
  // starting at 21100). Reserved the moment someone starts filling a new ticket,
  // so numbers are only consumed for real tickets. Field stays manually editable.
  function installEwtAutoNumber() {
    var tab = document.getElementById('tab-ewt');
    var field = document.getElementById('ewt-ticket-no');
    if (!tab || !field) return;
    if (!field.value.trim()) field.placeholder = 'auto';
    var fetching = false;
    tab.addEventListener('input', function (e) {
      if (fetching) return;
      if (e.target === field) return;      // typing a manual number — leave it alone
      if (field.value.trim()) return;      // this ticket is already numbered
      fetching = true;
      apiFetch('/api/ticket-number', { method: 'POST' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (res) {
          if (res && res.number && !field.value.trim()) {
            field.value = res.number;
          }
        })
        .catch(function () {}) // offline — leave blank for manual entry
        .then(function () { fetching = false; });
    });
  }
  // ---------- admin console ----------
  function enableAdmin() {
    window.EBCC_IS_ADMIN = true; // page features (e.g. Job Books delete) key off this
    document.querySelectorAll('.admin-only').forEach(function (el) { el.style.display = ''; });
    // The project list may have been drawn before we knew this was an admin: redraw it
    // so the admin-only Deleted projects bucket shows.
    try { if ((window.EBCC_PROJECTS || []).length && typeof window.jbRenderList === 'function') window.jbRenderList(); } catch (e) {}
    var tabBtn = document.querySelector('.tab[data-tab="admin"]');
    if (tabBtn) tabBtn.addEventListener('click', loadAdmin);
  }

  // Manage Users is a two-level view: a searchable / filterable user list, and
  // a full-page user detail (category tabs + record filter) that replaces the
  // list instead of stacking underneath it.
  var ADMIN_USERS = [];
  var ADM_LIST = { q: '', filter: 'all', sort: 'active', scrollY: 0 };
  var ADM_WIRED = false;
  var ADM_POST_KEYS = ['cpy_posts', 'flat_posts', 'lime_posts', 'flexbase_posts'];
  var ADM_RECORD_KEYS = ['trucking_tickets', 'trucking_sends', 'load_count_sends', 'ewt_records', 'jha_records', 'incident_reports', 'toolbox_records'].concat(ADM_POST_KEYS);
  function admTotal(u) {
    var c = u.counts || {};
    return ADM_RECORD_KEYS.reduce(function (n, k) { return n + (c[k] || 0); }, 0);
  }
  function admToday() { return new Date().toISOString().slice(0, 10); }
  function admActiveToday(u) { return (u.lastActiveAt || '').slice(0, 10) === admToday(); }
  function admLast(u) {
    return u.lastActiveAt
      ? new Date(u.lastActiveAt).toLocaleString([], { month: 'numeric', day: 'numeric', year: '2-digit', hour: 'numeric', minute: '2-digit' })
      : 'never';
  }
  function admInitials(u) {
    var parts = String(u.name || u.email || '?').replace(/@.*/, '').split(/[\s._,-]+/).filter(Boolean);
    // "Garry Pecoy III" is GP, not GI — generational suffixes aren't a last name
    while (parts.length > 2 && /^(jr|sr|ii|iii|iv|v)$/i.test(parts[parts.length - 1])) parts.pop();
    return ((parts[0] || '?').charAt(0) + (parts.length > 1 ? parts[parts.length - 1].charAt(0) : '')).toUpperCase();
  }
  // Which states' schedules the user may change — its own permission, not part of the role.
  var ADM_SCHED = [['', 'View only'], ['TX', 'Texas'], ['CA', 'California'], ['TX,CA', 'Texas + California']];
  function admSchedSelect(u) {
    var cur = (u.sched || []).slice().sort().reverse().join(',');   // 'TX,CA' | 'TX' | 'CA' | ''
    return '<select data-sched-for="' + esc(u.id) + '" aria-label="Schedule editing">' + ADM_SCHED.map(function (o) {
      return '<option value="' + o[0] + '"' + (cur === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
    }).join('') + '</select>';
  }
  // Which states this person is a project manager for.
  var ADM_PM = [['', 'No'], ['TX', 'Texas'], ['CA', 'California'], ['TX,CA', 'Texas + California']];
  function admStates(a) { return (a || []).slice().sort().reverse().join(','); }   // 'TX,CA' | 'TX' | 'CA' | ''
  function admPmSelect(u) {
    return '<select data-pm-for="' + esc(u.id) + '" aria-label="Project manager">' + ADM_PM.map(function (o) {
      return '<option value="' + o[0] + '"' + (admStates(u.pm) === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
    }).join('') + '</select>';
  }
  function admRoleSelect(u) {
    // Only an executive can make somebody an executive, or change an executive's role.
    var exec = !!(ME && ME.role === 'executive'), roles = exec ? ['executive', 'admin', 'user', 'disabled'] : u.role === 'executive' ? ['executive'] : ['admin', 'user', 'disabled'];
    return '<select data-role-for="' + esc(u.id) + '" aria-label="Role"' + (u.role === 'executive' && !exec ? ' disabled title="Only an executive can change this"' : '') + '>' + roles.map(function (r) {
      return '<option value="' + r + '"' + (u.role === r ? ' selected' : '') + '>' + r + '</option>';
    }).join('') + '</select>';
  }

  function admShowList() {
    var detail = document.getElementById('adm-user-detail');
    detail.style.display = 'none'; detail.innerHTML = '';
    document.getElementById('adm-list-view').style.display = '';
  }

  function wireAdminList() {
    if (ADM_WIRED) return;
    ADM_WIRED = true;
    var search = document.getElementById('adm-search');
    search.addEventListener('input', function () { ADM_LIST.q = search.value; renderUserList(); });
    document.getElementById('adm-sort').addEventListener('change', function (e) { ADM_LIST.sort = e.target.value; renderUserList(); });
    document.getElementById('adm-filters').addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-adm-filter]') : null;
      if (!b) return;
      ADM_LIST.filter = b.getAttribute('data-adm-filter');
      renderUserList();
    });
    var panel = document.getElementById('adm-panel');
    var open = function (card) {
      var u = ADMIN_USERS.filter(function (x) { return x.id === card.getAttribute('data-view-for'); })[0];
      if (u) viewUserRecords(u);
    };
    panel.addEventListener('click', function (e) {
      var card = e.target.closest ? e.target.closest('[data-view-for]') : null;
      if (card) open(card);
    });
    panel.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      var card = e.target.closest ? e.target.closest('[data-view-for]') : null;
      if (card) { e.preventDefault(); open(card); }
    });
  }

  function loadAdmin() {
    wireAdminList();
    admShowList();
    apiFetch('/api/users').then(function (r) { return r.ok ? r.json() : { users: [] }; }).then(function (res) {
      ADMIN_USERS = res.users || [];
      var totalRecords = 0, activeToday = 0;
      ADMIN_USERS.forEach(function (u) {
        totalRecords += admTotal(u);
        if (admActiveToday(u)) activeToday++;
      });
      document.getElementById('adm-user-count').textContent = ADMIN_USERS.length;
      document.getElementById('adm-record-count').textContent = totalRecords;
      document.getElementById('adm-active-count').textContent = activeToday;
      renderUserList();
    });
  }

  function renderUserList() {
    var panel = document.getElementById('adm-panel');
    var tests = {
      all: function () { return true; },
      today: admActiveToday,
      records: function (u) { return admTotal(u) > 0; },
      admin: function (u) { return u.role === 'admin' || u.role === 'executive'; },
      disabled: function (u) { return u.role === 'disabled'; }
    };
    // Filter pills carry live counts so it's clear what each one holds.
    document.querySelectorAll('#adm-filters [data-adm-filter]').forEach(function (b) {
      var k = b.getAttribute('data-adm-filter');
      b.classList.toggle('on', k === ADM_LIST.filter);
      var n = b.querySelector('b');
      if (n) n.textContent = ADMIN_USERS.filter(tests[k]).length;
    });
    var q = ADM_LIST.q.trim().toLowerCase();
    var list = ADMIN_USERS.filter(tests[ADM_LIST.filter] || tests.all).filter(function (u) {
      return !q || ((u.name || '') + ' ' + (u.email || '')).toLowerCase().indexOf(q) !== -1;
    });
    var byName = function (a, b) { return String(a.name || a.email || '').localeCompare(String(b.name || b.email || '')); };
    if (ADM_LIST.sort === 'name') list.sort(byName);
    else if (ADM_LIST.sort === 'records') list.sort(function (a, b) { return admTotal(b) - admTotal(a) || byName(a, b); });
    else list.sort(function (a, b) { return String(b.lastActiveAt || '').localeCompare(String(a.lastActiveAt || '')) || byName(a, b); });

    document.getElementById('adm-showing').textContent = list.length === ADMIN_USERS.length
      ? ADMIN_USERS.length + ' user' + (ADMIN_USERS.length === 1 ? '' : 's')
      : 'Showing ' + list.length + ' of ' + ADMIN_USERS.length;

    panel.innerHTML = list.map(function (u) {
      var c = u.counts || {};
      // Only chips with something in them — zeros are noise.
      var chip = function (label, v) { return v ? '<span class="adm-chip">' + label + ' <b>' + v + '</b></span>' : ''; };
      var chips = chip('Tickets', c.trucking_tickets) + chip('Ticket reports', c.trucking_sends) + chip('Load counts', c.load_count_sends) +
        chip('EWT', c.ewt_records) + chip('JHA', c.jha_records) + chip('Incidents', c.incident_reports) + chip('Tailgate talks', c.toolbox_records) +
        chip('Spreads', (c.cpy_posts || 0) + (c.flat_posts || 0)) +
        chip('Calcs', (c.lime_posts || 0) + (c.flexbase_posts || 0));
      var badge = u.role === 'executive' ? '<span class="adm-badge">Executive</span>' : u.role === 'admin' ? '<span class="adm-badge">Admin</span>' : (u.role === 'disabled' ? '<span class="adm-badge off">Disabled</span>' : '') +
        ((u.pm || []).length ? '<span class="adm-badge">PM ' + esc(admStates(u.pm).replace(',', ' + ')) + '</span>' : '');
      return '<div class="adm-user-card' + (u.role === 'disabled' ? ' is-off' : '') + '" role="button" tabindex="0" data-view-for="' + esc(u.id) + '">' +
        '<div class="adm-avatar' + (admActiveToday(u) ? ' live' : '') + '">' + esc(admInitials(u)) + '</div>' +
        '<div style="min-width:0">' +
          '<div class="adm-user-name">' + esc(u.name || u.email) + badge + '</div>' +
          '<div class="adm-user-email">' + esc(u.email) + '</div>' +
          (u.role === 'disabled' ? '' : '<div class="adm-user-email">' + (u.title ? esc(u.title) + ' · ' : '') + (u.phone ? esc(u.phone) : 'No cell number') + (u.push ? ' · Phone notifications on' : '') + '</div>') +
          (chips ? '<div class="adm-chips">' + chips + '</div>' : '') +
          '<div class="adm-last">' + (chips ? '' : 'No records yet · ') + (admActiveToday(u) ? 'Active today · ' : 'Last active ') + esc(admLast(u)) + '</div>' +
        '</div>' +
        '<svg class="adm-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>' +
      '</div>';
    }).join('') || '<p style="color:var(--gray);font-size:13px;padding:8px 0">' + (ADMIN_USERS.length ? 'No users match.' : 'No users yet.') + '</p>';
  }

  function viewUserRecords(u) {
    var userId = u.id, name = u.name || u.email;
    ADMIN_EWT_OWNER = userId;
    ADM_LIST.scrollY = window.scrollY || 0;
    var listView = document.getElementById('adm-list-view');
    var box = document.getElementById('adm-user-detail');
    listView.style.display = 'none';
    box.style.display = '';
    var back = function () {
      admShowList();
      renderUserList(); // role may have changed
      window.scrollTo(0, ADM_LIST.scrollY);
    };
    var head = '<button class="btn adm-back" id="admin-detail-close">&larr; All users</button>';
    box.innerHTML = head + '<p style="color:var(--gray);font-size:13px;padding:8px 0">Loading ' + esc(name) + '’s records…</p>';
    document.getElementById('admin-detail-close').addEventListener('click', back);
    window.scrollTo(0, 0);
    apiFetch('/api/records?userId=' + encodeURIComponent(userId) + '&archive=1').then(function (r) { return r.ok ? r.json() : null; }).then(function (res) {
      if (ADMIN_EWT_OWNER !== userId || box.style.display === 'none') return; // navigated away meanwhile
      if (!res) {
        box.innerHTML = head + '<p style="color:var(--red)">Could not load records.</p>';
        document.getElementById('admin-detail-close').addEventListener('click', back);
        return;
      }
      var rec = res.records || {};
      var arr = function (k) { return (rec[k] && rec[k].data) || []; };
      var tickets = arr('trucking_tickets'), trkSends = arr('trucking_sends'), sends = arr('load_count_sends'), ewt = arr('ewt_records');
      var loadCount = (rec.load_count && rec.load_count.data) || null;
      var jhas = arr('jha_records'), irs = arr('incident_reports'), tbs = arr('toolbox_records');
      // Safety PDFs in this person's archive with no record on the account, and the SSSPs they uploaded
      var arch = res.archive || {};
      var aJha = arch.jha || [], aTb = arch.talks || [], aIr = arch.incidents || [];
      var sssp = arr('sssp_uploads');
      ADMIN_ARCH_CACHE = [];
      var both = function (n, listHtml, extra) { return (n ? listHtml : '') + extra || none(); };
      var cpyP = arr('cpy_posts'), flatP = arr('flat_posts'), limeP = arr('lime_posts'), fbP = arr('flexbase_posts');
      // { title, html, empty, n } per section; n feeds the category tab counts
      var S = function (title, html, empty, n) { return { title: title, html: html, empty: empty, n: empty ? 0 : (n == null ? 1 : n) }; };
      var cats = [
        { id: 'comm', label: 'Project Comms', secs: [
          S('Truck Tickets (' + tickets.length + ')', ticketsHtml(tickets), !tickets.length, tickets.length),
          S('Truck Tickets — sent reports (' + trkSends.length + ')', truckingSendsHtml(trkSends), !trkSends.length, trkSends.length),
          S('Load Count — current day' + updatedTag(rec.load_count), loadCountHtml(loadCount), !loadCount),
          S('Load Count — sent days (' + sends.length + ')', loadCountSendsHtml(sends), !sends.length, sends.length),
          S('Extra Work Tickets (' + ewtLive(ewt).length + ')', ewtHtml(ewt), !ewt.length, ewtLive(ewt).length)
        ] },
        { id: 'safety', label: 'Safety', secs: [
          S('Tailgate Talks (' + (tbs.length + aTb.length) + ')' + updatedTag(rec.toolbox_records), both(tbs.length, tbAdminHtml(tbs), archiveHtml(aTb, 'talk')), !(tbs.length + aTb.length), tbs.length + aTb.length),
          S('JHA’s (' + (jhas.length + aJha.length) + ')' + updatedTag(rec.jha_records), both(jhas.length, jhaAdminHtml(jhas), archiveHtml(aJha, 'jha')), !(jhas.length + aJha.length), jhas.length + aJha.length),
          S('Incident Reports (' + (irs.length + aIr.length) + ')' + updatedTag(rec.incident_reports), both(irs.length, irAdminHtml(irs), archiveHtml(aIr, 'incident')), !(irs.length + aIr.length), irs.length + aIr.length),
          S('SSSP’s uploaded (' + sssp.length + ')', ssspAdminHtml(sssp), !sssp.length, sssp.length)
        ] },
        { id: 'posts', label: 'Spreads & Calcs', secs: [
          S('Cost Per Yard (' + cpyP.length + ')' + updatedTag(rec.cpy_posts), spreadsHtml(cpyP), !cpyP.length, cpyP.length),
          S('Flat Work (' + flatP.length + ')' + updatedTag(rec.flat_posts), flatPostsHtml(flatP), !flatP.length, flatP.length),
          S('Lime Trucks (' + limeP.length + ')' + updatedTag(rec.lime_posts), limePostsHtml(limeP), !limeP.length, limeP.length),
          S('Flex Base (' + fbP.length + ')' + updatedTag(rec.flexbase_posts), fbPostsHtml(fbP), !fbP.length, fbP.length)
        ] }
      ];
      cats.forEach(function (c) { c.n = c.secs.reduce(function (n, s) { return n + s.n; }, 0); });
      var firstCat = (cats.filter(function (c) { return c.n > 0; })[0] || cats[0]).id;

      var panes = cats.map(function (c) {
        var full = c.secs.filter(function (s) { return !s.empty; });
        var empty = c.secs.filter(function (s) { return s.empty; });
        return '<div class="adm-pane" data-adm-pane="' + c.id + '">' +
          // a lone section opens itself — no extra tap to reach the data
          full.map(function (s) { return section(s.title, s.html, false, full.length === 1); }).join('') +
          (full.length ? '' : '<p class="adm-none">Nothing here yet.</p>') +
          (empty.length ? '<div class="adm-empty-line">' + (full.length ? 'Nothing yet in: ' : 'Empty: ') +
            empty.map(function (s) { return esc(s.title.replace(/\s*\(0\)/, '').replace(/\s+·.*$/, '')); }).join(' · ') + '</div>' : '') +
          '<p class="adm-none adm-nomatch" style="display:none">No records match the filter.</p>' +
        '</div>';
      }).join('');

      box.innerHTML = head +
        '<div class="adm-detail-card">' +
          '<div class="adm-detail-head">' +
            '<div class="adm-avatar' + (admActiveToday(u) ? ' live' : '') + '">' + esc(admInitials(u)) + '</div>' +
            '<div style="min-width:0;flex:1">' +
              '<div class="adm-user-name" style="font-size:17px">' + esc(name) + '</div>' +
              '<div class="adm-user-email">' + esc(u.email || '') + '</div>' +
              '<div class="adm-last" style="margin-top:3px">Last active ' + esc(admLast(u)) + '</div>' +
            '</div>' +
            '<div class="adm-actions"><label class="adm-role-label">Role</label>' + admRoleSelect(u) +
              '<label class="adm-role-label" title="Whose job schedules this person can change: move dates, machines, people and materials">Edits schedules</label>' + admSchedSelect(u) +
              '<label class="adm-role-label" title="The state whose jobs this person is a project manager for">Project manager</label>' + admPmSelect(u) +
              '<label class="adm-role-label" for="adm-title">Job title</label><input type="text" id="adm-title" class="adm-cell" maxlength="60" autocomplete="off" placeholder="None" value="' + esc(u.title || '') + '">' +
              '<label class="adm-role-label" for="adm-cell">Cell</label><input type="tel" id="adm-cell" class="adm-cell" autocomplete="off" placeholder="None" value="' + esc(u.phone || '') + '">' + '</div>' +
          '</div>' +
          '<div class="adm-cats" role="tablist">' + cats.map(function (c) {
            return '<button type="button" role="tab" class="adm-cat' + (c.n ? '' : ' is-empty') + '" data-adm-cat="' + c.id + '">' + esc(c.label) + ' <b data-n="' + c.n + '">' + c.n + '</b></button>';
          }).join('') + '</div>' +
          '<input type="search" id="adm-detail-filter" class="adm-search" placeholder="Filter by project, date, ticket #, name…" autocomplete="off">' +
          panes +
        '</div>';

      document.getElementById('admin-detail-close').addEventListener('click', back);
      var sel = box.querySelector('select[data-role-for]');
      sel.addEventListener('change', function () {
        var prev = u.role;
        if (sel.value === 'executive' && !confirm('Make ' + name + ' an executive? Executives can do everything an admin can, and see the CEO Dashboard: the company\'s finances, job margins, cash and payroll totals.')) { sel.value = prev; return; }
        apiFetch('/api/users', { method: 'PATCH', body: { userId: userId, role: sel.value } })
          .then(function (r) { return r.json(); })
          .then(function (out) {
            if (out.error) { alert(out.error); sel.value = prev; } else { u.role = sel.value; }
          })
          .catch(function () { alert('Could not change the role — try again.'); sel.value = prev; });
      });

      var schedSel = box.querySelector('select[data-sched-for]');
      schedSel.addEventListener('change', function () {
        var prevSched = (u.sched || []).slice().sort().reverse().join(',');
        var next = schedSel.value ? schedSel.value.split(',') : [];
        apiFetch('/api/users', { method: 'PATCH', body: { userId: userId, sched: next } })
          .then(function (r) { return r.json(); })
          .then(function (out) {
            if (out.error) { alert(out.error); schedSel.value = prevSched; } else { u.sched = (out.user && out.user.sched) || next; }
          })
          .catch(function () { alert('Could not change schedule editing — try again.'); schedSel.value = prevSched; });
      });

      var pmSel = box.querySelector('select[data-pm-for]');
      pmSel.addEventListener('change', function () {
        var was = admStates(u.pm), next = pmSel.value ? pmSel.value.split(',') : [];
        apiFetch('/api/users', { method: 'PATCH', body: { userId: userId, pm: next } })
          .then(function (r) { return r.json(); })
          .then(function (out) {
            if (out.error) { alert(out.error); pmSel.value = was; } else { u.pm = (out.user && out.user.pm) || next; }
          })
          .catch(function () { alert('Could not change project manager — try again.'); pmSel.value = was; });
      });
      // the two boxes somebody types in: saved when they leave the box
      [['phone', 'adm-cell', 'cell number'], ['title', 'adm-title', 'job title']].forEach(function (f) {
        var key = f[0], el = document.getElementById(f[1]);
        el.addEventListener('change', function () {
          var body = { userId: userId }; body[key] = el.value;
          apiFetch('/api/users', { method: 'PATCH', body: body })
            .then(function (r) { return r.json(); })
            .then(function (out) {
              if (out.error) { alert(out.error); el.value = u[key] || ''; return; }
              u[key] = (out.user && out.user[key]) || ''; el.value = u[key];
            })
            .catch(function () { alert('Could not save the ' + f[2] + ' — try again.'); el.value = u[key] || ''; });
        });
      });

      var showCat = function (id) {
        box.querySelectorAll('[data-adm-cat]').forEach(function (b) {
          var on = b.getAttribute('data-adm-cat') === id;
          b.classList.toggle('on', on); b.setAttribute('aria-selected', on ? 'true' : 'false');
        });
        box.querySelectorAll('[data-adm-pane]').forEach(function (p) { p.style.display = p.getAttribute('data-adm-pane') === id ? '' : 'none'; });
      };
      box.querySelector('.adm-cats').addEventListener('click', function (e) {
        var b = e.target.closest ? e.target.closest('[data-adm-cat]') : null;
        if (b) showCat(b.getAttribute('data-adm-cat'));
      });
      showCat(firstCat);

      // Record filter: hides non-matching entries in every category and turns
      // the tab counts into match counts, so hits in other tabs are visible.
      var filter = document.getElementById('adm-detail-filter');
      filter.addEventListener('input', function () {
        var q = filter.value.trim().toLowerCase();
        box.querySelectorAll('[data-adm-pane]').forEach(function (pane) {
          var hits = 0;
          pane.querySelectorAll('.adm-sec').forEach(function (sec) {
            var items = sec.querySelectorAll('.adm-post, .adm-row'), secHits = 0;
            if (items.length) {
              items.forEach(function (it) {
                var g = it.closest('.adm-group');
                var text = (it.textContent + ' ' + (g ? g.getAttribute('data-filter') : '')).toLowerCase();
                var ok = !q || text.indexOf(q) !== -1;
                it.style.display = ok ? '' : 'none';
                if (ok) secHits++;
              });
              sec.querySelectorAll('.adm-group').forEach(function (g) {
                var any = Array.prototype.some.call(g.querySelectorAll('.adm-post, .adm-row'), function (it) { return it.style.display !== 'none'; });
                g.style.display = any ? '' : 'none';
              });
            } else {
              secHits = (!q || sec.textContent.toLowerCase().indexOf(q) !== -1) ? 1 : 0;
            }
            sec.style.display = secHits ? '' : 'none';
            if (q && secHits) sec.open = true; // surface the matches without another tap
            hits += secHits;
          });
          var b = box.querySelector('[data-adm-cat="' + pane.getAttribute('data-adm-pane') + '"] b');
          if (b) b.textContent = q ? hits : b.getAttribute('data-n');
          var nm = pane.querySelector('.adm-nomatch');
          if (nm) nm.style.display = (q && !hits && pane.querySelector('.adm-sec')) ? '' : 'none';
          var el = pane.querySelector('.adm-empty-line');
          if (el) el.style.display = q ? 'none' : '';
        });
      });
    });
  }

  // Drill-down level 1: collapsed by default — the admin opens only what
  // they need (user > category > section > date > spread).
  function section(title, inner, isEmpty, open) {
    return '<details class="adm-sec' + (isEmpty ? ' is-empty' : '') + '"' + (open ? ' open' : '') + '><summary>' + esc(title) + '</summary><div class="adm-sec-body">' + inner + '</div></details>';
  }
  function ticketsHtml(t) {
    if (!Array.isArray(t) || !t.length) return '<em style="color:var(--gray)">None</em>';
    return t.map(function (x) {
      return '<div class="adm-row" style="padding:6px 0;border-bottom:1px solid var(--light-gray)">#' + esc(x.pitTicketNo || x.truckNum || '—') +
        ' · ' + esc(x.commodity || x.commodityType || '') + ' · ' + esc(x.date || '') +
        ' · ' + esc(x.tons || '') + 't / ' + esc(x.yards || '') + 'cy · ' + esc(x.truckingCo || '') + '</div>';
    }).join('');
  }
  // ---- Load Count: the live day (synced state) and the archived, sent days ----
  function lcTypes() { try { return Array.isArray(TRUCK_COUNT_TYPES) ? TRUCK_COUNT_TYPES : []; } catch (e) { return []; } }
  function lcTypeOf(id) { var t = lcTypes().filter(function (x) { return x.id === id; })[0]; return t || { label: id || 'Truck', cy: 0 }; }
  function lcCountLine(n, l, c) { return n + ' truck' + (n === 1 ? '' : 's') + ' · ' + l + ' load' + (l === 1 ? '' : 's') + ' · ' + c + ' cy'; }
  function lcStatBlock(n, l, c) {
    return '<div class="summary" style="margin-bottom:8px">' + statCell('Trucks', n) + statCell('Loads', l) + statCell('Yards', c + ' cy', 'cost-per-yard') + '</div>';
  }
  function loadCountHtml(lc) {
    // The synced record is the app's live state: { meta:{...}, trucks:[...] }.
    if (!lc || !Array.isArray(lc.trucks) || !lc.trucks.length) return none();
    var m = lc.meta || lc;
    var loads = 0, cy = 0;
    var rows = lc.trucks.map(function (tr) {
      var done = (tr.loads || []).filter(function (L) { return L && L.in && L.out; }).length;
      var open = (tr.loads || []).filter(function (L) { return L && L.in && !L.out; }).length;
      var ti = lcTypeOf(tr.truckTypeId), tcy = done * (ti.cy || 0);
      loads += done; cy += tcy;
      return machineRow(esc(ti.label) + (tr.truckNo ? ' · #' + esc(tr.truckNo) : ''), esc(tr.name || '') + (open ? (tr.name ? ' · ' : '') + open + ' still on-site' : ''),
        done + ' load' + (done === 1 ? '' : 's'), tcy + ' cy');
    }).join('');
    var head = '<div style="font-size:10.5px;color:var(--gray);margin:0 0 6px">' + esc(m.date || 'no date') +
      ' · Source ' + esc(m.source || '—') + ' · Job ' + esc(m.jobNum || '—') + (m.deliveredTo ? ' · to ' + esc(m.deliveredTo) : '') + '</div>';
    return head + lcStatBlock(lc.trucks.length, loads, cy) + rows;
  }
  var ADMIN_LC_CACHE = [];
  function loadCountSendsHtml(arr) {
    ADMIN_LC_CACHE = Array.isArray(arr) ? arr : [];
    if (!ADMIN_LC_CACHE.length) return none();
    return ADMIN_LC_CACHE.map(function (x, i) { return { x: x, i: i }; }).reverse().map(function (it) {
      var x = it.x;
      var when = x.ts ? new Date(x.ts).toLocaleString([], { month: 'numeric', day: 'numeric', year: '2-digit', hour: 'numeric', minute: '2-digit' }) : '';
      var meta = '<div style="font-size:10.5px;color:var(--gray);margin:0 0 6px">' + esc(when) +
        (x.emailedTo && x.emailedTo.length ? (x.sent ? ' · emailed to ' : ' · email failed, shared from device · ') + esc(x.emailedTo.join(', ')) : ' · shared from device (no recipients checked)') +
        (x.source ? ' · Source ' + esc(x.source) : '') + (x.jobNum ? ' · Job ' + esc(x.jobNum) : '') + (x.deliveredTo ? ' · to ' + esc(x.deliveredTo) : '') + '</div>';
      var pdf = x.pdfBlob
        ? '<button type="button" data-lc-pdf="' + it.i + '" style="padding:4px 12px;border-radius:99px;border:none;background:var(--soft,#f4f5f7);color:var(--ink,#23272e);font-family:inherit;font-size:11px;font-weight:600;cursor:pointer;margin-bottom:8px">Open PDF</button>'
        : '<div style="font-size:11px;color:var(--gray);margin-bottom:8px">PDF not archived (storage was unavailable when this was sent)</div>';
      var types = (x.byType || []).map(function (b) { return machineRow(esc(b.label), b.trucks + ' truck' + (b.trucks === 1 ? '' : 's'), b.loads + ' load' + (b.loads === 1 ? '' : 's'), b.cy + ' cy'); }).join('');
      return postDetails((x.date || when) + ' · ' + lcCountLine(x.trucks || 0, x.loads || 0, x.cy || 0), meta + lcStatBlock(x.trucks || 0, x.loads || 0, x.cy || 0) + pdf + types);
    }).join('');
  }
  // Open an archived Load Count PDF (admin drill-down) — same private store as EWT PDFs
  document.addEventListener('click', function (ev) {
    var b = ev.target && ev.target.closest ? ev.target.closest('[data-lc-pdf]') : null;
    if (!b) return;
    var rec = ADMIN_LC_CACHE[+b.getAttribute('data-lc-pdf')];
    if (!rec || !rec.pdfBlob) return;
    var name = String(rec.pdfBlob).split('/').slice(1).join('/');
    apiFetch('/api/ewt-pdf?user=' + encodeURIComponent(ADMIN_EWT_OWNER) + '&name=' + encodeURIComponent(name))
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      .then(function (buf) { openPdfBytes(buf); })
      .catch(function () { alert('Could not load this PDF.'); });
  });
  // Truck Tickets — sent batches: the report PDF plus every original ticket
  // photo, both archived at send time. Buttons stream from the private store.
  var ADMIN_TRK_CACHE = [];
  var admBtn = 'padding:4px 12px;border-radius:99px;border:none;background:var(--soft,#f4f5f7);color:var(--ink,#23272e);font-family:inherit;font-size:11px;font-weight:600;cursor:pointer';
  function truckingSendsHtml(arr) {
    ADMIN_TRK_CACHE = Array.isArray(arr) ? arr : [];
    if (!ADMIN_TRK_CACHE.length) return none();
    return ADMIN_TRK_CACHE.map(function (x, i) { return { x: x, i: i }; }).reverse().map(function (it) {
      var x = it.x;
      var when = x.ts ? new Date(x.ts).toLocaleString([], { month: 'numeric', day: 'numeric', year: '2-digit', hour: 'numeric', minute: '2-digit' }) : '';
      var photos = Array.isArray(x.photoBlobs) ? x.photoBlobs : [];
      var meta = '<div style="font-size:10.5px;color:var(--gray);margin:0 0 6px">' + esc(when) +
        (x.emailedTo && x.emailedTo.length ? (x.sent ? ' · emailed to ' : ' · email failed, shared from device · ') + esc(x.emailedTo.join(', ')) : ' · shared from device (no recipients checked)') +
        (photos.length ? ' · ' + photos.length + ' photo' + (photos.length === 1 ? '' : 's') + ' archived' + (x.sent && x.photosAttached != null && x.photosAttached < photos.length ? ' (' + x.photosAttached + ' attached to the email)' : '') : '') + '</div>';
      var pdf = x.pdfBlob
        ? '<button type="button" data-trk-pdf="' + it.i + '" style="' + admBtn + ';margin-bottom:8px">Open report PDF</button>'
        : '<div style="font-size:11px;color:var(--gray);margin-bottom:8px">Report PDF not archived (storage was unavailable when this was sent)</div>';
      var thumbs = photos.length
        ? '<div style="display:flex;flex-wrap:wrap;gap:6px;margin:0 0 8px">' + photos.map(function (p, j) {
            return '<button type="button" data-trk-photo="' + it.i + ':' + j + '" style="' + admBtn + '">Photo · #' + esc(p.pitTicketNo || (j + 1)) + '</button>';
          }).join('') + '</div>'
        : '';
      var rows = (x.tickets || []).map(function (t) {
        return '<div style="padding:4px 0;border-top:1px solid var(--light-gray)">#' + esc(t.pitTicketNo || t.truckNum || '—') +
          ' · ' + esc(t.commodity || t.commodityType || '') + ' · ' + esc(t.tons || '') + 't / ' + esc(t.yards || '') + 'cy · ' + esc(t.truckingCo || '') +
          (t.hasPhoto ? '' : ' <span style="color:var(--gray)">(no photo)</span>') + '</div>';
      }).join('');
      var n = x.ticketCount || (x.tickets || []).length;
      var head = (x.date || when) + ' · ' + n + ' ticket' + (n === 1 ? '' : 's') + (x.tons ? ' · ' + x.tons + ' t' : '') + (photos.length ? ' · ' + photos.length + ' photo' + (photos.length === 1 ? '' : 's') : '');
      return postDetails(head, meta + pdf + thumbs + rows);
    }).join('');
  }
  document.addEventListener('click', function (ev) {
    var b = ev.target && ev.target.closest ? ev.target.closest('[data-trk-pdf],[data-trk-photo]') : null;
    if (!b) return;
    var rec, path, isImg = false;
    if (b.hasAttribute('data-trk-pdf')) {
      rec = ADMIN_TRK_CACHE[+b.getAttribute('data-trk-pdf')];
      path = rec && rec.pdfBlob;
    } else {
      var parts = b.getAttribute('data-trk-photo').split(':');
      rec = ADMIN_TRK_CACHE[+parts[0]];
      var ph = rec && Array.isArray(rec.photoBlobs) ? rec.photoBlobs[+parts[1]] : null;
      path = ph && ph.path;
      isImg = true;
    }
    if (!path) return;
    var name = String(path).split('/').slice(1).join('/');
    apiFetch('/api/ewt-pdf?user=' + encodeURIComponent(ADMIN_EWT_OWNER) + '&name=' + encodeURIComponent(name))
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      .then(function (buf) {
        var type = isImg ? (/\.png$/i.test(name) ? 'image/png' : 'image/jpeg') : 'application/pdf';
        window.open(URL.createObjectURL(new Blob([buf], { type: type })), '_blank');
      })
      .catch(function () { alert('Could not load this file.'); });
  });

  // Open an archived JHA PDF (admin drill-down) — same private store as EWT PDFs
  var ADMIN_JHA_CACHE = [];
  document.addEventListener('click', function (ev) {
    var b = ev.target && ev.target.closest ? ev.target.closest('[data-jha-pdf]') : null;
    if (!b) return;
    var rec = ADMIN_JHA_CACHE[+b.getAttribute('data-jha-pdf')];
    if (!rec || !rec.pdfBlob) return;
    var name = String(rec.pdfBlob).split('/').slice(1).join('/');
    apiFetch('/api/ewt-pdf?user=' + encodeURIComponent(ADMIN_EWT_OWNER) + '&name=' + encodeURIComponent(name))
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      .then(function (buf) { openPdfBytes(buf); })
      .catch(function () { alert('Could not load this PDF.'); });
  });
  var ADMIN_EWT_CACHE = [];
  var ADMIN_EWT_OWNER = '';
  // A ticket an admin has deleted is marked `removed` and kept (see /api/records). It is listed
  // apart, under "Deleted tickets", where it can still be opened and restored.
  function ewtLive(e) { return (Array.isArray(e) ? e : []).filter(function (x) { return x && !x.removed; }); }
  var EWT_BTN = 'margin-left:6px;padding:2px 10px;border-radius:99px;background:transparent;font-family:inherit;font-size:11px;font-weight:600;cursor:pointer;';
  function ewtHtml(e) {
    ADMIN_EWT_CACHE = Array.isArray(e) ? e : [];
    if (!ADMIN_EWT_CACHE.length) return '<em style="color:var(--gray)">None</em>';
    var live = [], gone = [];
    ADMIN_EWT_CACHE.forEach(function (x, i) { if (x) (x.removed ? gone : live).push(ewtRow(x, i)); });
    return (live.join('') || '<em style="color:var(--gray)">None</em>') +
      (gone.length ? '<details class="adm-post" style="margin-top:10px"><summary>Deleted tickets (' + gone.length + ')</summary><div style="margin-top:2px">' + gone.join('') + '</div></details>' : '');
  }
  function ewtRow(x, i) {
    var when = x.removed && x.removed.at ? new Date(x.removed.at).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) : '';
    return '<div class="adm-row" style="padding:6px 0;border-bottom:1px solid var(--light-gray)">Ticket ' + esc(x.ticketNo || '—') + ' · ' + esc(x.date || '') +
        ' · ' + esc(x.customer || '') + (x.signed ? ' · signed' + (x.printName ? ' (' + esc(x.printName) + ')' : '') : (x.printName ? ' · ' + esc(x.printName) : '')) +
        ((x.pdf || x.pdfBlob)
          ? ' <button type="button" data-ewt-pdf="' + i + '" style="margin-left:6px;padding:2px 10px;border-radius:99px;border:none;background:var(--soft,#f4f5f7);color:var(--ink,#23272e);font-family:inherit;font-size:11px;font-weight:600;cursor:pointer">Open PDF</button>'
          : ' <button type="button" data-ewt-rebuild="' + i + '" title="The original PDF was lost before it reached storage — rebuild it from the ticket data (signature not included)" style="margin-left:6px;padding:2px 10px;border-radius:99px;border:1px dashed var(--border,#e9ebee);background:transparent;color:var(--gray,#8b919b);font-family:inherit;font-size:11px;font-weight:600;cursor:pointer">Rebuild PDF</button>') +
        (x.removed
          ? ' <button type="button" data-ewt-restore="' + i + '" style="' + EWT_BTN + 'border:1px solid var(--border,#e9ebee);color:var(--ink,#23272e)">Restore</button>'
          : ' <button type="button" data-ewt-remove="' + i + '" title="Take this ticket off the list. It is kept under Deleted tickets and can be restored." style="' + EWT_BTN + 'border:1px solid var(--border,#e9ebee);color:var(--red,#dc2626)">Delete</button>') +
        (x.removed ? '<br><span style="color:var(--gray)">Deleted' + (when ? ' ' + esc(when) : '') + (x.removed.by ? ' by ' + esc(x.removed.by) : '') + '</span>' : '') +
        '<br><span style="color:var(--gray)">' + esc((x.description || '').slice(0, 140)) + '</span>' +
        ((x.attachments || []).length ? '<div class="aj-files">' + x.attachments.map(function (f, n) {
          return '<span class="aj-file"><button type="button" class="aj-file-open" data-ewt-file="' + i + ':' + n + '" title="Open"><span>' + esc(f.name) + '</span></button></span>';
        }).join('') + '</div>' : '') + '</div>';
  }
  // Delete or restore one sent ticket (admins, in Manage Users). The server marks it and
  // answers with the person's whole list, which is drawn again in place.
  document.addEventListener('click', function (ev) {
    var b = ev.target && ev.target.closest ? ev.target.closest('[data-ewt-remove],[data-ewt-restore]') : null;
    if (!b) return;
    var undo = b.hasAttribute('data-ewt-restore'), rec = ADMIN_EWT_CACHE[+b.getAttribute(undo ? 'data-ewt-restore' : 'data-ewt-remove')], owner = ADMIN_EWT_OWNER;
    if (!rec || !owner) return;
    var what = 'ticket ' + (rec.ticketNo || '(no number)') + (rec.date ? ' of ' + rec.date : '') + (rec.customer ? ' for ' + rec.customer : '');
    if (!undo && !confirm('Delete ' + what + '?\n\nIt comes off this person\u2019s list. The ticket and its PDF are kept under \u201cDeleted tickets\u201d at the bottom of the list, where an admin can restore it.\n\nThe email that was already sent is not pulled back.')) return;
    b.disabled = true;
    apiFetch('/api/records?userId=' + encodeURIComponent(owner), { method: 'POST', body: { action: undo ? 'ewt-restore' : 'ewt-remove', ticketNo: rec.ticketNo || '', date: rec.date || '' } })
      .then(function (r) {
        if (!/json/i.test((r.headers && r.headers.get('content-type')) || '')) throw r.ok ? 'Your sign-in has run out. Reload the app and sign in again.' : '';
        return r.json().then(function (j) { if (!r.ok || !j || !j.ok || !Array.isArray(j.data)) throw (j && j.error) || ''; return j.data; });
      })
      .then(function (list) {
        if (ADMIN_EWT_OWNER !== owner) return;   // another person was opened meanwhile
        var body = b.closest('.adm-sec-body'), sec = b.closest('.adm-sec'), pane = b.closest('[data-adm-pane]'), n = ewtLive(list).length;
        var was = ewtLive(ADMIN_EWT_CACHE).length, open = !!(body && body.querySelector('details.adm-post[open]'));
        if (body) { body.innerHTML = ewtHtml(list); var d = body.querySelector('details.adm-post'); if (d && open) d.open = true; }
        else ADMIN_EWT_CACHE = list;
        var sum = sec && sec.querySelector('summary'); if (sum) sum.textContent = 'Extra Work Tickets (' + n + ')';
        var tab = pane && document.querySelector('[data-adm-cat="' + pane.getAttribute('data-adm-pane') + '"] b');
        if (tab) { var t = Math.max(0, (+tab.getAttribute('data-n') || 0) + n - was); tab.setAttribute('data-n', t); tab.textContent = t; }
        var u = ADMIN_USERS.filter(function (x) { return x.id === owner; })[0]; if (u) { u.counts = u.counts || {}; u.counts.ewt_records = n; }
      })
      .catch(function (e) { b.disabled = false; alert(typeof e === 'string' && e ? e : 'Could not ' + (undo ? 'restore' : 'delete') + ' the ticket. Check your connection and try again.'); });
  });
  // A ticket's attachment, opened from its job book (admin drill-down)
  document.addEventListener('click', function (ev) {
    var b = ev.target && ev.target.closest ? ev.target.closest('[data-ewt-file]') : null;
    if (!b) return;
    var at = b.getAttribute('data-ewt-file').split(':'), rec = ADMIN_EWT_CACHE[+at[0]], f = rec && (rec.attachments || [])[+at[1]];
    if (f) window.ajFileOpen(f.project, f);
  });
  function openPdfBytes(bytes) {
    var blob = new Blob([bytes], { type: 'application/pdf' });
    window.open(URL.createObjectURL(blob), '_blank');
  }
  // Rebuild a lost PDF from the ticket's stored data (admin drill-down).
  // The paper-form renderer lives on the page (ewtBuildPDF); the signature
  // image only ever existed inside the original PDF, so rebuilds are unsigned
  // — every other field, table, and total comes back.
  document.addEventListener('click', function (ev) {
    var rb = ev.target && ev.target.closest ? ev.target.closest('[data-ewt-rebuild]') : null;
    if (!rb) return;
    var rec = ADMIN_EWT_CACHE[+rb.getAttribute('data-ewt-rebuild')];
    if (!rec) return;
    if (typeof window.ewtBuildPDF !== 'function' || typeof window.jspdf === 'undefined') {
      alert('PDF builder not loaded — reload the app and try again.');
      return;
    }
    try {
      var doc = window.ewtBuildPDF({
        ticketNo: rec.ticketNo || '', date: rec.date || '',
        customer: rec.customer || '', jobAddress: rec.jobAddress || '',
        city: rec.city || '', state: rec.state || '',
        po: rec.po || '', jobNum: rec.jobNum || '', phase: rec.phase || '',
        labor: rec.labor || [], equipment: rec.equipment || [], materials: rec.materials || [],
        description: rec.description || '',
        acceptedBy: '', printName: rec.printName || '', title: rec.title || '',
      });
      openPdfBytes(doc.output('arraybuffer'));
    } catch (e) {
      try { console.warn('rebuild pdf', e); } catch (e2) {}
      alert('Could not rebuild this PDF.');
    }
  });

  // Open a stored EWT PDF in a new tab (admin drill-down)
  document.addEventListener('click', function (ev) {
    var b = ev.target && ev.target.closest ? ev.target.closest('[data-ewt-pdf]') : null;
    if (!b) return;
    var rec = ADMIN_EWT_CACHE[+b.getAttribute('data-ewt-pdf')];
    if (!rec) return;
    if (rec.pdfBlob) {
      // Blob-backed: stream it through the authenticated API
      var name = String(rec.pdfBlob).split('/').slice(1).join('/');
      apiFetch('/api/ewt-pdf?user=' + encodeURIComponent(ADMIN_EWT_OWNER) + '&name=' + encodeURIComponent(name))
        .then(function (r) { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
        .then(function (buf) { openPdfBytes(buf); })
        .catch(function () { alert('Could not load this PDF.'); });
      return;
    }
    if (!rec.pdf) return;
    try {
      var base64 = rec.pdf.slice(rec.pdf.indexOf(',') + 1);
      var bin = atob(base64);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      openPdfBytes(bytes);
    } catch (e) { alert('Could not open this PDF.'); }
  });
  // ---- Number formatting for the admin drill-down ----
  function fmtNum(n) { var v = +n; return isFinite(v) ? v.toLocaleString() : '0'; }
  // ---- Posted spreads, rendered in the calculator tabs' own visual
  // language (.summary stats, .job-projection, .equipment-card rows) so
  // they read the same as the CPY tab and follow light/dark automatically.
  function postLabel(s) {
    var when = s.ts ? new Date(s.ts).toLocaleString([], { month: 'numeric', day: 'numeric', year: '2-digit', hour: 'numeric', minute: '2-digit' }) : '—';
    return when + ' · ' + (s.state || '—') + (s.projectCode ? ' · ' + s.projectCode + (s.projectName ? ' ' + s.projectName : '') : '');
  }
  function statCell(label, value, cls, sub) {
    return '<div class="stat' + (cls ? ' ' + cls : '') + '"><div class="label">' + label + '</div>' +
      '<div class="value" style="font-size:20px">' + value + '</div>' +
      (sub ? '<div class="label" style="margin-top:2px;text-transform:none;letter-spacing:0">' + sub + '</div>' : '') + '</div>';
  }
  function projCell(label, value, cls) {
    return '<div class="stat' + (cls ? ' ' + cls : '') + '"><div class="label">' + label + '</div><div class="value" style="font-size:19px">' + value + '</div></div>';
  }
  function jobTotal(s) {
    var days = parseFloat(s.daysToComplete);
    if (!isFinite(days) || !s.totalCost) return null;
    return '$' + fmtNum(Math.round(s.totalCost * days));
  }
  function machineRow(name, meta, right, rightSub) {
    return '<div class="equipment-card" style="grid-template-columns:1fr auto;margin-bottom:6px;padding:8px 12px">' +
      '<div style="min-width:0"><div class="name">' + name + '</div><div class="rate">' + meta + '</div></div>' +
      '<div style="text-align:right"><div class="cost">' + right + '</div>' + (rightSub ? '<div class="yards">' + rightSub + '</div>' : '') + '</div>' +
    '</div>';
  }
  // Drill-down level 2: one collapsed row per post, labelled by date.
  function postDetails(label, inner) {
    return '<details class="adm-post"><summary>' + esc(label) + '</summary><div style="margin-top:6px">' + inner + '</div></details>';
  }

  function spreadsHtml(arr) {
    if (!Array.isArray(arr) || !arr.length) return none();
    return arr.slice().reverse().map(function (s) {
      var meta = '<div style="font-size:10.5px;color:var(--gray);margin:0 0 6px">' +
        esc(s.hoursPerDay != null ? s.hoursPerDay : '—') + ' hrs/day · yd/load ' + esc(s.ydPerLoad != null ? s.ydPerLoad : '—') +
        ' · ' + esc(s.producerQty || 0) + ' producer' + (s.producerQty === 1 ? '' : 's') + '</div>';
      var stats = '<div class="summary" style="margin-bottom:8px">' +
        statCell('Total Daily Cost', '$' + fmtNum(s.totalCost)) +
        statCell('Total Yards', fmtNum(s.totalYards), '', 'dirt ' + fmtNum(s.dirtYards) + ' · rock ' + fmtNum(s.rockYards)) +
        statCell('Cost Per Yard', s.costPerYard != null ? '$' + esc(s.costPerYard) : '—', 'cost-per-yard') +
      '</div>';
      var total = jobTotal(s);
      var proj = s.yardsToMove ? '<div class="job-projection show" style="margin-bottom:8px">' +
        projCell('Yards to move', fmtNum(s.yardsToMove)) +
        projCell('Workdays', s.daysToComplete ? esc(s.daysToComplete) : '—') +
        projCell('Total job cost', total || '—', 'total-cost') +
      '</div>' : '';
      var machines = (s.producers || []).map(function (p) {
        return machineRow(esc(p.name),
          'Qty ' + esc(p.qty) + (p.roundTime ? ' · round ' + esc(p.roundTime) + ' min' : ''),
          fmtNum(p.yardsPerDay) + ' cy/day');
      }).join('');
      return postDetails(postLabel(s), meta + stats + proj + machines);
    }).join('');
  }

  function flatPostsHtml(arr) {
    if (!Array.isArray(arr) || !arr.length) return none();
    return arr.slice().reverse().map(function (s) {
      var meta = '<div style="font-size:10.5px;color:var(--gray);margin:0 0 6px">' +
        esc(s.hoursPerDay != null ? s.hoursPerDay : '—') + ' hrs/day · ' + esc(s.equipQty || 0) + ' piece' + (s.equipQty === 1 ? '' : 's') + ' of equipment</div>';
      var stats = '<div class="summary" style="margin-bottom:8px">' +
        statCell('Total Daily Cost', '$' + fmtNum(s.totalCost)) +
        statCell('Sq Ft Per Day', fmtNum(s.sqftPerDay)) +
        statCell('Cost Per Sq Ft', s.costPerSqFt ? '$' + esc(s.costPerSqFt) : '—', 'cost-per-yard') +
      '</div>';
      var total = jobTotal(s);
      var proj = s.jobSqft ? '<div class="job-projection show" style="margin-bottom:8px">' +
        projCell('Sq Ft to cover', fmtNum(s.jobSqft)) +
        projCell('Workdays', s.daysToComplete ? esc(s.daysToComplete) : '—') +
        projCell('Total job cost', total || '—', 'total-cost') +
      '</div>' : '';
      var items = (s.items || []).map(function (p) {
        return machineRow(esc(p.name), 'Qty ' + esc(p.qty), '$' + fmtNum(p.costPerDay) + '/day');
      }).join('');
      return postDetails(postLabel(s), meta + stats + proj + items);
    }).join('');
  }
  // JHAs — grouped by project, one collapsible per day. Signatures render as
  // small inline images; an injured "yes" is flagged in red.
  function jhaAdminHtml(arr) {
    ADMIN_JHA_CACHE = Array.isArray(arr) ? arr : [];
    if (!ADMIN_JHA_CACHE.length) return none();
    var byProj = {};
    ADMIN_JHA_CACHE.forEach(function (j, idx) {
      if (!j) return;
      j.__idx = idx; // index into ADMIN_JHA_CACHE for the PDF button
      var k = j.projectName || j.projectCode || 'Unknown project';
      (byProj[k] = byProj[k] || []).push(j);
    });
    return Object.keys(byProj).sort().map(function (proj) {
      var days = byProj[proj].slice().sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
      var inner = days.map(function (j) {
        var sos = j.signoffs || [];
        var signed = sos.filter(function (s) { return s && s.sig; }).length;
        var injured = sos.filter(function (s) { return s && s.injured === 'yes'; }).length;
        var head = esc(j.date || '—') + ' · ' + signed + ' of ' + sos.length + ' signed' + (injured ? ' · ⚠ ' + injured + ' injured' : '');
        var hz = Object.keys(j.hazards || {}).filter(function (h) { return j.hazards[h] === true; });
        var sentLine = j.sentTs
          ? '<div style="font-size:11px;color:var(--gray);margin-bottom:6px">' +
              (j.sent ? 'Emailed ' : 'Archived ') + esc(new Date(j.sentTs).toLocaleString([], { month: 'numeric', day: 'numeric', year: '2-digit', hour: 'numeric', minute: '2-digit' })) +
              (j.emailedTo && j.emailedTo.length ? ' to ' + esc(j.emailedTo.join(', ')) : '') + '</div>'
          : '';
        var pdfBtn = j.pdfBlob
          ? '<button type="button" data-jha-pdf="' + j.__idx + '" style="padding:4px 12px;border-radius:99px;border:none;background:var(--soft,#f4f5f7);color:var(--ink,#23272e);font-family:inherit;font-size:11px;font-weight:600;cursor:pointer;margin-bottom:8px">Open PDF</button>'
          : '';
        var body = sentLine + pdfBtn +
          '<div style="font-size:11px;color:var(--gray);margin-bottom:6px">Prepared by ' + esc(j.preparedBy || '—') + ' · Contractor ' + esc(j.contractor || '—') + '</div>' +
          (j.description ? '<div style="margin-bottom:6px;white-space:pre-wrap">' + esc(j.description) + '</div>' : '') +
          (hz.length ? '<div style="margin-bottom:6px"><strong>Hazards marked Yes:</strong> ' + hz.map(esc).join(', ') + '</div>' : '<div style="margin-bottom:6px;color:var(--gray)">No hazards marked Yes.</div>') +
          ((j.steps || []).filter(function (s) { return s && (s.step || s.hazard || s.control); }).map(function (s, i) {
            return '<div style="padding:5px 0;border-top:1px solid var(--light-gray)"><strong>Step ' + (i + 1) + ':</strong> ' + esc(s.step || '—') +
              '<br><span style="color:var(--gray)">Hazards:</span> ' + esc(s.hazard || '—') +
              '<br><span style="color:var(--gray)">Controls:</span> ' + esc(s.control || '—') + '</div>';
          }).join('')) +
          (sos.length ? sos.map(function (s) {
            return '<div style="display:flex;align-items:center;gap:8px;padding:4px 0;border-top:1px solid var(--light-gray)">' +
              '<span style="min-width:120px;font-weight:600">' + esc(s.name || '—') + '</span>' +
              (s.injured === 'yes' ? '<span style="color:var(--red);font-weight:700">INJURED</span>' : '<span style="color:var(--gray)">not injured</span>') +
              (s.sig ? '<img src="' + esc(s.sig) + '" alt="signature" style="height:28px;background:#fff;border:1px solid var(--border);border-radius:4px">' : '<em style="color:var(--gray)">unsigned</em>') +
            '</div>';
          }).join('') : '');
        return postDetails(head, body);
      }).join('');
      return '<div class="adm-group" data-filter="' + esc(proj) + '"><div style="margin:6px 0 2px;font-weight:700">' + esc(proj) + ' (' + days.length + ')</div>' + inner + '</div>';
    }).join('');
  }

  // Archived safety PDFs with no record on the account. Every JHA, tailgate
  // talk and incident report that is sent leaves a PDF in the person's archive;
  // the record normally sits beside it. When it does not — it aged off the
  // account, or the phone that filed it has not synced it yet — the PDF is
  // still listed here, so nothing that was filed is ever missing from this page.
  var ADMIN_ARCH_CACHE = [];
  document.addEventListener('click', function (ev) {
    var b = ev.target && ev.target.closest ? ev.target.closest('[data-arch-pdf]') : null;
    if (!b) return;
    var a = ADMIN_ARCH_CACHE[+b.getAttribute('data-arch-pdf')];
    if (!a) return;
    apiFetch('/api/ewt-pdf?user=' + encodeURIComponent(ADMIN_EWT_OWNER) + '&name=' + encodeURIComponent(a.name))
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      .then(function (buf) { openPdfBytes(buf); })
      .catch(function () { alert('Could not load this PDF.'); });
  });
  function archiveHtml(list, kind) {
    if (!Array.isArray(list) || !list.length) return '';
    var why = kind === 'incident'
      ? 'Filed and sent, but the report itself is not on this account yet — it is still on the phone that filed it. It lands here by itself the next time they open the app, and its follow-up log opens then. The PDF has the full report.'
      : 'Filed and sent, but the record is not on this account — it is older than the account keeps, or it has not synced from the phone that filed it. The PDF is the signed copy.';
    var rows = list.map(function (a) {
      var i = ADMIN_ARCH_CACHE.push(a) - 1;
      var proj = a.projectCode === 'OFFSITE' ? 'Off-site' : ((a.projectName ? a.projectName + ' ' : '') + '(' + (a.projectCode || '—') + ')');
      var saved = '';
      try { saved = a.savedAt ? new Date(a.savedAt).toLocaleString([], { month: 'numeric', day: 'numeric', year: '2-digit', hour: 'numeric', minute: '2-digit' }) : ''; } catch (e) {}
      return '<div class="adm-row" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:7px 0;border-top:1px solid var(--light-gray)">' +
        '<span style="font-weight:600">' + esc(a.date || '—') + '</span>' +
        '<span style="flex:1;min-width:140px">' + esc(proj) + '</span>' +
        (saved ? '<span style="font-size:11px;color:var(--gray)">sent ' + esc(saved) + '</span>' : '') +
        '<button type="button" data-arch-pdf="' + i + '" style="' + admBtn + '">Open PDF</button>' +
      '</div>';
    }).join('');
    return '<div class="adm-group" data-filter="archived pdf only">' +
      '<div style="margin:10px 0 2px;font-weight:700">PDF only — not on the account (' + list.length + ')</div>' +
      '<div style="font-size:11px;color:var(--gray);margin-bottom:4px">' + why + '</div>' + rows + '</div>';
  }
  // SSSPs this person uploaded (the file lives in the job's Safety folder).
  var ADMIN_SSSP_CACHE = [];
  document.addEventListener('click', function (ev) {
    var b = ev.target && ev.target.closest ? ev.target.closest('[data-sssp-open]') : null;
    if (!b) return;
    var x = ADMIN_SSSP_CACHE[+b.getAttribute('data-sssp-open')];
    if (!x) return;
    var tab = window.open('', '_blank');   // opened in the tap itself, so the browser allows it
    apiFetch('/api/project-files?project=' + encodeURIComponent(x.projectCode) + '&folder=Safety&name=' + encodeURIComponent(x.name) + '&sas=1')
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (!j || !j.url) throw new Error('no link');
        if (tab) tab.location = j.url; else window.location.href = j.url;
      })
      .catch(function () { if (tab) tab.close(); alert('Could not open this file — it may have been removed from the Job Book.'); });
  });
  function ssspAdminHtml(arr) {
    ADMIN_SSSP_CACHE = (Array.isArray(arr) ? arr : []).filter(Boolean).slice().sort(function (a, b) { return String(b.ts || '').localeCompare(String(a.ts || '')); });
    if (!ADMIN_SSSP_CACHE.length) return none();
    var projects = window.EBCC_PROJECTS || [];
    return '<div class="adm-group" data-filter="sssp">' + ADMIN_SSSP_CACHE.map(function (x, i) {
      var p = projects.filter(function (q) { return q && String(q.code) === String(x.projectCode); })[0];
      var when = '';
      try { when = x.ts ? new Date(x.ts).toLocaleDateString() : ''; } catch (e) {}
      return '<div class="adm-row" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:7px 0;border-top:1px solid var(--light-gray)">' +
        '<span style="font-weight:600">' + esc(when || '—') + '</span>' +
        '<span style="flex:1;min-width:160px">' + esc(((p && p.name) ? p.name + ' ' : '') + '(' + x.projectCode + ')') + '<br><span style="font-size:11px;color:var(--gray)">' + esc(x.name) + '</span></span>' +
        '<button type="button" data-sssp-open="' + i + '" style="' + admBtn + '">Open</button>' +
      '</div>';
    }).join('') + '</div>';
  }

  // Tailgate talks — grouped by project; topics covered, attendee signatures,
  // and the emailed attendance-record PDF.
  var ADMIN_TB_CACHE = [];
  document.addEventListener('click', function (ev) {
    var b = ev.target && ev.target.closest ? ev.target.closest('[data-tb-pdf]') : null;
    if (!b) return;
    var rec = ADMIN_TB_CACHE[+b.getAttribute('data-tb-pdf')];
    if (!rec || !rec.pdfBlob) return;
    var name = String(rec.pdfBlob).split('/').slice(1).join('/');
    apiFetch('/api/ewt-pdf?user=' + encodeURIComponent(ADMIN_EWT_OWNER) + '&name=' + encodeURIComponent(name))
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      .then(function (buf) { openPdfBytes(buf); })
      .catch(function () { alert('Could not load this PDF.'); });
  });
  function tbAdminHtml(arr) {
    ADMIN_TB_CACHE = Array.isArray(arr) ? arr : [];
    if (!ADMIN_TB_CACHE.length) return none();
    var byProj = {};
    ADMIN_TB_CACHE.forEach(function (r, idx) {
      if (!r) return;
      r.__idx = idx;
      var k = r.projectName || r.projectCode || 'Unknown project';
      (byProj[k] = byProj[k] || []).push(r);
    });
    return Object.keys(byProj).sort().map(function (proj) {
      var talks = byProj[proj].slice().sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
      var inner = talks.map(function (r) {
        var sos = r.signoffs || [];
        var topics = Object.keys(r.topics || {}).filter(function (k) { return r.topics[k]; });
        var head = esc(r.date || '—') + ' · ' + sos.length + ' attendee' + (sos.length === 1 ? '' : 's') + ' · ' + topics.length + ' topic' + (topics.length === 1 ? '' : 's') + (r.leader ? ' · ' + esc(r.leader) : '');
        var sentLine = r.sentTs
          ? '<div style="font-size:11px;color:var(--gray);margin-bottom:6px">' + (r.sent ? 'Emailed ' : 'Email failed ') +
              esc(new Date(r.sentTs).toLocaleString([], { month: 'numeric', day: 'numeric', year: '2-digit', hour: 'numeric', minute: '2-digit' })) +
              (r.emailedTo && r.emailedTo.length ? ' to ' + esc(r.emailedTo.join(', ')) : '') + '</div>'
          : '<div style="font-size:11px;color:var(--gray);margin-bottom:6px">Not emailed yet</div>';
        var pdfBtn = r.pdfBlob
          ? '<button type="button" data-tb-pdf="' + r.__idx + '" style="padding:4px 12px;border-radius:99px;border:none;background:var(--soft,#f4f5f7);color:var(--ink,#23272e);font-family:inherit;font-size:11px;font-weight:600;cursor:pointer;margin-bottom:8px">Open PDF</button>'
          : '';
        var body = sentLine + pdfBtn +
          (r.medical ? '<div style="font-size:11px;color:var(--gray);margin-bottom:6px">Nearest medical: ' + esc(r.medical) + '</div>' : '') +
          (topics.length ? '<div style="margin-bottom:6px"><strong>Topics:</strong> ' + topics.map(esc).join(' · ') + (r.other ? ' · ' + esc(r.other) : '') + '</div>' : (r.other ? '<div style="margin-bottom:6px"><strong>Topics:</strong> ' + esc(r.other) + '</div>' : '')) +
          (r.comments ? '<div style="margin-bottom:6px;white-space:pre-wrap"><strong>Comments:</strong> ' + esc(r.comments) + '</div>' : '') +
          (sos.length ? sos.map(function (s) {
            return '<div style="display:flex;align-items:center;gap:8px;padding:4px 0;border-top:1px solid var(--light-gray)">' +
              '<span style="min-width:140px;font-weight:600">' + esc(s.name || '—') + '</span>' +
              (s.sig ? '<img src="' + esc(s.sig) + '" alt="signature" style="height:28px;background:#fff;border:1px solid var(--border);border-radius:4px">' : '<em style="color:var(--gray)">' + (s.sigTrimmed ? 'signature archived in PDF' : 'unsigned') + '</em>') +
            '</div>';
          }).join('') : '');
        return postDetails(head, body);
      }).join('');
      return '<div class="adm-group" data-filter="' + esc(proj) + '"><div style="margin:6px 0 2px;font-weight:700">' + esc(proj) + ' (' + talks.length + ')</div>' + inner + '</div>';
    }).join('');
  }

  // Incident reports — grouped by project, one collapsible per report, with
  // the emailed PDF openable from the private store.
  var ADMIN_IR_CACHE = [];
  document.addEventListener('click', function (ev) {
    var b = ev.target && ev.target.closest ? ev.target.closest('[data-ir-pdf],[data-ir-photo]') : null;
    if (!b) return;
    var rec, path, isImg = false;
    if (b.hasAttribute('data-ir-pdf')) {
      rec = ADMIN_IR_CACHE[+b.getAttribute('data-ir-pdf')];
      path = rec && rec.pdfBlob;
    } else {
      var parts = b.getAttribute('data-ir-photo').split(':');
      rec = ADMIN_IR_CACHE[+parts[0]];
      var pb = rec && Array.isArray(rec.photoBlobs) ? rec.photoBlobs[+parts[1]] : null;
      path = pb && pb.path;
      isImg = true;
      if (!path) { // not archived (send never reached the store) — show the thumbnail
        var th = rec && rec.photos && rec.photos[+parts[1]];
        if (th && (th.thumb || th.data)) window.open(th.thumb || th.data, '_blank');
        return;
      }
    }
    if (!path) return;
    var name = String(path).split('/').slice(1).join('/');
    apiFetch('/api/ewt-pdf?user=' + encodeURIComponent(ADMIN_EWT_OWNER) + '&name=' + encodeURIComponent(name))
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      .then(function (buf) {
        if (!isImg) return openPdfBytes(buf);
        window.open(URL.createObjectURL(new Blob([buf], { type: /\.png$/i.test(name) ? 'image/png' : 'image/jpeg' })), '_blank');
      })
      .catch(function () { alert('Could not load this file.'); });
  });
  function irs1(r) {
    var n = Array.isArray(r.updates) ? r.updates.filter(function (u) { return u && u.text; }).length : 0;
    return n ? n + ' update' + (n === 1 ? '' : 's') : '';
  }
  // Add to another user's (or your own) follow-up log from Manage Users. The
  // entry is saved first; then the PDF is rebuilt with the log and re-issued.
  document.addEventListener('click', function (ev) {
    var b = ev.target && ev.target.closest ? ev.target.closest('[data-ir-log-add]') : null;
    if (!b) return;
    var idx = b.getAttribute('data-ir-log-add');
    var rec = ADMIN_IR_CACHE[+idx];
    var box = document.querySelector('[data-ir-log-text="' + idx + '"]');
    var st = document.querySelector('[data-ir-log-status="' + idx + '"]');
    var list = document.querySelector('[data-ir-log="' + idx + '"]');
    var say = function (msg, color) { if (st) { st.textContent = msg; st.style.color = color || 'var(--gray)'; } };
    var text = box ? box.value.trim() : '';
    if (!rec || !box) return;
    if (!text) { say('Write what has changed first.', 'var(--red)'); box.focus(); return; }
    if (!confirm('Add this entry to the incident log?\n\nIt is stamped with your name and the time, and it cannot be edited or removed afterwards.')) return;
    var owner = ADMIN_EWT_OWNER, saved = false;
    b.disabled = true;
    say('Saving…');
    apiFetch('/api/incident-update', { method: 'POST', body: { reportId: rec.id, ownerId: owner, text: text } })
      .then(function (r) { return r.json().catch(function () { return null; }).then(function (j) { return { j: j, status: r.status }; }); })
      .then(function (o) {
        if (!o.j || !o.j.ok) { say('Not added — ' + ((o.j && o.j.error) || ('server error ' + o.status)), 'var(--red)'); return; }
        saved = true;
        rec.updates = o.j.updates;
        box.value = '';
        if (list && window.irLogHtml) list.innerHTML = window.irLogHtml(rec);
        if (typeof window.irPostPdf !== 'function') { say('Added to the log ✓', 'var(--green)'); return; }
        say('Added ✓ — sending the updated PDF to the office…');
        return window.irPostPdf(rec, [], { update: o.j.update, ownerId: owner }).then(function (p) {
          var res = p && p.res;
          if (res && res.ok) {
            if (res.pdfBlob) rec.pdfBlob = res.pdfBlob;
            if (res.sent) say('Added ✓ — updated PDF emailed to ' + (res.recipients || []).join(', '), 'var(--green)');
            else say('Added ✓ — the updated PDF was saved, but the email did not go through (' + (res.reason || 'unknown') + ').', '#d97706');
          } else {
            say('Added ✓ — but the updated PDF could not be sent (' + ((res && res.error) || ('server error ' + (p && p.status))) + ').', '#d97706');
          }
        });
      })
      .catch(function () {
        say(saved ? 'Added ✓ — but the updated PDF could not be sent.' : 'Could not reach the server — the entry was NOT added.', saved ? '#d97706' : 'var(--red)');
      })
      .then(function () { b.disabled = false; });
  });
  function irAdminHtml(arr) {
    ADMIN_IR_CACHE = Array.isArray(arr) ? arr : [];
    if (!ADMIN_IR_CACHE.length) return none();
    var byProj = {};
    ADMIN_IR_CACHE.forEach(function (r, idx) {
      if (!r) return;
      r.__idx = idx;
      var k = r.projectName || r.projectCode || 'Unknown project';
      (byProj[k] = byProj[k] || []).push(r);
    });
    return Object.keys(byProj).sort().map(function (proj) {
      var reps = byProj[proj].slice().sort(function (a, b) {
        return String((b.date || '') + (b.time || '')).localeCompare(String((a.date || '') + (a.time || '')));
      });
      var inner = reps.map(function (r) {
        var head = (r.number ? esc(r.number) + ' · ' : '') + esc(r.date || '—') + (r.time ? ' ' + esc(r.time) : '') + ' · ' + esc(r.type || 'untyped') + (r.involved ? ' · ' + esc(r.involved) : '');
        var line = function (label, v) { return v ? '<div style="padding:2px 0"><span style="color:var(--gray)">' + label + ':</span> ' + esc(v) + '</div>' : ''; };
        var sentLine = r.sentTs
          ? '<div style="font-size:11px;color:var(--gray);margin-bottom:6px">' + (r.sent ? 'Emailed ' : 'Email failed ') +
              esc(new Date(r.sentTs).toLocaleString([], { month: 'numeric', day: 'numeric', year: '2-digit', hour: 'numeric', minute: '2-digit' })) +
              (r.emailedTo && r.emailedTo.length ? ' to ' + esc(r.emailedTo.join(', ')) : '') + '</div>'
          : '<div style="font-size:11px;color:var(--gray);margin-bottom:6px">Not emailed yet</div>';
        var pdfBtn = r.pdfBlob
          ? '<button type="button" data-ir-pdf="' + r.__idx + '" style="padding:4px 12px;border-radius:99px;border:none;background:var(--soft,#f4f5f7);color:var(--ink,#23272e);font-family:inherit;font-size:11px;font-weight:600;cursor:pointer;margin-bottom:8px">Open PDF</button>'
          : '';
        var thumbs = (Array.isArray(r.photos) && r.photos.length)
          ? '<div style="display:flex;flex-wrap:wrap;gap:6px;margin:0 0 8px">' + r.photos.map(function (p, j) {
              var src = p && (p.thumb || p.data);
              return src ? '<img src="' + esc(src) + '" alt="photo" data-ir-photo="' + r.__idx + ':' + j + '" title="Open original" style="width:64px;height:64px;object-fit:cover;border-radius:8px;border:1px solid var(--border);cursor:pointer">' : '';
            }).join('') + '</div>'
          : '';
        var body = sentLine + pdfBtn + thumbs +
          '<div style="font-size:11px;color:var(--gray);margin-bottom:6px">Reported by ' + esc(r.reporter || '—') + (r.location ? ' · ' + esc(r.location) : '') + '</div>' +
          (r.desc ? '<div style="margin-bottom:6px;white-space:pre-wrap">' + esc(r.desc) + '</div>' : '') +
          line('Injuries / treatment', r.injury) +
          line('Immediate action', r.action) +
          line('Witnesses', r.witnesses) +
          // Follow-up log: the write-up above is locked; an admin can add a stamped entry here.
          '<div style="margin-top:10px;padding-top:8px;border-top:1px solid var(--border)">' +
            '<div style="font-weight:700">Follow-up log</div>' +
            '<div data-ir-log="' + r.__idx + '">' + (window.irLogHtml ? window.irLogHtml(r) : '') + '</div>' +
            '<textarea data-ir-log-text="' + r.__idx + '" rows="2" maxlength="2000" placeholder="Add to the log — what has changed since the report was filed…" style="width:100%;box-sizing:border-box;margin-top:6px;padding:8px 10px;border:1px solid var(--border);border-radius:10px;font:inherit;font-size:13px;background:var(--card);color:inherit"></textarea>' +
            '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:6px">' +
              '<button type="button" data-ir-log-add="' + r.__idx + '" style="' + admBtn + '">Add to log</button>' +
              '<span data-ir-log-status="' + r.__idx + '" style="font-size:11px;color:var(--gray)">Stamped with your name and the time. Entries can’t be edited or removed.</span>' +
            '</div>' +
          '</div>';
        if (irs1(r)) head += ' · ' + irs1(r);
        return postDetails(head, body);
      }).join('');
      return '<div class="adm-group" data-filter="' + esc(proj) + '"><div style="margin:6px 0 2px;font-weight:700">' + esc(proj) + ' (' + reps.length + ')</div>' + inner + '</div>';
    }).join('');
  }

  // Posted Lime Trucks calcs — headline is the order (trucks), with the spec math beneath
  function limePostsHtml(arr) {
    if (!Array.isArray(arr) || !arr.length) return none();
    return arr.slice().reverse().map(function (s) {
      var meta = '<div style="font-size:10.5px;color:var(--gray);margin:0 0 6px">Spec ' + esc(s.rate) + ' lb/sy · ' + fmtNum(s.areaSqft) + ' sq ft (' + fmtNum(s.sqyd) + ' sy)</div>';
      var stats = '<div class="summary" style="margin-bottom:8px">' +
        statCell('Trucks to order', fmtNum(s.trucksToOrder), 'cost-per-yard', '10-ton · ' + esc(s.exactTrucks) + ' exact') +
        statCell('Total lime', fmtNum(s.totalTons) + ' tons', '', fmtNum(s.totalLbs) + ' lb') +
        statCell('Spec coverage', esc(s.pctOfSpec) + '%', '', esc(s.effectiveRate) + ' lb/sy delivered') +
      '</div>';
      return postDetails(postLabel(s) + ' · ' + fmtNum(s.trucksToOrder) + ' truck' + (s.trucksToOrder === 1 ? '' : 's'), meta + stats);
    }).join('');
  }
  // Posted Flex Base calcs — headline is the truck loads to order
  function fbPostsHtml(arr) {
    if (!Array.isArray(arr) || !arr.length) return none();
    return arr.slice().reverse().map(function (s) {
      var meta = '<div style="font-size:10.5px;color:var(--gray);margin:0 0 6px">' + fmtNum(s.areaSqft) + ' sq ft × ' + esc(s.depthIn) + '" section · ' + esc(s.truckTons) + '-ton trucks · 1.8 t/cy</div>';
      var stats = '<div class="summary" style="margin-bottom:8px">' +
        statCell('Truck loads', fmtNum(s.trucksNeeded), 'cost-per-yard', esc(s.exactTrucks) + ' exact · last ' + esc(s.lastTruckTons) + ' t') +
        statCell('Total tonnage', fmtNum(s.totalTons) + ' tons') +
        statCell('Compacted volume', fmtNum(s.cubicYards) + ' cy') +
      '</div>';
      return postDetails(postLabel(s) + ' · ' + fmtNum(s.trucksNeeded) + ' load' + (s.trucksNeeded === 1 ? '' : 's'), meta + stats);
    }).join('');
  }
  function updatedTag(entry) {
    if (!entry || !entry.updatedAt) return '';
    try { return ' — as of ' + new Date(entry.updatedAt).toLocaleDateString(); } catch (e) { return ''; }
  }
  function none() { return '<em style="color:var(--gray)">None</em>'; }
  // ---------- go ----------
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
