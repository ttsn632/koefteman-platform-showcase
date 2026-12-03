// Turns a recorded or chosen video into what the product-videos bucket stores (browser only): the file stays as it was
// recorded (no transcoding), the browser reads its length and size, and a still frame (about a third into the video, at
// most one second in) becomes its poster image, at most POSTER_MAX_EDGE px on its long side, WebP or JPEG.
import { encode } from './menuBannerImage';
import { scaledSize } from './productImage';
import { POSTER_MAX_EDGE, durationMs, videoDurationProblem, videoFileProblem, videoTypeOf, type NewVideo } from './productVideo';

const UNREADABLE = 'Dieses Video kann der Browser nicht lesen. Bitte als MP4 aufnehmen oder hochladen (am iPhone: Einstellungen → Kamera → Formate → „Maximale Kompatibilität“).';

// Resolves on the first of the events, rejects on an error or after the timeout.
function next(video: HTMLVideoElement, events: string[], timeoutMs = 20000) {
  return new Promise<void>((resolve, reject) => {
    const done = (ok: boolean) => () => { clearTimeout(timer); events.forEach(e => video.removeEventListener(e, onOk)); video.removeEventListener('error', onError); ok ? resolve() : reject(new Error(UNREADABLE)); };
    const onOk = done(true), onError = done(false);
    const timer = setTimeout(onError, timeoutMs);
    events.forEach(e => video.addEventListener(e, onOk));
    video.addEventListener('error', onError);
  });
}

export async function prepareVideo(file: File): Promise<NewVideo> {
  const problem = videoFileProblem(file), type = videoTypeOf(file);
  if (problem || !type) throw new Error(problem ?? UNREADABLE);
  const src = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.preload = 'auto';
  try {
    const loaded = next(video, ['loadedmetadata']);
    video.src = src;
    await loaded;
    let seconds = video.duration;
    // Recordings without a length in their header (some WebM) report Infinity until the end has been read.
    if (seconds === Infinity) {
      const found = next(video, ['durationchange', 'seeked']);
      video.currentTime = 1e7;
      await found;
      seconds = video.duration;
    }
    const tooLong = videoDurationProblem(seconds);
    if (tooLong) throw new Error(tooLong);
    const seeked = next(video, ['seeked']);
    video.currentTime = Math.min(1, seconds / 3);
    await seeked;
    if (video.readyState < 2) await next(video, ['loadeddata', 'canplay']);
    const width = video.videoWidth, height = video.videoHeight;
    if (!width || !height) throw new Error(UNREADABLE);
    const size = scaledSize(width, height, POSTER_MAX_EDGE);
    const canvas = document.createElement('canvas');
    canvas.width = size.width; canvas.height = size.height;
    const context = canvas.getContext('2d')!;
    context.imageSmoothingQuality = 'high';
    context.drawImage(video, 0, 0, size.width, size.height);
    const poster = await encode(canvas, ['image/webp', 'image/jpeg']);
    if (poster.type !== 'image/webp' && poster.type !== 'image/jpeg') throw new Error(UNREADABLE);
    return { video: { blob: file, type }, poster, width, height, durationMs: durationMs(seconds) };
  } finally {
    video.removeAttribute('src'); video.load();
    URL.revokeObjectURL(src);
  }
}
