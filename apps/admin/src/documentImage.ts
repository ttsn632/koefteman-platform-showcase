// Phone photos of receipts (browser only): a photo larger than the AI and the mail provider like is scaled down before
// the upload, so it stays readable and quick to send. PDFs, e-invoices and photos that already fit go up unchanged;
// the Worker decides the type by the bytes either way.
export const PHOTO_MAX_BYTES = 3.5 * 1024 * 1024;
export const PHOTO_MAX_EDGE = 3000;

export function fitPhoto(width: number, height: number) {
  const scale = Math.min(1, PHOTO_MAX_EDGE / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export async function preparePhoto(file: File): Promise<File> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size <= PHOTO_MAX_BYTES) return file;
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Das Foto konnte nicht gelesen werden.'));
      img.src = url;
    });
    const size = fitPhoto(image.naturalWidth, image.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = size.width; canvas.height = size.height;
    canvas.getContext('2d')!.drawImage(image, 0, 0, size.width, size.height);
    for (const quality of [0.85, 0.7, 0.55]) {
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (blob && blob.size <= PHOTO_MAX_BYTES) return new File([blob], file.name.replace(/\.[a-z0-9]+$/i, '') + '.jpg', { type: 'image/jpeg' });
    }
    return file;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Several photos attached at once in Usta's chat (docs/USTA_BELEGE.md "Mehrere Seiten"): the pages of one letter or
// receipt, in the order chosen, as one PDF (one JPEG per page, scanModel.ts buildPdf, at most PDF_MAX_BYTES; the
// quality drops step by step until it fits). Nothing leaves the device before the upload.
export const PAGE_MAX_EDGE = 2200;
const PAGE_QUALITIES = [0.82, 0.7, 0.55, 0.42];
export class PagesTooLargeError extends Error {}

async function pageCanvas(file: Blob): Promise<HTMLCanvasElement> {
  let source: CanvasImageSource, width: number, height: number, close = () => {};
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    source = bitmap; width = bitmap.width; height = bitmap.height; close = () => bitmap.close();
  } else {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('Das Foto konnte nicht gelesen werden.'));
        image.src = url;
      });
      source = img; width = img.naturalWidth; height = img.naturalHeight;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  const scale = Math.min(1, PAGE_MAX_EDGE / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  close();
  return canvas;
}

export async function photosPdf(files: readonly File[], name = 'Dokument'): Promise<File> {
  const { buildPdf, PDF_MAX_BYTES } = await import('./scanModel');
  const canvases = await Promise.all(files.map(pageCanvas));
  try {
    for (const quality of PAGE_QUALITIES) {
      const pages = await Promise.all(canvases.map(async canvas => {
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
        if (!blob) throw new Error('Die Seite konnte nicht gespeichert werden.');
        return { jpeg: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height };
      }));
      const pdf = buildPdf(pages, 'Usta');
      if (pdf.length <= PDF_MAX_BYTES) return new File([pdf as Uint8Array<ArrayBuffer>], `${name}.pdf`, { type: 'application/pdf' });
    }
    throw new PagesTooLargeError('Zu viele oder zu große Seiten für ein Dokument (höchstens 10 MB). Bitte in zwei Dokumente aufteilen.');
  } finally {
    for (const canvas of canvases) canvas.width = canvas.height = 0;
  }
}
