// In-memory stand-ins for Cosmos + Blob so the API functions can run end to end.
// Usage: const h = require('./harness')(apiDir); h.call('send-incident', {...})
const path = require('path');

module.exports = function (apiDir) {
  // ---------- fake Cosmos container ----------
  function makeContainer() {
    const docs = new Map();   // key pk|id -> doc
    let etagSeq = 1;
    const key = (id, pk) => pk + '|' + id;
    const clone = (o) => JSON.parse(JSON.stringify(o));
    const err = (code) => { const e = new Error('cosmos ' + code); e.code = code; return e; };
    const put = (doc) => { const d = clone(doc); d._etag = 'e' + (etagSeq++); docs.set(key(d.id, d.ownerId != null ? d.ownerId : d.id), d); return clone(d); };
    return {
      _docs: docs,
      _all: () => [...docs.values()].map(clone),
      item: (id, pk) => ({
        read: async () => { const d = docs.get(key(id, pk)); if (!d) throw err(404); return { resource: clone(d) }; },
        replace: async (doc, opts) => {
          const cur = docs.get(key(id, pk));
          if (!cur) throw err(404);
          const want = opts && opts.accessCondition && opts.accessCondition.condition;
          if (want && want !== cur._etag) throw err(412);
          return { resource: put(doc) };
        },
        delete: async () => { if (!docs.delete(key(id, pk))) throw err(404); },
      }),
      items: {
        create: async (doc) => { if (docs.has(key(doc.id, doc.ownerId != null ? doc.ownerId : doc.id))) throw err(409); return { resource: put(doc) }; },
        upsert: async (doc) => ({ resource: put(doc) }),
        query: (q, opts) => ({
          fetchAll: async () => {
            const text = typeof q === 'string' ? q : q.query;
            const params = {}; ((q && q.parameters) || []).forEach((p) => { params[p.name] = p.value; });
            let list = [...docs.values()].map(clone);
            if (/ARRAY\(SELECT VALUE r FROM r IN c\.data/.test(text)) throw new Error('subquery not supported in fake');   // exercises the fallback
            if (/c\.ownerId = @o/.test(text)) list = list.filter((d) => d.ownerId === params['@o']);
            const mType = /c\.type = '([a-z_]+)'/.exec(text);
            if (mType) list = list.filter((d) => d.type === mType[1]);
            const mIn = /c\.type IN \(([^)]+)\)/.exec(text);
            if (mIn) { const set = mIn[1].split(',').map((s) => s.trim().replace(/'/g, '')); list = list.filter((d) => set.includes(d.type)); }
            if (/FROM c$/.test(text.trim()) && /SELECT c\.id, c\.name, c\.email/.test(text)) { /* users: all */ }
            return { resources: list };
          },
        }),
      },
    };
  }
  // ---------- fake blob container ----------
  function makeBlobs(label) {
    const blobs = new Map();   // name -> { buf, type, metadata, lastModified }
    return {
      _blobs: blobs,
      _names: () => [...blobs.keys()].sort(),
      getBlockBlobClient: (name) => ({
        uploadData: async (buf, opts) => { blobs.set(name, { buf: Buffer.from(buf), type: opts && opts.blobHTTPHeaders && opts.blobHTTPHeaders.blobContentType, metadata: (opts && opts.metadata) || {}, lastModified: new Date() }); },
        exists: async () => blobs.has(name),
        downloadToBuffer: async () => { const b = blobs.get(name); if (!b) { const e = new Error('404'); e.statusCode = 404; throw e; } return Buffer.from(b.buf); },
        delete: async () => { if (!blobs.delete(name)) { const e = new Error('404'); e.statusCode = 404; throw e; } },
        deleteIfExists: async () => ({ succeeded: blobs.delete(name) }),
        getProperties: async () => { const b = blobs.get(name); if (!b) { const e = new Error('404'); e.statusCode = 404; throw e; } return { metadata: b.metadata, contentType: b.type, contentLength: b.buf.length }; },
        generateSasUrl: async () => 'https://fake/' + label + '/' + encodeURIComponent(name) + '?sas=1',
        commitBlockList: async (ids, opts) => { blobs.set(name, { buf: Buffer.from('committed'), type: 'x', metadata: (opts && opts.metadata) || {}, lastModified: new Date() }); },
        stageBlock: async () => {},
      }),
      listBlobsFlat: ({ prefix } = {}) => ({
        async *[Symbol.asyncIterator]() {
          for (const [name, b] of [...blobs.entries()].sort((a, b2) => a[0].localeCompare(b2[0]))) {
            if (!prefix || name.startsWith(prefix)) yield { name, properties: { contentLength: b.buf.length, lastModified: b.lastModified, contentType: b.type } };
          }
        },
      }),
    };
  }

  const records = makeContainer();
  const users = makeContainer();
  const ewt = makeBlobs('ewt-pdfs');
  const jobBooks = makeBlobs('job-books');
  const mails = [];
  let current = null;   // the signed-in user doc for the next call

  // Patch the shared modules BEFORE the functions are loaded (they destructure at require time).
  const auth = require(path.join(apiDir, 'shared/auth.js'));
  auth.getContainers = async () => ({ records, users });
  auth.getPrincipal = () => (current ? { userId: current.id, email: current.email } : null);
  auth.ensureUser = async () => current;
  const blob = require(path.join(apiDir, 'shared/blob.js'));
  blob.getEwtContainer = async () => ewt;
  blob.getJobBooksContainer = async () => jobBooks;
  const mail = require(path.join(apiDir, 'shared/mail.js'));
  mail.sendGraphMail = async (ctx, m) => { mails.push(m); return { ok: true, sent: true }; };

  const logs = [];
  const mkLog = () => { const f = (...a) => logs.push(['log', a.join(' ')]); f.warn = (...a) => logs.push(['warn', a.map(String).join(' ')]); f.error = (...a) => logs.push(['error', a.map((x) => (x && x.stack) || String(x)).join(' ')]); f.info = (...a) => logs.push(['info', a.join(' ')]); return f; };

  async function call(fn, user, req) {
    current = user;
    const context = { log: mkLog(), res: null };
    const handler = require(path.join(apiDir, fn, 'index.js'));
    await handler(context, Object.assign({ method: 'GET', query: {}, headers: {} }, req));
    let body = context.res && context.res.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) {} }
    return { status: context.res && context.res.status, body };
  }
  return { records, users, ewt, jobBooks, mails, logs, call };
};
