// A reply by post (docs/USTA_BELEGE.md "Briefe und Dokumente"): when a letter needs an answer and no mail address is
// known, Usta's reply text becomes a plain A4 letter the owner prints, signs and sends. Built in the admin Worker from
// what the person sees on the card (business, recipient, date, subject, text); nothing is stored or sent here.
import { PDFDocument, StandardFonts, rgb, type PDFFont } from 'pdf-lib';

export interface ReplyLetterInput {
  // The business (the sender line at the top).
  businessName: string;
  // Who gets it: the letter's sender as Usta or the person wrote it (one or more lines).
  recipient: string | null;
  // YYYY-MM-DD, the date printed on the letter.
  date: string;
  subject: string | null;
  body: string;
}

// Characters the standard PDF fonts (WinAnsi) can draw; anything else becomes '?'.
const WIN_ANSI = /[\x20-\x7e\xa0-\xff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/;
const clean = (s: string) => Array.from(s.replace(/[\t ]+/g, ' ')).map(c => WIN_ANSI.test(c) ? c : '?').join('');

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  for (const paragraph of text.replace(/\r\n?/g, '\n').split('\n')) {
    let line = '';
    for (const word of clean(paragraph).split(' ')) {
      let piece = word;
      // A word wider than the line (a long reference) is cut where it no longer fits.
      while (font.widthOfTextAtSize(piece, size) > width && piece.length > 1) {
        let cut = piece.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(piece.slice(0, cut), size) > width) cut--;
        if (line) { out.push(line); line = ''; }
        out.push(piece.slice(0, cut));
        piece = piece.slice(cut);
      }
      const next = line ? `${line} ${piece}` : piece;
      if (line && font.widthOfTextAtSize(next, size) > width) { out.push(line); line = piece; } else line = next;
    }
    out.push(line);
  }
  return out;
}

export const germanDate = (iso: string) => /^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : iso;
export const replyLetterFileName = (date: string) => `Antwort ${date}.pdf`;

const A4: [number, number] = [595.28, 841.89];
const MARGIN = 64;
const INK = rgb(0.1, 0.1, 0.12);
const MUTED = rgb(0.38, 0.38, 0.42);
const MAX_PAGES = 10;

export async function buildReplyLetterPdf(input: ReplyLetterInput): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const business = clean(input.businessName.trim() || 'Betrieb');
  pdf.setTitle(clean(input.subject?.trim() || 'Antwort'), { showInWindowTitleBar: true });
  pdf.setAuthor(business);
  pdf.setCreator('Köfteman Admin');
  pdf.setProducer('Köfteman Admin');
  pdf.setLanguage('de-DE');
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const width = A4[0] - 2 * MARGIN;
  let page = pdf.addPage(A4);
  let y = A4[1] - MARGIN;
  const line = (text: string, font: PDFFont, size: number, color = INK, gap = size * 1.45) => {
    if (y < MARGIN + size) {
      if (pdf.getPageCount() >= MAX_PAGES) return;
      page = pdf.addPage(A4);
      y = A4[1] - MARGIN;
    }
    if (text) page.drawText(text, { x: MARGIN, y, size, font, color });
    y -= gap;
  };
  line(business, bold, 11, INK);
  y -= 28;
  for (const part of wrap(input.recipient?.trim() || '', regular, 11, width)) line(part, regular, 11);
  y -= 24;
  const date = clean(germanDate(input.date));
  page.drawText(date, { x: A4[0] - MARGIN - regular.widthOfTextAtSize(date, 10), y, size: 10, font: regular, color: MUTED });
  y -= 30;
  if (input.subject?.trim()) {
    for (const part of wrap(input.subject.trim(), bold, 11, width)) line(part, bold, 11);
    y -= 12;
  }
  for (const part of wrap(input.body.trim(), regular, 10.5, width)) line(part, regular, 10.5);
  return pdf.save({ useObjectStreams: false });
}
