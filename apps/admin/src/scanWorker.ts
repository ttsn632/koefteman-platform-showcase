// The scanner's pixel work off the main thread (documentScan.ts), so the live camera and the page stay smooth while a
// page is straightened, levelled and made readable: a photo (JPEG) and a job in, the page image (JPEG) out.
import { pageImage, type PageJob } from './scanModel';

type Request = { id: number; photo: Blob; job: PageJob };

self.onmessage = async (event: MessageEvent<Request>) => {
  const { id, photo, job } = event.data;
  try {
    const bitmap = await createImageBitmap(photo);
    const source = new OffscreenCanvas(bitmap.width, bitmap.height);
    const sourceContext = source.getContext('2d', { willReadFrequently: true })!;
    sourceContext.drawImage(bitmap, 0, 0);
    bitmap.close();
    const page = pageImage(sourceContext.getImageData(0, 0, source.width, source.height), job);
    source.width = source.height = 0;
    const out = new OffscreenCanvas(page.width, page.height);
    out.getContext('2d')!.putImageData(new ImageData(page.rgba as Uint8ClampedArray<ArrayBuffer>, page.width, page.height), 0, 0);
    const image = await out.convertToBlob({ type: 'image/jpeg', quality: page.quality });
    self.postMessage({ id, image, width: page.width, height: page.height, skew: page.skew });
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
