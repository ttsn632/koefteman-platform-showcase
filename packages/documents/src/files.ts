// Belege (docs/BELEGE.md): which files the platform accepts as an original, decided by the bytes, never by the name or
// the type a browser or mail client declared. Accepted: PDF, JPEG, PNG, WebP and e-invoices as XML (XRechnung UBL or
// ZUGFeRD/Factur-X CII). Nothing here executes or renders a file; a PDF with active content (JavaScript, launch
// actions) and an XML with a DOCTYPE (entity tricks) are refused outright.

export type DocumentMime = 'application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp' | 'application/xml';
export const DOCUMENT_EXTENSIONS: Record<DocumentMime, string> = {
  'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/xml': 'xml',
};
// Same limit as the Storage bucket and the table (10 MB): Lexware takes mails of at most 20 MB, and the attachment
// grows by a third in the mail (base64).
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

export type FileRefusal = 'empty' | 'too_large' | 'unsupported_type' | 'heic' | 'pdf_active_content' | 'xml_not_invoice' | 'xml_doctype';
export const FILE_REFUSALS: Record<FileRefusal, string> = {
  empty: 'Die Datei ist leer.',
  too_large: 'Die Datei ist größer als 10 MB.',
  unsupported_type: 'Nur PDF, JPG, PNG, WebP, eine E-Rechnung (XML) oder eine Outlook-E-Mail (.msg) sind möglich.',
  heic: 'iPhone-Fotos im HEIC-Format gehen nicht. Bitte als JPG aufnehmen (Kamera → Formate → „Maximale Kompatibilität“) oder direkt hier im Admin fotografieren.',
  pdf_active_content: 'Diese PDF enthält aktive Inhalte (JavaScript oder Startbefehle) und wird aus Sicherheitsgründen nicht angenommen.',
  xml_not_invoice: 'Diese XML-Datei ist keine E-Rechnung (XRechnung oder ZUGFeRD).',
  xml_doctype: 'Diese XML-Datei enthält eine DOCTYPE-Angabe und wird aus Sicherheitsgründen nicht angenommen.',
};

export type SniffResult = { ok: true; mimeType: DocumentMime; extension: string } | { ok: false; refusal: FileRefusal };

const startsWith = (bytes: Uint8Array, signature: number[], offset = 0) => signature.every((b, i) => bytes[offset + i] === b);
const ascii = (bytes: Uint8Array, start: number, end: number) => String.fromCharCode(...bytes.subarray(start, Math.min(end, bytes.length)));
const latin1 = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes);

// The real type of a file from its first bytes, plus the content checks for PDF and XML.
export function sniffDocument(bytes: Uint8Array): SniffResult {
  if (bytes.length === 0) return { ok: false, refusal: 'empty' };
  if (bytes.length > MAX_DOCUMENT_BYTES) return { ok: false, refusal: 'too_large' };
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return accept('image/jpeg');
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return accept('image/png');
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return accept('image/webp');
  if (ascii(bytes, 4, 8) === 'ftyp' && /^(heic|heix|hevc|heim|heis|mif1|msf1)$/.test(ascii(bytes, 8, 12))) return { ok: false, refusal: 'heic' };
  // A PDF header may follow a few bytes of junk (the format allows it within the first 1024 bytes).
  if (ascii(bytes, 0, 1024).includes('%PDF-')) {
    return /\/(JavaScript|JS|Launch)\b/.test(withoutImageData(latin1(bytes))) ? { ok: false, refusal: 'pdf_active_content' } : accept('application/pdf');
  }
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes).replace(/^﻿/, '').trimStart();
  if (text.startsWith('<')) {
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) return { ok: false, refusal: 'xml_doctype' };
    return isEInvoice(text) ? accept('application/xml') : { ok: false, refusal: 'xml_not_invoice' };
  }
  return { ok: false, refusal: 'unsupported_type' };
}

// A PDF's text without the bytes of its image streams. Photo data (a scanned page is a JPEG inside the PDF) contains
// "/JS" by chance, which would refuse a harmless scan; an image cannot carry an action. Only a stream whose dictionary
// says /Subtype /Image and gives its /Length directly is skipped, and only when "endstream" follows exactly after that
// many bytes; anything else stays in the check.
export function withoutImageData(text: string) {
  let out = '', pos = 0, match: RegExpExecArray | null;
  const keyword = /(?<![A-Za-z])stream(\r\n|\n)/g;
  while ((match = keyword.exec(text))) {
    const start = match.index + match[0].length;
    const head = text.slice(Math.max(pos, match.index - 4096), match.index);
    const dictionary = head.slice(Math.max(0, head.lastIndexOf('obj')));
    const length = /\/Length\s+(\d{1,9})(?!\s+\d+\s+R)/.exec(dictionary);
    if (!/\/Subtype\s*\/Image\b/.test(dictionary) || !length) continue;
    const end = start + Number(length[1]);
    if (!/^\s*endstream/.test(text.slice(end, end + 32))) continue;
    out += text.slice(pos, start);
    pos = end;
    keyword.lastIndex = end;
  }
  return out + text.slice(pos);
}

function accept(mimeType: DocumentMime): SniffResult {
  return { ok: true, mimeType, extension: DOCUMENT_EXTENSIONS[mimeType] };
}

// The root element of an XRechnung in UBL syntax (Invoice, CreditNote) or of a CII invoice (ZUGFeRD, Factur-X).
export function isEInvoice(text: string) {
  const root = text.replace(/<\?[\s\S]*?\?>/g, '').replace(/<!--[\s\S]*?-->/g, '').trimStart().match(/^<(?:[\w.-]+:)?([\w.-]+)[\s>/]/);
  return Boolean(root && ['Invoice', 'CreditNote', 'CrossIndustryInvoice'].includes(root[1]));
}

// A file name to store and to show: no control characters or path separators, at most 200 characters, and the
// extension of the real type.
export function safeFileName(name: string | null | undefined, extension: string) {
  const cleaned = (name ?? '').replace(/[\u0000-\u001f\u007f/\\]+/g, '_').replace(/\s+/g, ' ').trim();
  const base = cleaned.replace(/\.[A-Za-z0-9]{1,5}$/, '').slice(0, 190) || 'Beleg';
  return `${base}.${extension}`;
}

export async function sha256Hex(bytes: Uint8Array) {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export function toBase64(bytes: Uint8Array) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
