// Turns a taken or chosen photo into what the product-images bucket stores, and draws a product's crops (browser only).
// The photo is stored at most PHOTO_MAX_EDGE px on its long side (a phone photo of 4000 px is scaled down), as it is
// when it already fits and is a JPEG, PNG or WebP of at most 5 MB; the library copy at THUMB_MAX_EDGE px. Each crop is
// drawn at its preset's size, the 4:3 crop once more at row size (SMALL_SIZE). Everything is WebP, or JPEG where the browser cannot write WebP. Browsers apply the
// photo's EXIF orientation when they draw it, so a portrait phone photo stays upright.
import { encode, loadBannerImage } from './menuBannerImage';
import { cropPixels } from './menuBanner';
import { PHOTO_MAX_BYTES, PHOTO_MAX_EDGE, PHOTO_PRESETS, PHOTO_STORED_TYPES, SMALL_SIZE, THUMB_MAX_EDGE, defaultPhotoCrops, photoFileProblem, scaledSize,
  type Crop, type NewPhoto, type PhotoCrops, type PhotoDraft, type PhotoFile, type PhotoImages, type StoredPhotoType } from './productImage';

export const loadPhoto = loadBannerImage;

function draw(image: HTMLImageElement | HTMLCanvasElement, width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d')!;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, width, height);
  return canvas;
}
const sizeOf = (image: HTMLImageElement | HTMLCanvasElement) =>
  image instanceof HTMLImageElement ? { width: image.naturalWidth, height: image.naturalHeight } : { width: image.width, height: image.height };

// A taken or chosen photo (image loaded from file) ready for the library.
export async function preparePhoto(file: Blob, image: HTMLImageElement | HTMLCanvasElement): Promise<NewPhoto> {
  const natural = sizeOf(image), size = scaledSize(natural.width, natural.height, PHOTO_MAX_EDGE);
  const keep = image instanceof HTMLImageElement && size.width === natural.width && file.size <= PHOTO_MAX_BYTES
    && (PHOTO_STORED_TYPES as readonly string[]).includes(file.type);
  const photo: PhotoFile = keep ? { blob: file, type: file.type as StoredPhotoType } : await encode(draw(image, size.width, size.height), ['image/webp', 'image/jpeg']);
  const small = scaledSize(natural.width, natural.height, THUMB_MAX_EDGE);
  const thumb = await encode(draw(image, small.width, small.height), ['image/webp', 'image/jpeg']);
  return { photo, thumb, width: size.width, height: size.height };
}

// The files of a product's photo: each crop at its preset's size, and the 4:3 crop once more at row size.
export async function renderPhotoCrops(image: HTMLImageElement, crops: PhotoCrops): Promise<PhotoImages> {
  const [wide, square, small] = await Promise.all([renderPhotoCrop(image, crops.wide, PHOTO_PRESETS.wide),
    renderPhotoCrop(image, crops.square, PHOTO_PRESETS.square), renderPhotoCrop(image, crops.wide, SMALL_SIZE)]);
  return { wide, square, small };
}

// One crop of the photo drawn at width x height.
export async function renderPhotoCrop(image: HTMLImageElement, crop: Crop, { width, height }: { width: number; height: number }): Promise<PhotoFile> {
  const { sx, sy, sw, sh, dx, dy, dw, dh } = cropPixels(image.naturalWidth, image.naturalHeight, crop, width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d')!;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, sx, sy, sw, sh, dx, dy, dw, dh);
  return encode(canvas, ['image/webp', 'image/jpeg']);
}

// A chosen file as a new photo with the largest centred crops, ready for saveProductImage: the option images of
// Sortiment → Extras & Optionen (docs/OPTION_RULES.md), which are set without the crop editor. A square image on white
// (as the option images are made) keeps all of it in the square crop.
export async function photoDraftFromFile(file: File): Promise<Extract<PhotoDraft, { kind: 'set' }>> {
  const issue = photoFileProblem(file);
  if (issue) throw new Error(issue);
  const src = URL.createObjectURL(file);
  try {
    const image = await loadPhoto(src);
    const media = await preparePhoto(file, image);
    const crops = defaultPhotoCrops(image.naturalWidth, image.naturalHeight);
    return { kind: 'set', media, crops, images: await renderPhotoCrops(image, crops) };
  } finally { URL.revokeObjectURL(src); }
}
