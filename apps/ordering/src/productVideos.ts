// Product videos in the shop (docs/PRODUKTVIDEOS.md, migration 202611011401). A product with a video from the
// restaurant's media library names it and its poster image (a still frame) in the public Storage bucket product-videos.
// The product or menu card shows a play badge on its image; the product window shows the photo with the video as a small
// preview below it (without a photo: the poster with a play button) and plays the video only when the guest taps it:
// muted, inline, never on its own (no autoplay), and without looping for guests who ask for reduced motion. Without a
// video nothing changes.
export const PRODUCT_VIDEO_BUCKET = 'product-videos';
// The video columns the shop reads from products (granted to guests like the name and the price).
export const PRODUCT_VIDEO_COLUMNS = 'video_path, video_poster_path';
export type ProductVideoColumns = { video_path?: string | null; video_poster_path?: string | null };
export type ProductVideo = { src: string; poster: string };

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
// The object names (<tenant>/<uuid>.<mp4|webm|mov>, <tenant>/<uuid>-poster.<jpg|webp>); anything else is not shown.
const VIDEO_OBJECT = new RegExp(`^${UUID}/${UUID}\\.(mp4|webm|mov)$`);
const POSTER_OBJECT = new RegExp(`^${UUID}/${UUID}-poster\\.(jpg|webp)$`);

// The addresses of a product's video, or null without one (or without a Storage client, or with a malformed name).
export function productVideo(product: ProductVideoColumns | null | undefined, publicUrl?: (path: string) => string): ProductVideo | null {
  const src = product?.video_path, poster = product?.video_poster_path;
  return publicUrl && typeof src === 'string' && VIDEO_OBJECT.test(src) && typeof poster === 'string' && POSTER_OBJECT.test(poster)
    ? { src: publicUrl(src), poster: publicUrl(poster) } : null;
}
// Turns object names of the bucket into public addresses, when the client has Storage.
type StorageClient = { storage?: { from(bucket: string): { getPublicUrl(path: string): { data: { publicUrl: string } } } } } | null;
export function videoAddresses(supabase: StorageClient): ((path: string) => string) | undefined {
  const storage = supabase?.storage;
  return storage ? path => storage.from(PRODUCT_VIDEO_BUCKET).getPublicUrl(path).data.publicUrl : undefined;
}
// Whether the guest asked for reduced motion (then a started video plays once instead of looping).
export const prefersReducedMotion = () => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
