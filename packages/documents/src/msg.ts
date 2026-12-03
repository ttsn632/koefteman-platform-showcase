// Outlook .msg files (docs/BELEGE.md "E-Mails"): a mail saved from Outlook is a Compound File (MS-CFB, the OLE
// container of old Office files) holding the message's properties (MS-OXMSG). This reader takes what the Belege need:
// subject, sender, date, Message-ID, the body (plain text, else HTML) and the attachments, also those of a mail that is
// itself attached (forwarded "as attachment", one level of nesting more at most per level, three levels in all).
// Plain TypeScript on Uint8Array and DataView: no Node Buffer, no file system, so it runs in the Cloudflare Worker as is.
// A body stored only as compressed RTF (rare, Outlook writes a plain-text body as well) is not read. Nothing here
// executes, renders or logs the content. Every offset, chain and size is checked against the file, so a broken or
// hostile file ends in MsgError instead of a loop or an oversized allocation.

const SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const END_OF_CHAIN = 0xfffffffe;
const FREE_SECTOR = 0xffffffff;
const NO_STREAM = 0xffffffff;
const DIRECTORY_ENTRY_BYTES = 128;
const MAX_DIRECTORY_ENTRIES = 100000;
const MAX_NESTING = 3;
const STORAGE = 1, STREAM = 2, ROOT = 5;

// Property types (MS-OXCDATA 2.11.1).
const PT_LONG = 0x0003, PT_BOOLEAN = 0x000b, PT_STRING8 = 0x001e, PT_UNICODE = 0x001f, PT_SYSTIME = 0x0040, PT_BINARY = 0x0102, PT_OBJECT = 0x000d;
// Property ids (MS-OXPROPS).
const P = {
  messageClass: 0x001a, subject: 0x0037, clientSubmitTime: 0x0039, sentRepresentingName: 0x0042, sentRepresentingEmail: 0x0065,
  transportHeaders: 0x007d, senderName: 0x0c1a, senderEmail: 0x0c1f, displayTo: 0x0e04, deliveryTime: 0x0e06, body: 0x1000,
  html: 0x1013, internetMessageId: 0x1035, internetCodepage: 0x3fde, messageCodepage: 0x3ffd, senderSmtp: 0x5d01, sentRepresentingSmtp: 0x5d02,
  attachData: 0x3701, attachFilename: 0x3704, attachMethod: 0x3705, attachLongFilename: 0x3707, attachMimeTag: 0x370e, attachContentId: 0x3712,
  attachFlags: 0x3714, displayName: 0x3001, attachmentHidden: 0x7ffe,
} as const;
const ATTACH_EMBEDDED_MSG = 5;
const ATT_MHTML_REF = 0x4;

export class MsgError extends Error {
  constructor(readonly code: 'not_msg' | 'corrupt') { super(code === 'not_msg' ? 'Not an Outlook message' : 'Damaged Outlook message'); this.name = 'MsgError'; }
}

export interface MsgAttachment { filename: string | null; mimeType: string; content: Uint8Array; inline: boolean }
export interface MsgMessage {
  messageId: string | null; subject: string | null; fromName: string | null; fromAddress: string | null; to: string | null;
  // ISO 8601, when the sender sent it (client submit time), else when it was delivered.
  date: string | null;
  text: string | null; html: string | null;
  attachments: MsgAttachment[];
  // Mails attached to this one (Outlook "als Anlage weiterleiten"), each with its own attachments.
  messages: MsgMessage[];
}

// Whether the bytes start like a Compound File. That is an Outlook message, but also an old Word or Excel file; parseMsg
// tells them apart.
export const isCompoundFile = (bytes: Uint8Array) => bytes.length >= 512 && SIGNATURE.every((b, i) => bytes[i] === b);

interface Entry { name: string; type: number; left: number; right: number; child: number; start: number; size: number }

class CompoundFile {
  private readonly view: DataView;
  private readonly sectorShift: number;
  private readonly sectorCount: number;
  private readonly miniCutoff: number;
  private readonly fat: Uint32Array;
  private readonly miniFat: Uint32Array;
  readonly entries: Entry[];
  private readonly miniStream: Uint8Array;

  constructor(private readonly bytes: Uint8Array) {
    if (!isCompoundFile(bytes)) throw new MsgError('not_msg');
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const major = this.u16(0x1a);
    this.sectorShift = this.u16(0x1e);
    if (this.u16(0x1c) !== 0xfffe || !((major === 3 && this.sectorShift === 9) || (major === 4 && this.sectorShift === 12)) || this.u16(0x20) !== 6) {
      throw new MsgError('corrupt');
    }
    const sectorSize = 1 << this.sectorShift;
    this.sectorCount = Math.floor((bytes.length - sectorSize) / sectorSize) + ((bytes.length - sectorSize) % sectorSize ? 1 : 0);
    this.miniCutoff = this.u32(0x38);
    if (this.miniCutoff !== 4096) throw new MsgError('corrupt');

    // The FAT's own sectors: 109 listed in the header, the rest in the chain of DIFAT sectors.
    const perSector = sectorSize / 4;
    const fatSectors: number[] = [];
    const addFatSector = (sector: number) => { if (sector !== FREE_SECTOR && sector !== END_OF_CHAIN) fatSectors.push(this.checkedSector(sector)); };
    for (let i = 0; i < 109; i++) addFatSector(this.u32(0x4c + i * 4));
    let difat = this.u32(0x44);
    for (let n = 0; difat !== END_OF_CHAIN && difat !== FREE_SECTOR; n++) {
      if (n > this.sectorCount) throw new MsgError('corrupt');
      const offset = this.offset(difat);
      for (let i = 0; i < perSector - 1; i++) addFatSector(this.u32(offset + i * 4));
      difat = this.u32(offset + (perSector - 1) * 4);
    }
    if (!fatSectors.length || fatSectors.length > this.sectorCount) throw new MsgError('corrupt');
    this.fat = new Uint32Array(fatSectors.length * perSector);
    fatSectors.forEach((sector, i) => {
      const offset = this.offset(sector);
      for (let j = 0; j < perSector; j++) this.fat[i * perSector + j] = this.u32(offset + j * 4);
    });

    const directory = this.readChain(this.fat, this.u32(0x30), sectorSize, null);
    const count = Math.min(Math.floor(directory.length / DIRECTORY_ENTRY_BYTES), MAX_DIRECTORY_ENTRIES);
    const dir = new DataView(directory.buffer, directory.byteOffset, directory.byteLength);
    this.entries = [];
    for (let i = 0; i < count; i++) {
      const o = i * DIRECTORY_ENTRY_BYTES;
      const nameBytes = Math.min(dir.getUint16(o + 0x40, true), 64);
      const name = nameBytes >= 2 ? decodeUtf16(directory.subarray(o, o + nameBytes - 2)) : '';
      // Version 3 files may leave garbage in the high half of the size.
      const high = major === 4 ? dir.getUint32(o + 0x7c, true) : 0;
      if (high) throw new MsgError('corrupt');
      this.entries.push({ name, type: dir.getUint8(o + 0x42), left: dir.getUint32(o + 0x44, true), right: dir.getUint32(o + 0x48, true),
        child: dir.getUint32(o + 0x4c, true), start: dir.getUint32(o + 0x74, true), size: dir.getUint32(o + 0x78, true) });
    }
    const root = this.entries[0];
    if (!root || root.type !== ROOT) throw new MsgError('corrupt');
    const miniFatSectors = this.u32(0x40);
    this.miniFat = miniFatSectors ? toUint32(this.readChain(this.fat, this.u32(0x3c), sectorSize, miniFatSectors * sectorSize)) : new Uint32Array(0);
    this.miniStream = root.size ? this.readChain(this.fat, root.start, sectorSize, root.size) : new Uint8Array(0);
  }

  private u16(offset: number) { return this.view.getUint16(offset, true); }
  private u32(offset: number) { return this.view.getUint32(offset, true); }
  private checkedSector(sector: number) {
    if (sector >= this.sectorCount) throw new MsgError('corrupt');
    return sector;
  }
  private offset(sector: number) {
    const offset = (this.checkedSector(sector) + 1) << this.sectorShift;
    if (offset + 4 > this.bytes.length) throw new MsgError('corrupt');
    return offset;
  }

  // The bytes of a chain of sectors (FAT) or mini sectors (mini FAT), cut to size when given. A chain longer than its
  // table, a loop or a size beyond the file is refused.
  private readChain(table: Uint32Array, start: number, unit: number, size: number | null): Uint8Array {
    const mini = table === this.miniFat;
    const source = mini ? this.miniStream : this.bytes;
    if (size !== null && size > source.length) throw new MsgError('corrupt');
    const parts: Array<[number, number]> = [];
    let total = 0;
    for (let sector = start; sector !== END_OF_CHAIN && (size === null || total < size);) {
      if (sector >= table.length || parts.length >= table.length) throw new MsgError('corrupt');
      const offset = mini ? sector * unit : this.offset(sector);
      const length = Math.min(unit, source.length - offset);
      if (length <= 0) throw new MsgError('corrupt');
      parts.push([offset, length]);
      total += length;
      sector = table[sector];
    }
    if (size !== null && total < size) throw new MsgError('corrupt');
    const out = new Uint8Array(size ?? total);
    let at = 0;
    for (const [offset, length] of parts) {
      const take = Math.min(length, out.length - at);
      if (take <= 0) break;
      out.set(source.subarray(offset, offset + take), at);
      at += take;
    }
    return out;
  }

  read(entry: Entry): Uint8Array {
    if (entry.type !== STREAM || !entry.size) return new Uint8Array(0);
    const sectorSize = 1 << this.sectorShift;
    return entry.size < this.miniCutoff ? this.readChain(this.miniFat, entry.start, 64, entry.size) : this.readChain(this.fat, entry.start, sectorSize, entry.size);
  }

  // The direct children of a storage (a red-black tree of siblings below its child), each visited once.
  children(index: number): Array<{ index: number; entry: Entry }> {
    const out: Array<{ index: number; entry: Entry }> = [];
    const seen = new Set<number>();
    const stack = [this.entries[index]?.child ?? NO_STREAM];
    while (stack.length) {
      const i = stack.pop()!;
      if (i === NO_STREAM) continue;
      if (i >= this.entries.length || seen.has(i)) throw new MsgError('corrupt');
      seen.add(i);
      const entry = this.entries[i];
      out.push({ index: i, entry });
      stack.push(entry.left, entry.right);
    }
    return out;
  }
}

function toUint32(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Uint32Array(Math.floor(bytes.length / 4));
  for (let i = 0; i < out.length; i++) out[i] = view.getUint32(i * 4, true);
  return out;
}

const decodeUtf16 = (bytes: Uint8Array) => new TextDecoder('utf-16le').decode(bytes);

// 8-bit strings and HTML bodies are in the message's code page (65001 is UTF-8; 1252 Western Europe is the common one).
function decoder(codepage: number | null): TextDecoder {
  const label = codepage === 65001 ? 'utf-8' : codepage === 28591 ? 'iso-8859-1' : codepage === 28605 ? 'iso-8859-15'
    : codepage && codepage >= 874 && codepage <= 1258 ? `windows-${codepage}` : 'windows-1252';
  try { return new TextDecoder(label); } catch { return new TextDecoder('latin1'); }
}

type Property = { type: number; data?: Uint8Array; value?: number; time?: number; storage?: number };

// The properties of one storage: variable-length ones are streams "__substg1.0_<id><type>", fixed-length ones are
// 16-byte records in "__properties_version1.0" after a header (32 bytes for the top-level message, 24 for an attached
// message, 8 for an attachment or recipient).
function properties(file: CompoundFile, storage: number, headerBytes: number): Map<number, Property> {
  const props = new Map<number, Property>();
  for (const { index, entry } of file.children(storage)) {
    const sub = /^__substg1\.0_([0-9A-Fa-f]{4})([0-9A-Fa-f]{4})$/.exec(entry.name);
    if (sub) {
      const id = parseInt(sub[1], 16), type = parseInt(sub[2], 16);
      if (type === PT_OBJECT && entry.type === STORAGE) props.set(id, { type, storage: index });
      // The same property as a Unicode and an 8-bit string: the Unicode one wins.
      else if (entry.type === STREAM && (!props.has(id) || type === PT_UNICODE)) props.set(id, { type, data: file.read(entry) });
      continue;
    }
    if (entry.name === '__properties_version1.0' && entry.type === STREAM) {
      const bytes = file.read(entry);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (let o = headerBytes; o + 16 <= bytes.length; o += 16) {
        const tag = view.getUint32(o, true), type = tag & 0xffff, id = tag >>> 16;
        if (type === PT_LONG) props.set(id, { type, value: view.getInt32(o + 8, true) });
        else if (type === PT_BOOLEAN) props.set(id, { type, value: view.getUint8(o + 8) ? 1 : 0 });
        else if (type === PT_SYSTIME) {
          const filetime = view.getBigUint64(o + 8, true);
          if (filetime > 0n) props.set(id, { type, time: Number(filetime / 10000n) - 11644473600000 });
        }
      }
    }
  }
  return props;
}

const clean = (value: string | null | undefined) => {
  const text = value?.replace(/\u0000+$/, '');
  return text ? text : null;
};

function reader(props: Map<number, Property>) {
  const codepage = props.get(P.internetCodepage)?.value ?? props.get(P.messageCodepage)?.value ?? null;
  const bytes = (id: number) => props.get(id)?.data ?? null;
  const string = (id: number) => {
    const p = props.get(id);
    if (!p?.data) return null;
    if (p.type === PT_UNICODE) return clean(decodeUtf16(p.data));
    if (p.type === PT_STRING8 || p.type === PT_BINARY) return clean(decoder(codepage).decode(p.data));
    return null;
  };
  const number = (id: number) => props.get(id)?.value ?? null;
  const time = (id: number) => { const t = props.get(id)?.time; return t !== undefined && Number.isFinite(t) ? new Date(t).toISOString() : null; };
  return { bytes, string, number, time };
}

// One header of the transport headers Outlook keeps from the internet mail (first occurrence, folded lines joined).
function header(headers: string | null, name: string) {
  if (!headers) return null;
  const match = new RegExp(`^${name}:[ \\t]*((?:.*)(?:\\r?\\n[ \\t].*)*)`, 'im').exec(headers);
  return match ? match[1].replace(/\r?\n[ \t]+/g, ' ').trim() || null : null;
}
const isAddress = (value: string | null): value is string => Boolean(value && /^[^\s@<>/]+@[^\s@<>]+$/.test(value));

function readMessage(file: CompoundFile, storage: number, headerBytes: number, depth: number): MsgMessage {
  const props = properties(file, storage, headerBytes);
  const r = reader(props);
  const headers = r.string(P.transportHeaders);
  const fromHeader = header(headers, 'From');
  const fromAddress = [r.string(P.senderSmtp), r.string(P.sentRepresentingSmtp), r.string(P.senderEmail), r.string(P.sentRepresentingEmail),
    fromHeader?.match(/<([^<>\s]+@[^<>\s]+)>/)?.[1] ?? fromHeader].find(isAddress) ?? null;
  const headerDate = header(headers, 'Date');
  const parsedHeaderDate = headerDate ? new Date(headerDate) : null;
  const html = props.get(P.html)?.type === PT_UNICODE ? r.string(P.html) : r.bytes(P.html) ? clean(decoder(r.number(P.internetCodepage)).decode(r.bytes(P.html)!)) : null;

  const attachments: MsgAttachment[] = [];
  const messages: MsgMessage[] = [];
  for (const { index, entry } of file.children(storage)) {
    if (entry.type !== STORAGE || !/^__attach_version1\.0_#[0-9A-Fa-f]{8}$/.test(entry.name)) continue;
    const a = properties(file, index, 8);
    const ar = reader(a);
    const embedded = a.get(P.attachData);
    if (ar.number(P.attachMethod) === ATTACH_EMBEDDED_MSG && embedded?.storage !== undefined) {
      if (depth < MAX_NESTING) messages.push(readMessage(file, embedded.storage, 24, depth + 1));
      continue;
    }
    const content = ar.bytes(P.attachData);
    if (!content) continue;
    const contentId = ar.string(P.attachContentId);
    attachments.push({
      filename: ar.string(P.attachLongFilename) ?? ar.string(P.attachFilename) ?? ar.string(P.displayName),
      mimeType: (ar.string(P.attachMimeTag) ?? 'application/octet-stream').toLowerCase(),
      content,
      inline: Boolean(ar.number(P.attachmentHidden)) || Boolean((ar.number(P.attachFlags) ?? 0) & ATT_MHTML_REF) || Boolean(contentId && html?.includes(`cid:${contentId}`)),
    });
  }

  return {
    messageId: r.string(P.internetMessageId) ?? header(headers, 'Message-ID'),
    subject: r.string(P.subject) ?? header(headers, 'Subject'),
    fromName: r.string(P.senderName) ?? r.string(P.sentRepresentingName),
    fromAddress,
    to: r.string(P.displayTo),
    date: r.time(P.clientSubmitTime) ?? (parsedHeaderDate && !Number.isNaN(parsedHeaderDate.getTime()) ? parsedHeaderDate.toISOString() : null) ?? r.time(P.deliveryTime),
    text: r.string(P.body),
    html,
    attachments,
    messages,
  };
}

// Reads an Outlook message. Throws MsgError 'not_msg' for anything else (also an old Word or Excel file, which are
// Compound Files too) and 'corrupt' for a damaged file.
export function parseMsg(bytes: Uint8Array): MsgMessage {
  let file: CompoundFile;
  try {
    file = new CompoundFile(bytes);
  } catch (error) {
    throw error instanceof MsgError ? error : new MsgError('corrupt');
  }
  const top = file.children(0).map(c => c.entry.name);
  if (!top.includes('__properties_version1.0') || !top.some(name => name.startsWith('__substg1.0_'))) throw new MsgError('not_msg');
  try {
    const messageClass = reader(properties(file, 0, 32)).string(P.messageClass);
    if (messageClass && !/^IPM\./i.test(messageClass)) throw new MsgError('not_msg');
    return readMessage(file, 0, 32, 0);
  } catch (error) {
    throw error instanceof MsgError ? error : new MsgError('corrupt');
  }
}
