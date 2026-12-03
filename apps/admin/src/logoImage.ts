// Turns a chosen file into what the logo bucket stores (browser only). An SVG is drawn as an image (scripts in it never
// run there) and saved as PNG, so the bucket never serves a script-capable file. A raster file that fits 512 KB stays
// as it is; a larger one is scaled down to at most LOGO_MAX_WIDTH x LOGO_MAX_HEIGHT and saved as WebP.
import { isSvg, LOGO_MAX_BYTES, LOGO_STORED_TYPES, type StoredLogoType } from './tenantLogo';

// Rendered at most 64 px high, so 512 px keeps it sharp on every screen with room to spare.
export const LOGO_MAX_WIDTH = 1600;
export const LOGO_MAX_HEIGHT = 512;

// Width and height an SVG declares (width/height or viewBox), for SVGs the browser reports without a size.
export function svgSize(text: string): { width: number; height: number } | null {
  const root = text.match(/<svg\b[^>]*>/i)?.[0];
  if (!root) return null;
  const attr = (name: string) => root.match(new RegExp(`\\s${name}\\s*=\\s*["']([^"']+)["']`, 'i'))?.[1];
  const number = (value?: string) => (value && /^\s*[\d.]+\s*(px)?\s*$/.test(value) ? parseFloat(value) : NaN);
  const width = number(attr('width')), height = number(attr('height'));
  if (width > 0 && height > 0) return { width, height };
  const box = attr('viewBox')?.trim().split(/[\s,]+/).map(Number);
  if (box && box.length === 4 && box[2] > 0 && box[3] > 0) return { width: box[2], height: box[3] };
  return null;
}

// Fits width x height into the maximum box, keeping the aspect ratio; scales SVGs up to it, raster images only down.
export function fitLogo(width: number, height: number, allowUpscale: boolean) {
  const scale = Math.min(LOGO_MAX_WIDTH / width, LOGO_MAX_HEIGHT / height, allowUpscale ? Infinity : 1);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function loadImage(url: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Das Bild konnte nicht gelesen werden.'));
    image.src = url;
  });
}

async function draw(image: HTMLImageElement, size: { width: number; height: number }, type: StoredLogoType) {
  const canvas = document.createElement('canvas');
  canvas.width = size.width; canvas.height = size.height;
  canvas.getContext('2d')!.drawImage(image, 0, 0, size.width, size.height);
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, 0.9));
  if (!blob) throw new Error('Das Bild konnte nicht umgewandelt werden.');
  return blob;
}

export async function prepareLogoImage(file: File): Promise<{ image: Blob; type: StoredLogoType }> {
  const svg = isSvg(file);
  if (!svg && file.size <= LOGO_MAX_BYTES && (LOGO_STORED_TYPES as readonly string[]).includes(file.type)) return { image: file, type: file.type as StoredLogoType };
  const source = svg ? new Blob([await file.text()], { type: 'image/svg+xml' }) : file;
  const url = URL.createObjectURL(source);
  try {
    const image = await loadImage(url);
    const declared = svg ? svgSize(await file.text()) : null;
    const width = image.naturalWidth || declared?.width || 0, height = image.naturalHeight || declared?.height || 0;
    if (!width || !height) throw new Error('Das SVG hat keine Größe (width/height oder viewBox fehlt).');
    const size = fitLogo(declared?.width ?? width, declared?.height ?? height, svg);
    for (const type of (svg ? ['image/png', 'image/webp'] : ['image/webp', 'image/png']) as StoredLogoType[]) {
      const output = await draw(image, size, type);
      if (output.size <= LOGO_MAX_BYTES) return { image: output, type };
    }
    throw new Error('Das Logo ist auch verkleinert noch größer als 512 KB. Bitte eine kleinere Datei wählen.');
  } finally {
    URL.revokeObjectURL(url);
  }
}
