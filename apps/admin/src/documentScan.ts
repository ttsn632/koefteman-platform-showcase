// The scanner's browser side (docs/BELEGE.md "Seiten scannen"): decode a photo, find and straighten the sheet, level its
// lines, make it readable and encode it as a JPEG page; at the end one PDF of all pages within the upload limit. Each
// page also has a recognition image (gray, large, crisp) for the text recognition on the device. The pixel work is in
// scanModel.ts (run in a Web Worker, scanWorker.ts, where the browser can) and sheetDetect.ts; everything stays on the
// device.
import { loadOpenCv, openCvNow } from './opencv';
import {
  DETECT_MAX_EDGE, JPEG_QUALITIES, PDF_MAX_BYTES, SOURCE_MAX_EDGE, buildPdf, defaultQuad, findSheet, fitWithin, insetQuad, isPaperOutline, pageImage, scaleQuad, toGray,
  type Enhancement, type PageJob, type Quad,
} from './scanModel';
import { detectSheet } from './sheetDetect';

// The photo of a page, at most SOURCE_MAX_EDGE on its long side, kept for editing the corners later.
export type ScanSource = { blob: Blob; url: string; width: number; height: number };
// A finished page: where the sheet is in the photo, quarter turns, how far its lines were levelled (degrees), look,
// and the result as JPEG.
export type ScanPage = { id: string; source: ScanSource; quad: Quad; detected: boolean; turns: number; skew: number; enhancement: Enhancement;
  output: Blob; url: string; width: number; height: number };
// Long edge of the copy OpenCV searches a still photo in (finer than the live preview's).
const STILL_DETECT_EDGE = 1000;

const canvasOf = (width: number, height: number) => {
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  return canvas;
};
const context = (canvas: HTMLCanvasElement) => canvas.getContext('2d', { willReadFrequently: true })!;
const encode = (canvas: HTMLCanvasElement, quality: number) => new Promise<Blob>((resolve, reject) =>
  canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Die Seite konnte nicht gespeichert werden.')), 'image/jpeg', quality));

// Decodes an image file upright (EXIF orientation applied).
async function decode(blob: Blob): Promise<{ image: CanvasImageSource; width: number; height: number; close: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
      return { image: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    } catch { /* fall back to an <img> */ }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Das Foto konnte nicht gelesen werden. Bitte als JPG oder PNG aufnehmen.'));
      image.src = url;
    });
    return { image: img, width: img.naturalWidth, height: img.naturalHeight, close: () => {} };
  } finally {
    URL.revokeObjectURL(url);
  }
}

// The sheet in a picture: OpenCV's detector when it is loaded (or loads within waitMs), else the simple one (the
// largest bright area). Corners in the picture's pixels, or null.
export async function findSheetIn(canvas: HTMLCanvasElement, waitMs = 4000): Promise<Quad | null> {
  // The module stays wrapped ({ cv }) until here: it is a thenable resolving to itself, so a promise that resolves with
  // it never settles (and keeps the main thread busy).
  const now = openCvNow();
  const loaded = now ? { cv: now } : await Promise.race([loadOpenCv().catch(() => null), new Promise<null>(r => setTimeout(() => r(null), waitMs))]);
  const cv = loaded?.cv ?? null;
  if (cv) {
    const small = fitWithin(canvas.width, canvas.height, STILL_DETECT_EDGE);
    const copy = canvasOf(small.width, small.height);
    context(copy).drawImage(canvas, 0, 0, small.width, small.height);
    try {
      const found = detectSheet(cv, context(copy).getImageData(0, 0, small.width, small.height));
      if (found) return scaleQuad(found.quad, canvas.width / small.width);
    } catch {
      // A detector failure is not a scan failure: the simple one below decides.
    } finally {
      copy.width = copy.height = 0;
    }
  }
  const small = fitWithin(canvas.width, canvas.height, DETECT_MAX_EDGE);
  const copy = canvasOf(small.width, small.height);
  context(copy).drawImage(canvas, 0, 0, small.width, small.height);
  const found = findSheet(toGray(context(copy).getImageData(0, 0, small.width, small.height).data, small.width, small.height), small.width, small.height);
  copy.width = copy.height = 0;
  return found ? scaleQuad(found, canvas.width / small.width) : null;
}

// Whether the sheet found in a picture is the paper (isPaperOutline), on a small gray copy.
function isPaperIn(canvas: HTMLCanvasElement, quad: Quad) {
  const small = fitWithin(canvas.width, canvas.height, DETECT_MAX_EDGE);
  const copy = canvasOf(small.width, small.height);
  context(copy).drawImage(canvas, 0, 0, small.width, small.height);
  const gray = toGray(context(copy).getImageData(0, 0, small.width, small.height).data, small.width, small.height);
  copy.width = copy.height = 0;
  return isPaperOutline(gray, small.width, small.height, scaleQuad(quad, small.width / canvas.width));
}

// A photo (scaled to SOURCE_MAX_EDGE, kept as the page's source) and where the sheet is in it. known: corners already
// found (the live preview), in the photo's own pixels before scaling; the photo itself is searched first. paperOnly
// (an upload nobody checks the corners of): a sheet found is kept only when it is the paper, else the whole picture.
export async function readPhoto(file: Blob, known?: Quad | null, paperOnly = false) {
  const decoded = await decode(file);
  try {
    const size = fitWithin(decoded.width, decoded.height, SOURCE_MAX_EDGE);
    const canvas = canvasOf(size.width, size.height);
    context(canvas).drawImage(decoded.image, 0, 0, size.width, size.height);
    const blob = await encode(canvas, 0.92);
    let found = await findSheetIn(canvas) ?? (known ? scaleQuad(known, size.width / decoded.width) : null);
    if (found && paperOnly && !isPaperIn(canvas, found)) found = null;
    canvas.width = canvas.height = 0;
    return {
      source: { blob, url: URL.createObjectURL(blob), width: size.width, height: size.height } as ScanSource,
      quad: found ? insetQuad(found, 0.006) : defaultQuad(size.width, size.height),
      detected: Boolean(found),
    };
  } finally {
    decoded.close();
  }
}

// The pixel work of one page image: in the scan worker, or here when the browser has no OffscreenCanvas in workers (or
// the worker failed).
type PageResult = { image: Blob; width: number; height: number; skew: number };
let worker: Worker | null | undefined;
let jobs = 0;
const waiting = new Map<number, { resolve: (r: PageResult) => void; reject: (e: Error) => void }>();
function scanWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = typeof OffscreenCanvas === 'function' && typeof Worker === 'function' ? new Worker(new URL('./scanWorker.ts', import.meta.url), { type: 'module' }) : null;
  } catch {
    worker = null;
  }
  if (worker) {
    worker.onmessage = (event: MessageEvent<PageResult & { id: number; error?: string }>) => {
      const job = waiting.get(event.data.id);
      waiting.delete(event.data.id);
      if (event.data.error) job?.reject(new Error(event.data.error)); else job?.resolve(event.data);
    };
    worker.onerror = () => {
      worker?.terminate();
      worker = null;
      for (const job of waiting.values()) job.reject(new Error('scan worker failed'));
      waiting.clear();
    };
  }
  return worker;
}
async function runPageJob(photo: Blob, job: PageJob): Promise<PageResult> {
  const w = scanWorker();
  if (w) {
    try {
      return await new Promise<PageResult>((resolve, reject) => { const id = ++jobs; waiting.set(id, { resolve, reject }); w.postMessage({ id, photo, job }); });
    } catch {
      // The worker could not do it (e.g. no 2D context there): the main thread does.
    }
  }
  const decoded = await decode(photo);
  const canvas = canvasOf(decoded.width, decoded.height);
  context(canvas).drawImage(decoded.image, 0, 0);
  decoded.close();
  const page = pageImage(context(canvas).getImageData(0, 0, canvas.width, canvas.height), job);
  canvas.width = page.width; canvas.height = page.height;
  context(canvas).putImageData(new ImageData(page.rgba as Uint8ClampedArray<ArrayBuffer>, page.width, page.height), 0, 0);
  const image = await encode(canvas, page.quality);
  canvas.width = canvas.height = 0;
  return { image, width: page.width, height: page.height, skew: page.skew };
}

// The page from its photo: cut out along the quad, straightened, levelled, turned, enhanced, encoded.
export async function renderPage(source: ScanSource, quad: Quad, turns: number, enhancement: Enhancement) {
  const page = await runPageJob(source.blob, { kind: 'page', quad, turns, enhancement });
  return { output: page.image, url: URL.createObjectURL(page.image), width: page.width, height: page.height, skew: page.skew };
}

// The recognition image of a page (JPEG): from the photo at recognition size (OCR_MIN_EDGE..OCR_MAX_EDGE), levelled
// like the page, gray with the paper evenly white, sharpened.
export async function ocrImage(page: Pick<ScanPage, 'source' | 'quad' | 'turns'> & { skew?: number }): Promise<Blob> {
  return (await runPageJob(page.source.blob, { kind: 'ocr', quad: page.quad, turns: page.turns, skew: page.skew })).image;
}

// An uploaded photo prepared for recognition the same way (not a scan): the sheet straightened when it is plainly the
// paper, else the whole picture; levelled, gray, even paper, sharpened.
export async function ocrImageOfPhoto(photo: Blob): Promise<Blob> {
  const { source, quad } = await readPhoto(photo, null, true);
  try {
    return await ocrImage({ source, quad, turns: 0 });
  } finally {
    URL.revokeObjectURL(source.url);
  }
}

// A rendered PDF page prepared for recognition: flat already, so the whole page; levelled, gray, even paper, sharpened.
export async function ocrImageOfPage(page: HTMLCanvasElement): Promise<Blob> {
  const blob = await encode(page, 0.95);
  return (await runPageJob(blob, { kind: 'ocr', quad: defaultQuad(page.width, page.height), turns: 0 })).image;
}

async function reencode(page: Pick<ScanPage, 'output'>, quality: number) {
  const decoded = await decode(page.output);
  try {
    const canvas = canvasOf(decoded.width, decoded.height);
    context(canvas).drawImage(decoded.image, 0, 0);
    const blob = await encode(canvas, quality);
    canvas.width = canvas.height = 0;
    return blob;
  } finally {
    decoded.close();
  }
}

export class ScanTooLargeError extends Error {}

// One PDF of the pages in their order; lower JPEG quality until it fits the upload limit.
export async function scanPdf(pages: ReadonlyArray<Pick<ScanPage, 'output' | 'width' | 'height'>>): Promise<Blob> {
  let blobs = pages.map(p => p.output);
  for (const quality of JPEG_QUALITIES.slice(1)) {
    if (blobs.reduce((sum, b) => sum + b.size, 0) + 4096 * pages.length <= PDF_MAX_BYTES) break;
    blobs = await Promise.all(pages.map(p => reencode(p, quality)));
  }
  const pdf = buildPdf(await Promise.all(blobs.map(async (blob, i) => ({ jpeg: new Uint8Array(await blob.arrayBuffer()), width: pages[i].width, height: pages[i].height }))));
  if (pdf.length > PDF_MAX_BYTES) throw new ScanTooLargeError('Zu viele Seiten für ein Dokument (höchstens 10 MB). Bitte in zwei Dokumente aufteilen.');
  return new Blob([pdf as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });
}
