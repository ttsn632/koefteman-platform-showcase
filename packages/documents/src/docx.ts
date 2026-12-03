// The plain text of a Word file (.docx), for Usta's menu import (docs/USTA_SORTIMENT.md "Speisekarte als Word-Datei"):
// the text then takes the path of a menu pasted as text. No dependency: a .docx is a ZIP whose main part is
// word/document.xml; this reads the ZIP's central directory, inflates only that part with the runtime's
// DecompressionStream ('deflate-raw', Workers and Node 20+), and keeps the text of <w:t> runs with paragraph, line,
// tab and table-cell breaks. Nothing else in the file is opened or run (no macros, no embedded objects, no images,
// no external relations); deleted tracked text (<w:delText>) is left out. Limits: the ZIP must not be encrypted or
// ZIP64; the part may inflate to at most MAX_DOCX_XML_BYTES (a bomb stops there). A legacy .doc (an OLE file) is not
// a ZIP and is refused by the caller.

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const MAX_DOCX_XML_BYTES = 8 * 1024 * 1024;
const MAIN_PART = 'word/document.xml';

export type DocxRefusal = 'not_docx' | 'docx_unreadable' | 'docx_too_large';
export type DocxText = { ok: true; text: string } | { ok: false; refusal: DocxRefusal };

// A ZIP's local file header ("PK\x03\x04"); a .docx, .xlsx, .odt … all start so, the main part decides.
export const isZip = (bytes: Uint8Array) => bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;

type Entry = { method: number; flags: number; compressed: number; size: number; local: number };

// The central directory entry of one name, or why not.
function findEntry(bytes: Uint8Array, wanted: string): Entry | 'not_found' | 'unreadable' {
  // End of central directory: 22 bytes plus a comment of at most 65,535, searched from the end.
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) { end = i; break; }
  }
  if (end < 0) return 'unreadable';
  const count = u16(bytes, end + 10);
  let at = u32(bytes, end + 16);
  if (count === 0xffff || at === 0xffffffff) return 'unreadable';
  const decoder = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (at + 46 > bytes.length || u32(bytes, at) !== 0x02014b50) return 'unreadable';
    const nameLength = u16(bytes, at + 28);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    if (name === wanted) {
      return { flags: u16(bytes, at + 8), method: u16(bytes, at + 10), compressed: u32(bytes, at + 20), size: u32(bytes, at + 24), local: u32(bytes, at + 42) };
    }
    at += 46 + nameLength + u16(bytes, at + 30) + u16(bytes, at + 32);
  }
  return 'not_found';
}

// Inflates raw deflate data, stopping at max bytes (null: broken or too large).
async function inflate(data: Uint8Array, max: number): Promise<Uint8Array | 'too_large' | null> {
  try {
    const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > max) { await reader.cancel().catch(() => {}); return 'too_large'; }
      chunks.push(value);
    }
    const out = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return out;
  } catch {
    return null;
  }
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const decodeEntities = (v: string) => v.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
  if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
  const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
});

// The text of word/document.xml: runs (<w:t>) joined, a paragraph or table row per line, cells separated by " | ",
// tabs as a space; blank lines folded, each line trimmed.
export function documentXmlText(xml: string): string {
  let out = '';
  let inText = false;
  // Inside a table cell a paragraph ends with a space, so a table row stays one line.
  let cells = 0;
  const token = /<(\/?)([A-Za-z_][\w.:-]*)\b[^>]*?(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = token.exec(xml))) {
    const [, closing, tag, selfClosing, chars] = m;
    if (chars !== undefined) { if (inText) out += decodeEntities(chars); continue; }
    const local = tag.includes(':') ? tag.slice(tag.indexOf(':') + 1) : tag;
    if (local === 't') { inText = !closing && !selfClosing; continue; }
    if (closing) {
      if (local === 'p') out += cells > 0 ? ' ' : '\n';
      else if (local === 'tr') out += '\n';
      else if (local === 'tc') { cells = Math.max(0, cells - 1); out += ' | '; }
      continue;
    }
    if (local === 'tc' && !selfClosing) cells++;
    else if (local === 'tab') out += ' ';
    else if (local === 'br' || local === 'cr') out += '\n';
  }
  return out.split('\n').map(l => l.replace(/[ \t ]+/g, ' ').replace(/(\s*\|\s*)+$/, '').trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim();
}

// The text of a .docx, or why not: not a Word document (another ZIP), unreadable (broken, encrypted, ZIP64, an
// unknown compression), or a main part larger than MAX_DOCX_XML_BYTES.
export async function docxText(bytes: Uint8Array): Promise<DocxText> {
  if (!isZip(bytes)) return { ok: false, refusal: 'not_docx' };
  const entry = findEntry(bytes, MAIN_PART);
  if (entry === 'not_found') return { ok: false, refusal: 'not_docx' };
  if (entry === 'unreadable' || entry.flags & 0x1) return { ok: false, refusal: 'docx_unreadable' };
  if (entry.size > MAX_DOCX_XML_BYTES) return { ok: false, refusal: 'docx_too_large' };
  const at = entry.local;
  if (at + 30 > bytes.length || u32(bytes, at) !== 0x04034b50) return { ok: false, refusal: 'docx_unreadable' };
  const start = at + 30 + u16(bytes, at + 26) + u16(bytes, at + 28);
  const data = bytes.subarray(start, start + entry.compressed);
  if (data.length !== entry.compressed) return { ok: false, refusal: 'docx_unreadable' };
  let xml: Uint8Array;
  if (entry.method === 0) xml = data;
  else if (entry.method === 8) {
    const inflated = await inflate(data, MAX_DOCX_XML_BYTES);
    if (inflated === 'too_large') return { ok: false, refusal: 'docx_too_large' };
    if (!inflated) return { ok: false, refusal: 'docx_unreadable' };
    xml = inflated;
  } else return { ok: false, refusal: 'docx_unreadable' };
  if (xml.length > MAX_DOCX_XML_BYTES) return { ok: false, refusal: 'docx_too_large' };
  return { ok: true, text: documentXmlText(new TextDecoder('utf-8', { fatal: false }).decode(xml)) };
}
