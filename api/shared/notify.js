// ============================================================================
// TELLING PEOPLE ABOUT SCOPE ITEMS
// ============================================================================
// Travis, 2026-12-16: the person a scope item is assigned to is told when it is added
// (or when they are put on it later), and the project managers for the job's state are
// told when one is checked off. It goes to their phone as a notification (shared/push.js)
// when they have turned those on, and by email when they have not, or when none of their
// devices could be reached. (He chose notifications over text messages the same day:
// Azure no longer gives new customers a number, and Twilio means an account and a wait.)
// Everything that sends is in deliver() below. Which states somebody is a project manager
// for is on their account (user.pm).
//
//   * Only people with an account here are told, never an address sent by the browser.
//   * Nobody is told about something they did themselves.
//   * A message that does not go out never undoes or fails the change it is about.
const mail = require('./mail');
const push = require('./push');
const { jobState } = require('./schedule');

const APP_URL = process.env.APP_URL || 'https://black-sky-02b506c1e.7.azurestaticapps.net';
const WAIT_MS = 20000;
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
  const short = t.text.replace(/\s+/g, ' ').slice(0, 300);
  return {
    push: { title: done ? 'Scope item done' : 'Scope item for you', body: project.name + ': ' + short + (done ? ' (checked off by ' + who + ')' : ' (from ' + who + ')'), job: project.code, tag: news.kind + ':' + t.id },
    subject: (done ? 'Scope item done: ' : 'Scope item for you: ') + project.name,
    text: (done ? who + ' checked off a scope item on ' + job + ':' : who + ' assigned you a scope item on ' + job + ':') +
      '\n\n' + t.text + (!done && t.due ? '\n\nDue: ' + t.due.slice(5, 7) + '/' + t.due.slice(8, 10) + '/' + t.due.slice(0, 4) : '') +
      '\n\nOpen it in the Field Assistant: ' + APP_URL + '/?job=' + encodeURIComponent(project.code),
  };
}

// Sends one message to people (their accounts). -> { phone, email, missed }: the accounts
// it reached each way, and those it did not reach.
async function deliver(context, records, me, people, msg) {
  let got = new Set();
  try { got = await push.sendTo(context, records, people.map((p) => p.id), msg.push); } catch (e) { context.log.warn('notify push: ' + (e.message || e)); }
  const phone = people.filter((p) => got.has(p.id)), rest = people.filter((p) => !got.has(p.id));
  if (!rest.length) return { phone, email: [], missed: [] };
  let ok = false;
  try { const r = await mail.sendGraphMail(context, { fromEmail: me.email, subject: msg.subject, text: msg.text, recipients: rest.map((p) => p.email) }); ok = !!(r && r.ok); } catch (e) { context.log.warn('notify mail: ' + (e.message || e)); }
  return { phone, email: ok ? rest : [], missed: ok ? [] : rest };
}

// Tells whoever should hear about it. -> { kind, to, phone, email, missed (names), ok } or
// null when there is nobody to tell. ok = nobody was missed. Never throws.
async function tell(context, { users, records }, news, project, me) {
  try {
    const all = (await users.items.query("SELECT * FROM c WHERE c.role != 'disabled'").fetchAll()).resources.filter((u) => u.role !== 'disabled' && u.email);
    const state = jobState(project);
    const people = all.filter((u) => lower(u.email) !== lower(me.email) && (news.kind === 'assigned'
      ? lower(u.email) === lower(news.item.assignee.email)
      : Array.isArray(u.pm) && (state ? u.pm.includes(state) : u.pm.length > 0)));   // a job with no state: all of them
    if (!people.length) return null;
    let timer;
    const late = new Promise((res) => { timer = setTimeout(() => res({ phone: [], email: [], missed: people }), WAIT_MS); });
    const r = await Promise.race([deliver(context, records, me, people, message(news, project, me)), late]);
    clearTimeout(timer);
    const names = (xs) => xs.map((u) => u.name || u.email).sort();
    if (r.missed.length) context.log.warn('notify ' + news.kind + ' on ' + project.code + ': ' + r.missed.length + ' not reached');
    return { kind: news.kind, to: names(people), phone: names(r.phone), email: names(r.email), missed: names(r.missed), ok: !r.missed.length };
  } catch (e) {
    context.log.warn('notify ' + news.kind + ': ' + (e.message || e));
    return null;
  }
}

module.exports = { newsOf, tell };
