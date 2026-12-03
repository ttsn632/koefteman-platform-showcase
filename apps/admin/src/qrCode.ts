// QR codes on the Kundendisplay (docs/KUNDENDISPLAY.md "Digitaler Bon"): a link as one SVG path of its dark modules,
// drawn in the page itself (no image service, so the link never leaves the iPad). Error correction M (15 %), so a
// little glare on the iPad still scans. Pure; no DOM.
import { encode } from 'uqr';

export type QrPath = { size: number; path: string };

export function qrSvgPath(text: string): QrPath {
  const qr = encode(text, { ecc: 'M', border: 0 });
  let path = '';
  qr.data.forEach((row, y) => {
    for (let x = 0; x < row.length;) {
      if (!row[x]) { x += 1; continue; }
      let w = 1;
      while (row[x + w]) w += 1;
      path += `M${x} ${y}h${w}v1h-${w}z`;
      x += w;
    }
  });
  return { size: qr.size, path };
}

// The quiet zone around the code (modules), as the standard asks.
export const QR_QUIET_ZONE = 4;
