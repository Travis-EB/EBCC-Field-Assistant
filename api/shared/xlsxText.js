// The text of an Excel workbook (.xlsx / .xlsm), one line per row:
//   A14=Project Address | B14=Avenue G and 30th St
// which is how a project information sheet that was never saved as a PDF is read
// (shared/sheetContacts.js). An .xlsx is a zip of XML files; this opens just the
// parts it needs with Node's own zlib. Cell values only: no formulas, pictures or
// text boxes, and a date comes out as Excel's day number. Hidden sheets are skipped.
const zlib = require('zlib');

const PART_MAX = 20 * 1024 * 1024;   // one part, unpacked: a real sheet is nowhere near this
const SHEETS_MAX = 5;
const TEXT_MAX = 60000;
const NOT_EXCEL = 'it is not an Excel file that can be opened (it may need a password)';

function openZip(buf) {
  let e = buf.length - 22;
  const stop = Math.max(0, buf.length - 22 - 65535);
  while (e >= stop && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < stop || e < 0) throw new Error(NOT_EXCEL);
  const n = buf.readUInt16LE(e + 10);
  let o = buf.readUInt32LE(e + 16);
  const parts = new Map();
  for (let i = 0; i < n && o + 46 <= buf.length && buf.readUInt32LE(o) === 0x02014b50; i++) {
    const nameLen = buf.readUInt16LE(o + 28);
    parts.set(buf.toString('utf8', o + 46, o + 46 + nameLen).replace(/\\/g, '/'), { method: buf.readUInt16LE(o + 10), size: buf.readUInt32LE(o + 20), at: buf.readUInt32LE(o + 42) });
    o += 46 + nameLen + buf.readUInt16LE(o + 30) + buf.readUInt16LE(o + 32);
  }
  return (name) => {
    const p = parts.get(name);
    if (!p) return '';
    const from = p.at + 30 + buf.readUInt16LE(p.at + 26) + buf.readUInt16LE(p.at + 28);
    const raw = buf.subarray(from, from + p.size);
    const out = p.method === 0 ? raw : zlib.inflateRawSync(raw, { maxOutputLength: PART_MAX });
    return out.toString('utf8').replace(/<(\/?)[A-Za-z0-9]+:/g, '<$1');   // <x:row> is <row>
  };
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const chr = (n) => { try { return String.fromCodePoint(n); } catch (e) { return ''; } };
const plain = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, k) => (k[0] !== '#' ? ENT[k.toLowerCase()] : chr(/^#x/i.test(k) ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10))))
  .replace(/\s+/g, ' ').trim();
const each = (xml, tag) => [...xml.matchAll(new RegExp('<' + tag + '\\b([^>]*?)(?:/>|>([\\s\\S]*?)</' + tag + '>)', 'g'))].map((m) => ({ attrs: m[1], body: m[2] || '' }));
const attr = (s, name) => { const m = new RegExp('(?:^|\\s)' + name + '="([^"]*)"').exec(s); return m ? plain(m[1]) : ''; };
const textOf = (xml) => plain(each(xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, ''), 't').map((t) => t.body).join(''));

function xlsxText(buf) {
  const read = openZip(buf);
  const book = read('xl/workbook.xml');
  if (!book) throw new Error(NOT_EXCEL);
  const strings = each(read('xl/sharedStrings.xml'), 'si').map((s) => textOf(s.body));
  const files = {};
  each(read('xl/_rels/workbook.xml.rels'), 'Relationship').forEach((r) => { files[attr(r.attrs, 'Id')] = attr(r.attrs, 'Target'); });
  const sheets = each(book, 'sheet').filter((s) => !/hidden/i.test(attr(s.attrs, 'state'))).slice(0, SHEETS_MAX);
  const lines = [];
  sheets.forEach((s) => {
    const target = files[attr(s.attrs, 'r:id')] || '';
    const xml = read(target[0] === '/' ? target.slice(1) : 'xl/' + target);
    if (sheets.length > 1) lines.push('--- ' + attr(s.attrs, 'name') + ' ---');
    each(xml, 'row').forEach((row) => {
      const cells = each(row.body, 'c').map((c) => {
        const type = attr(c.attrs, 't'), v = each(c.body, 'v')[0];
        const val = type === 'inlineStr' ? textOf(c.body) : !v || type === 'e' ? '' : type === 's' ? strings[+v.body] || '' : plain(v.body);
        return val ? attr(c.attrs, 'r') + '=' + val : '';
      }).filter(Boolean);
      if (cells.length) lines.push(cells.join(' | '));
    });
  });
  return lines.join('\n').slice(0, TEXT_MAX);
}

module.exports = { xlsxText };
