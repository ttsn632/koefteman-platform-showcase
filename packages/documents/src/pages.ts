// The pages of a stored PDF for readers that work page by page or on images (docs/BELEGE.md "Text erkennen"):
// * scanPageImages: a scan (the admin's scanner, most scanning apps) is one JPEG per page. Its page images go to the
//   reader as they are, so the AI reads the straightened, cleaned page at full resolution rather than a rendering.
// Only the page tree and the image streams are read; nothing in the PDF runs. A PDF that cannot be read (damaged,
// encrypted) gives null and the caller sends the file as it is.
import { PDFDict, PDFDocument, PDFArray, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib';

export type PageImage = { jpeg: Uint8Array; width: number; height: number };

// A page image this small is not a scanned page (a logo, a stamp).
const MIN_SCAN_EDGE = 600;

// The PDF and its page count; null when it cannot be read (pdf-lib parses leniently and may fail only at the page tree).
async function open(bytes: Uint8Array) {
  try {
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
    const pageCount = pdf.getPageCount();
    return pageCount ? { pdf, pageCount } : null;
  } catch {
    return null;
  }
}

// The page count of a PDF; null when it cannot be read.
export async function pdfPageCount(bytes: Uint8Array): Promise<number | null> {
  return (await open(bytes))?.pageCount ?? null;
}

// The JPEG of every page when each page is exactly one JPEG image of scan size; null otherwise (a PDF with text, a
// page with several images or another image format) or when the PDF has more than maxPages pages.
export async function scanPageImages(bytes: Uint8Array, maxPages: number): Promise<PageImage[] | null> {
  const opened = await open(bytes);
  if (!opened || opened.pageCount > maxPages) return null;
  try {
    return pageImages(opened.pdf);
  } catch {
    return null;
  }
}

function pageImages(pdf: PDFDocument): PageImage[] | null {
  const images: PageImage[] = [];
  for (const page of pdf.getPages()) {
    const xobjects = page.node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);
    const streams = (xobjects?.entries() ?? []).map(([, ref]) => pdf.context.lookup(ref));
    if (streams.length !== 1 || !(streams[0] instanceof PDFRawStream)) return null;
    const { dict, contents } = streams[0];
    const filter = dict.lookup(PDFName.of('Filter'));
    const filters = filter instanceof PDFArray ? filter.asArray() : [filter];
    if (dict.lookup(PDFName.of('Subtype')) !== PDFName.of('Image') || filters.length !== 1 || filters[0] !== PDFName.of('DCTDecode')) return null;
    const width = dict.lookupMaybe(PDFName.of('Width'), PDFNumber)?.asNumber() ?? 0;
    const height = dict.lookupMaybe(PDFName.of('Height'), PDFNumber)?.asNumber() ?? 0;
    // The bytes must be a JPEG (start of image marker).
    if (Math.max(width, height) < MIN_SCAN_EDGE || contents[0] !== 0xff || contents[1] !== 0xd8) return null;
    images.push({ jpeg: contents, width, height });
  }
  return images;
}
