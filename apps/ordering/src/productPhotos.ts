// Product photos in the shop (docs/PRODUKTFOTOS.md, migration 202610311301). A product with a photo from the
// restaurant's media library has its crops in the public Storage bucket product-images: the 4:3 crop (1200 x 900) and
// a small copy of it (480 x 360). The product card loads the small copy (the large one only on screens that need it,
// via srcset), the product dialog the large one; both lazily where they are off screen. Without a photo the shop shows
// the product's image URL, else a neutral slot with the shop's logo.
import { squareImagePath } from '@koefteman/orders/options';
export const PRODUCT_PHOTO_BUCKET = 'product-images';
// The photo columns the shop reads from products (granted to guests like the name and the price).
export const PRODUCT_PHOTO_COLUMNS = 'image_wide_path, image_small_path';
export type ProductPhotoColumns = { image_wide_path?: string | null; image_small_path?: string | null };
export type ProductPhoto = { wide: string; small: string };
export const WIDE_SIZE = { width: 1200, height: 900 } as const;
export const SMALL_SIZE = { width: 480, height: 360 } as const;
// A phone (shop-v2.css, the phone block): there the menus stand as tiles (OrderingApp.tsx, MenuTiles) with their
// banner's card crop. WIDE_MEDIA is the rest.
export const ROW_MEDIA = '(max-width: 639px)';
export const WIDE_MEDIA = '(min-width: 640px)';
// How wide the image is shown (shop-v2.css): the product card half the screen on a phone (2 columns), a third on a
// tablet, a quarter on a tablet held across, 290 px on a desktop (3 columns next to the cart); the product window at
// most 640 px.
export const CARD_SIZES = '(max-width: 639px) 50vw, (max-width: 899px) 34vw, (max-width: 1199px) 25vw, 290px';
export const DIALOG_SIZES = '(min-width: 640px) 640px, 100vw';

// A crop's object name (<tenant>/<uuid>-wide|small.<ext>); anything else is not shown.
const PHOTO_OBJECT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-(wide|small)\.(jpg|png|webp)$/;
const ok = (path: unknown, kind: string): path is string => typeof path === 'string' && PHOTO_OBJECT.test(path) && path.includes(`-${kind}.`);

// The addresses of a product's photo, or null without one (or without a Storage client, or with a malformed name).
export function productPhoto(product: ProductPhotoColumns | null | undefined, publicUrl?: (path: string) => string): ProductPhoto | null {
  return publicUrl && ok(product?.image_wide_path, 'wide') && ok(product?.image_small_path, 'small')
    ? { wide: publicUrl(product.image_wide_path), small: publicUrl(product.image_small_path) } : null;
}
// Turns object names of the bucket into public addresses, when the client has Storage.
type StorageClient = { storage?: { from(bucket: string): { getPublicUrl(path: string): { data: { publicUrl: string } } } } } | null;
export function photoAddresses(supabase: StorageClient): ((path: string) => string) | undefined {
  const storage = supabase?.storage;
  return storage ? path => storage.from(PRODUCT_PHOTO_BUCKET).getPublicUrl(path).data.publicUrl : undefined;
}
// Both sizes for srcset: the browser picks the small copy for the card and the large crop for the dialog.
export const photoSrcSet = (photo: ProductPhoto) => `${photo.small} ${SMALL_SIZE.width}w, ${photo.wide} ${WIDE_SIZE.width}w`;
// A choice in an option list or menu slot that stands for a product (linkedProductId), and an upsell suggestion, show
// that product's photo (the small crop) like its card does: the photo first, else the image URL the config or suggestion
// carries (products.image_url), which a product whose picture comes from the media library does not have.
export const linkedImage = (imageUrl: string | null | undefined, productId: string | null | undefined, photoOf: (productId: string) => ProductPhoto | null) =>
  (productId ? photoOf(productId)?.small : null) ?? imageUrl ?? null;
// An option whose product has a photo carries its square crop in the config (imagePath, migration
// 202611281201_option_item_images.sql, docs/OPTION_RULES.md "Bilder der Optionen"): it comes first, also for a product
// that is only an option and therefore not in the shop's product list.
type PhotoChoices<T> = { items: readonly (T & { imageUrl?: string | null; linkedProductId?: string | null; imagePath?: string | null })[] };
export const squareImage = (path: string | null | undefined, publicUrl?: (path: string) => string) => {
  const square = squareImagePath(path);
  return publicUrl && square ? publicUrl(square) : null;
};
export function withProductPhotos<T, C extends PhotoChoices<T>>(config: C, photoOf: (productId: string) => ProductPhoto | null, publicUrl?: (path: string) => string): C {
  return { ...config, items: config.items.map(item => ({ ...item,
    imageUrl: squareImage(item.imagePath, publicUrl) ?? linkedImage(item.imageUrl, item.linkedProductId, photoOf) })) };
}
