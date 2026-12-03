// Text recognition on the device (docs/BELEGE.md "Text erkennen"): right after an upload or a scan, the admin reads the
// text of a PDF or photo in the browser, so the document is searchable and a later filing assistant knows what it says.
// Nothing leaves the device for this: Tesseract (German model) and pdf.js run in Web Workers and are served by the admin
// itself under /ocr/ (vite.config.ts), never from a CDN. A PDF's own text layer is used where it has one; pages without
// text are rendered and recognized. Every image is prepared first like a scanned page (lines levelled, gray with even
// paper, sharpened, large enough for small print; a photo's sheet straightened when it is plainly the paper, a rendered
// page kept whole), which is what makes the recognition readable on phone photos. Sensitive letters are never passed here (the caller checks).
import type { Worker as TesseractWorker } from 'tesseract.js';
import { detectLanguage } from '@koefteman/documents/language';
import { ocrImageOfPage, ocrImageOfPhoto } from './documentScan';
import { joinPageTexts } from './scanModel';

export const OCR_BASE = '/ocr/';
// A page with less text than this in its text layer is a scan: recognize its image instead.
const TEXT_LAYER_MIN_CHARS = 25;
// Pages of an uploaded PDF that are read; the rest of a very long PDF is not read, and the document shows that its text
// covers only the first pages.
export const MAX_OCR_PAGES = 30;
// Pages of a document as stored (text_pages).
const MAX_PAGES = 500;
// Long edge of a PDF page rendered for recognition (about 240 dpi on A4).
const RENDER_EDGE = 2000;

// pages: the number of pages of the document; the text may cover only the first of them. language: the text's main
// language (ISO 639-1) when it is clear; engine: the reader, stored with the text for a later knowledge store.
export type RecognizedText = { text: string; pages: number; method: 'device_ocr' | 'pdf_text'; language?: string; engine?: string };
export const TESSERACT_ENGINE = 'tesseract:deu';
export type Progress = (done: number, total: number) => void;

let tesseract: Promise<TesseractWorker> | null = null;
function worker() {
  tesseract ??= import('tesseract.js').then(async ({ createWorker, OEM }) => {
    const created = await createWorker('deu', OEM.LSTM_ONLY, {
      workerPath: `${OCR_BASE}worker.min.js`, corePath: `${OCR_BASE}core`, langPath: `${OCR_BASE}lang`, workerBlobURL: false,
    });
    // Columns of amounts keep their spacing; the prepared images are about 300 dpi.
    await created.setParameters({ preserve_interword_spaces: '1', user_defined_dpi: '300' });
    return created;
  }).catch(error => { tesseract = null; throw error; });
  return tesseract;
}

// One page image as it is (a scan's prepared recognition image); the recognitions queue up in the one worker.
export async function recognizeImage(image: HTMLCanvasElement | Blob): Promise<string> {
  const { data } = await (await worker()).recognize(image);
  return data.text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// A photo or rendered PDF page that is not prepared yet: prepared like a scan first, then recognized; one that cannot be
// prepared here is recognized as it is.
export async function recognizePhoto(image: HTMLCanvasElement | Blob): Promise<string> {
  const prepared = await (image instanceof Blob ? ocrImageOfPhoto(image) : ocrImageOfPage(image)).catch(() => null);
  return recognizeImage(prepared ?? image);
}

async function pdfPages(bytes: ArrayBuffer, onProgress?: Progress) {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = `${OCR_BASE}pdf/pdf.worker.min.mjs`;
  // The PDF is only read (pdf.js runs no PDF scripts outside its viewer). Decoders, fonts and CMaps come from the admin.
  const task = pdfjs.getDocument({ data: bytes, wasmUrl: `${OCR_BASE}pdf/wasm/`, standardFontDataUrl: `${OCR_BASE}pdf/standard_fonts/`,
    cMapUrl: `${OCR_BASE}pdf/cmaps/`, cMapPacked: true });
  try {
    const pdf = await task.promise;
    const total = Math.min(pdf.numPages, MAX_OCR_PAGES);
    const texts: string[] = [];
    let recognized = false;
    for (let n = 1; n <= total; n++) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      let text = content.items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '').join('').replace(/[ \t]+\n/g, '\n').trim();
      if (text.replace(/\s/g, '').length < TEXT_LAYER_MIN_CHARS) {
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: RENDER_EDGE / Math.max(base.width, base.height) });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(viewport.width); canvas.height = Math.round(viewport.height);
        await page.render({ canvas, viewport, background: '#ffffff' }).promise;
        text = await recognizePhoto(canvas);
        canvas.width = canvas.height = 0;
        recognized = true;
      }
      texts.push(text);
      page.cleanup();
      onProgress?.(n, total);
    }
    return { texts, recognized, pages: pdf.numPages };
  } finally {
    await task.destroy();
  }
}

// The text of a PDF or photo, page by page.
export async function recognizeFile(file: Blob, mimeType: string, onProgress?: Progress): Promise<RecognizedText> {
  if (mimeType === 'application/pdf') {
    const { texts, recognized, pages } = await pdfPages(await file.arrayBuffer(), onProgress);
    const text = joinPageTexts(texts);
    return { text, pages: Math.min(Math.max(1, pages), MAX_PAGES), method: recognized ? 'device_ocr' : 'pdf_text', language: detectLanguage(text),
      engine: recognized ? TESSERACT_ENGINE : 'pdf_text' };
  }
  onProgress?.(0, 1);
  const text = await recognizePhoto(file);
  onProgress?.(1, 1);
  return { text, pages: 1, method: 'device_ocr', language: detectLanguage(text), engine: TESSERACT_ENGINE };
}

// Whether the device can recognize text at all (Web Workers and WebAssembly).
export const ocrSupported = () => typeof Worker !== 'undefined' && typeof WebAssembly === 'object';
// Which uploads the device reads: PDFs and photos, not e-invoices (their data is structured already).
export const recognizable = (mimeType: string) => mimeType === 'application/pdf' || /^image\/(jpeg|png|webp)$/.test(mimeType);
