// Turns a chosen file into the PNG set the icon bucket stores (browser only): 32 (tab), 180 (apple-touch-icon),
// 192 and 512 (manifest). An SVG is drawn as an image (scripts in it never run there), so only PNGs are stored. The
// 180 file gets a white background because iOS fills transparent parts of a home-screen icon black.
import { svgSize } from './logoImage';
import { ICON_SIZES, type IconSize } from './tenantIcon';

// A raster image this small would look blurry on the home screen (180 px) and in the manifest (192 px).
export const ICON_MIN_SOURCE = 180;

// Why an image of this size cannot become the icon, or null. A difference of 2 % between width and height counts as
// square (cropping or export rounding); the drawing then stretches it by that much at most.
export function iconSizeProblem(width: number, height: number, vector: boolean): string | null {
  if (!width || !height) return 'Das Bild hat keine Größe (bei SVG fehlen width/height oder viewBox).';
  if (Math.abs(width - height) > Math.max(width, height) * 0.02) return `Das Icon muss quadratisch sein (dieses Bild ist ${Math.round(width)} × ${Math.round(height)} px).`;
  if (!vector && Math.min(width, height) < ICON_MIN_SOURCE) return `Das Icon ist zu klein (${width} × ${height} px). Bitte mindestens ${ICON_MIN_SOURCE} × ${ICON_MIN_SOURCE} px wählen.`;
  return null;
}

function loadImage(url: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Das Bild konnte nicht gelesen werden.'));
    image.src = url;
  });
}

function canvas(size: number) {
  const element = document.createElement('canvas');
  element.width = element.height = size;
  const context = element.getContext('2d')!;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  return { element, context };
}

// Draws the image at size x size. A large raster image is halved step by step first, so the 32 px tab icon stays crisp
// instead of aliased.
function draw(image: HTMLImageElement, width: number, size: number, vector: boolean, background: string | null) {
  let source: CanvasImageSource = image, current = vector ? size : width;
  while (!vector && current / 2 >= size) {
    current = Math.round(current / 2);
    const step = canvas(current);
    step.context.drawImage(source, 0, 0, current, current);
    source = step.element;
  }
  const out = canvas(size);
  if (background) { out.context.fillStyle = background; out.context.fillRect(0, 0, size, size); }
  out.context.drawImage(source, 0, 0, size, size);
  return new Promise<Blob>((resolve, reject) => out.element.toBlob(blob => (blob ? resolve(blob) : reject(new Error('Das Bild konnte nicht umgewandelt werden.'))), 'image/png'));
}

export async function prepareIconImages(file: File): Promise<Record<IconSize, Blob>> {
  const vector = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
  const text = vector ? await file.text() : null;
  const url = URL.createObjectURL(text !== null ? new Blob([text], { type: 'image/svg+xml' }) : file);
  try {
    const image = await loadImage(url);
    const declared = text !== null ? svgSize(text) : null;
    const width = declared?.width ?? image.naturalWidth, height = declared?.height ?? image.naturalHeight;
    const problem = iconSizeProblem(width, height, vector);
    if (problem) throw new Error(problem);
    const entries = await Promise.all(ICON_SIZES.map(async size => [size, await draw(image, image.naturalWidth || width, size, vector, size === 180 ? '#ffffff' : null)] as const));
    return Object.fromEntries(entries) as Record<IconSize, Blob>;
  } finally {
    URL.revokeObjectURL(url);
  }
}
