// Turns a chosen file into what the banner bucket stores and draws the crops (browser only). A JPEG, PNG or WebP of at
// most 5 MB is stored as it is; a larger one is scaled down to at most BANNER_SOURCE_MAX px on its long side. Each crop
// is drawn at its preset's size as WebP, or JPEG where the browser cannot write WebP; where a crop is zoomed out past
// the image, the uncovered area is filled with the banner's background.
import {
  BANNER_MAX_BYTES, BANNER_PRESETS, BANNER_STORED_TYPES, cropPixels, cropUncovered,
  type BannerBackground, type BannerImage, type BannerPreset, type Crop, type StoredBannerType,
} from './menuBanner';

export const BANNER_SOURCE_MAX = 3200;

// The image of a file or an address. Saved sources come from the public bucket, so they load with CORS and can be
// drawn into a canvas again.
export function loadBannerImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Das Bild konnte nicht gelesen werden.'));
    image.src = src;
  });
}

export async function encode(canvas: HTMLCanvasElement, types: StoredBannerType[]): Promise<BannerImage> {
  for (const type of types) {
    for (const quality of [0.9, 0.8, 0.65]) {
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, quality));
      // A browser that cannot write the type returns a PNG instead.
      if (blob && blob.type === type && blob.size <= BANNER_MAX_BYTES) return { blob, type };
      if (!blob || blob.type !== type || type === 'image/png') break;
    }
  }
  throw new Error('Das Bild ist auch verkleinert noch größer als 5 MB. Bitte eine kleinere Datei wählen.');
}

// The source to store: the file itself when it fits, else the image scaled down.
export async function prepareBannerSource(file: File, image: HTMLImageElement): Promise<BannerImage> {
  if (file.size <= BANNER_MAX_BYTES && (BANNER_STORED_TYPES as readonly string[]).includes(file.type)) return { blob: file, type: file.type as StoredBannerType };
  const scale = Math.min(1, BANNER_SOURCE_MAX / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return encode(canvas, ['image/webp', 'image/jpeg']);
}

// The background behind a zoomed-out crop: a solid colour, or the image scaled to cover the output and blurred (with the
// canvas filter, or where the browser has none by scaling a tiny copy up, which blurs it as well).
function fillBackground(context: CanvasRenderingContext2D, image: HTMLImageElement, background: BannerBackground, width: number, height: number) {
  if (background !== 'blur') { context.fillStyle = background; context.fillRect(0, 0, width, height); return; }
  const cover = Math.max(width / image.naturalWidth, height / image.naturalHeight) * 1.3;
  const w = image.naturalWidth * cover, h = image.naturalHeight * cover;
  let source: CanvasImageSource = image;
  if (typeof context.filter === 'string') context.filter = `blur(${Math.round(width / 64)}px)`;
  else {
    const small = document.createElement('canvas');
    small.width = 32; small.height = Math.max(1, Math.round((32 * image.naturalHeight) / image.naturalWidth));
    small.getContext('2d')!.drawImage(image, 0, 0, small.width, small.height);
    source = small;
  }
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, (width - w) / 2, (height - h) / 2, w, h);
  context.filter = 'none';
}

// One crop drawn at its preset's size.
export async function renderBannerCrop(image: HTMLImageElement, crop: Crop, preset: BannerPreset, background: BannerBackground): Promise<BannerImage> {
  const { width, height } = BANNER_PRESETS[preset];
  const { sx, sy, sw, sh, dx, dy, dw, dh } = cropPixels(image.naturalWidth, image.naturalHeight, crop, width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d')!;
  if (cropUncovered(crop)) fillBackground(context, image, background, width, height);
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, sx, sy, sw, sh, dx, dy, dw, dh);
  return encode(canvas, ['image/webp', 'image/jpeg']);
}
