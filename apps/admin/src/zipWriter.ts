// A minimal ZIP writer for downloads made in the browser (the Werbemittel pack, docs/WERBEMITTEL.md "ZIP"). Every entry
// is STOREd (no compression): the pack's PNGs are compressed already and its texts are small, so deflate would gain
// little. File names are written as UTF-8 (general purpose flag bit 11). No ZIP64: at most 65535 entries and 4 GB, far
// above a pack (10 files, about 2 MB). The format is APPNOTE.TXT 6.3 (PKWARE), sections 4.3.7, 4.3.12 and 4.3.16.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
// CRC-32 (IEEE 802.3) of the bytes, as ZIP stores it.
export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// MS-DOS time and date of a moment in local time (2-second steps; ZIP has no time zone). Years before 1980 are 1980.
export function dosDateTime(at: Date): { time: number; date: number } {
  const year = Math.min(2107, Math.max(1980, at.getFullYear()));
  return {
    time: (at.getHours() << 11) | (at.getMinutes() << 5) | Math.floor(at.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate(),
  };
}

export type ZipEntry = { name: string; data: Uint8Array };
const utf8 = (text: string) => new TextEncoder().encode(text);

// The archive of the entries in their order, every entry dated at. Names use "/" between folders and must be unique,
// relative and free of ".." (refused otherwise: an unzip program could write outside the target folder).
export function zipStore(entries: readonly ZipEntry[], at: Date = new Date()): Uint8Array<ArrayBuffer> {
  if (entries.length > 0xffff) throw new Error('Zu viele Dateien für ein ZIP.');
  const seen = new Set<string>();
  for (const { name } of entries) {
    if (!name || name.startsWith('/') || name.includes('\\') || name.split('/').some(part => part === '..' || part === '')) {
      throw new Error(`Ungültiger Dateiname im ZIP: ${name}`);
    }
    if (seen.has(name)) throw new Error(`Doppelter Dateiname im ZIP: ${name}`);
    seen.add(name);
  }
  const { time, date } = dosDateTime(at);
  const locals: Uint8Array[] = [], centrals: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = utf8(entry.name), crc = crc32(entry.data), size = entry.data.length;
    if (size > 0xfffffffe || offset > 0xfffffffe) throw new Error('Das ZIP wird zu groß.');
    const local = new Uint8Array(30 + name.length), l = new DataView(local.buffer);
    l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(6, 0x0800, true); l.setUint16(8, 0, true);
    l.setUint16(10, time, true); l.setUint16(12, date, true); l.setUint32(14, crc, true);
    l.setUint32(18, size, true); l.setUint32(22, size, true); l.setUint16(26, name.length, true); l.setUint16(28, 0, true);
    local.set(name, 30);
    const central = new Uint8Array(46 + name.length), c = new DataView(central.buffer);
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint16(10, 0, true); c.setUint16(12, time, true); c.setUint16(14, date, true); c.setUint32(16, crc, true);
    c.setUint32(20, size, true); c.setUint32(24, size, true); c.setUint16(28, name.length, true);
    // extra 0, comment 0, disk 0, internal attributes 0, external attributes 0
    c.setUint32(42, offset, true);
    central.set(name, 46);
    locals.push(local, entry.data); centrals.push(central);
    offset += local.length + size;
  }
  const centralSize = centrals.reduce((n, part) => n + part.length, 0);
  const end = new Uint8Array(22), e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true);
  e.setUint32(12, centralSize, true); e.setUint32(16, offset, true);
  const out = new Uint8Array(offset + centralSize + end.length);
  let at2 = 0;
  for (const part of [...locals, ...centrals, end]) { out.set(part, at2); at2 += part.length; }
  return out;
}
