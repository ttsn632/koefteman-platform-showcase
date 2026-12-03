// OpenCV.js for the scanner's sheet detection (src/sheetDetect.ts), loaded only when the scanner opens and served by
// the admin itself under /scan/ (vite.config.ts), never from a CDN. About 11 MB (compressed in transit), cached by the
// browser after the first scan. Without it (old device, blocked) the scanner falls back to its simpler detector.
import type { Cv } from './sheetDetect';

export const OPENCV_SRC = '/scan/opencv.js';
let loading: Promise<{ cv: Cv }> | null = null;

// The ready OpenCV module. Wrapped in an object: the module is a thenable that resolves to itself, so awaiting it
// directly never ends.
export function loadOpenCv(timeoutMs = 45000): Promise<{ cv: Cv }> {
  loading ??= new Promise<{ cv: Cv }>((resolve, reject) => {
    const global = window as unknown as { cv?: Cv };
    let poll = 0;
    const timer = window.setTimeout(() => { window.clearInterval(poll); reject(new Error('opencv_timeout')); }, timeoutMs);
    const ready = () => {
      if (!global.cv?.Mat) return false;
      window.clearTimeout(timer); window.clearInterval(poll);
      resolve({ cv: global.cv });
      return true;
    };
    if (ready()) return;
    const script = document.createElement('script');
    script.src = OPENCV_SRC;
    script.async = true;
    script.onerror = () => { window.clearTimeout(timer); reject(new Error('opencv_unavailable')); };
    script.onload = () => {
      if (ready()) return;
      if (global.cv) global.cv.onRuntimeInitialized = ready;
      poll = window.setInterval(ready, 100);
    };
    document.head.appendChild(script);
  }).catch(error => { loading = null; throw error; });
  return loading;
}

// The module if it is ready now (the live preview does not wait for it on every frame).
export const openCvNow = (): Cv | null => {
  const cv = (window as unknown as { cv?: Cv }).cv;
  return cv?.Mat ? cv : null;
};
