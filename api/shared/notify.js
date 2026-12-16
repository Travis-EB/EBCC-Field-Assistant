// ============================================================================
// TELLING PEOPLE ABOUT SCOPE ITEMS
// ============================================================================
// Travis, 2026-12-16: the person a scope item is assigned to is told when it is added
// (or when they are put on it later), and the project managers for the job's state are
// told when one is checked off. These are to be texts, through Azure, once there is a
// number approved for it; until then they go out as email. Everything that sends is in
// deliver() below, so that is the only place to change. A person's cell is on their
// account (user.phone), and which states they are a project manager for (user.pm).
//
//   * Only people with an account here are told, never an address sent by the browser.
//   * Nobody is told about something they did themselves.
//   * A message that does not go out never undoes or fails the change it is about.
const mail = require('./mail');
const { jobState } = require('./schedule');

const APP_URL = process.env.APP_URL || 'https://black-sky-02b506c1e.7.azurestaticapps.net';
const WAIT_MS = 12000;
const AGAIN_MS = 10 * 60 * 1000;   // unchecked and checked again within this: not told twice

const lower = (v) => String(v || '').trim().toLowerCase();

// What a change to a scope item means for other people: { kind: 'assigned' | 'done', item }
// or null. before = the item as it was (null = new).
function newsOf(before, item, now) {
  if (!item || item.phase !== 'Scope') return null;
  if (item.done) {
    if (before && before.done) return null;
    if (item.doneToldAt && Date.parse(now) - Date.parse(item.doneToldAt) < AGAIN_MS) return null;
    return { kind: 'done', item };
  }
  const was = before && before.phase === 'Scope' && before.assignee ? lower(before.assignee.email) : '';
  return item.assignee && lower(item.assignee.email) !== was ? { kind: 'assigned', item } : null;
}

function message(news, project, me) {
  const job = project.name + ' (' + project.code + ')', t = news.item, who = me.name || me.email;
  const done = news.kind === 'done';
  return {
    subject: (done ? 'Scope item done: ' : 'Scope item for you: ') + project.name,
    text: (done ? who + ' checked off a scope item on ' + job + ':' : who + ' assigned you a scope item on ' + job + ':') +
      '\n\n' + t.text + (!done && t.due ? '\n\nDue: ' + t.due.slice(5, 7) + '/' + t.due.slice(8, 10) + '/' + t.due.slice(0, 4) : '') +
      '\n\nOpen it in the Field Assistant: ' + APP_URL + '/?job=' + encodeURIComponent(project.code),
  };
}

// Sends one message to people ([{ name, email, phone }]). -> true when it went out.
async function deliver(context, me, people, msg) {
  const r = await mail.sendGraphMail(context, { fromEmail: me.email, subject: msg.subject, text: msg.text, recipients: people.map((p) => p.email) });
  return !!(r && r.ok);
}

// Tells whoever should hear about it. -> { kind, to: [names], ok } or null when there is
// nobody to tell. Never throws.
async function tell(context, users, news, project, me) {
  try {
    const all = (await users.items.query("SELECT * FROM c WHERE c.role != 'disabled'").fetchAll()).resources.filter((u) => u.role !== 'disabled' && u.email);
    const state = jobState(project);
    const people = all.filter((u) => lower(u.email) !== lower(me.email) && (news.kind === 'assigned'
      ? lower(u.email) === lower(news.item.assignee.email)
      : Array.isArray(u.pm) && (state ? u.pm.includes(state) : u.pm.length > 0)));   // a job with no state: all of them
    if (!people.length) return null;
    let timer;
    const late = new Promise((res) => { timer = setTimeout(() => res(false), WAIT_MS); });
    const ok = await Promise.race([deliver(context, me, people, message(news, project, me)).catch(() => false), late]);
    clearTimeout(timer);
    if (!ok) context.log.warn('notify ' + news.kind + ' on ' + project.code + ': not sent');
    return { kind: news.kind, to: people.map((u) => u.name || u.email).sort(), ok };
  } catch (e) {
    context.log.warn('notify ' + news.kind + ': ' + (e.message || e));
    return null;
  }
}

module.exports = { newsOf, tell };
