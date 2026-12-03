import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const require = createRequire(import.meta.url);
const packageDir = (name: string, from = require) => dirname(from.resolve(`${name}/package.json`));

// Text recognition on the device (src/documentOcr.ts, docs/BELEGE.md "Text erkennen"): the Tesseract worker, its
// WebAssembly cores (LSTM only), the German model and pdf.js's worker, decoders, fonts and CMaps are served by the admin
// itself under /ocr/, so neither a document nor a request for code goes to a CDN. pdf.js's script engine (QuickJS) is
// not served: PDFs are only read. The scanner's sheet detection (src/opencv.ts) gets OpenCV.js the same way, under
// /scan/, loaded only when the scanner opens.
function ocrAssets(): Plugin {
  const tesseract = packageDir('tesseract.js');
  const core = packageDir('tesseract.js-core', createRequire(join(tesseract, 'package.json')));
  const pdfjs = packageDir('pdfjs-dist');
  const files = new Map<string, string>([
    ['ocr/worker.min.js', join(tesseract, 'dist/worker.min.js')],
    ...['tesseract-core-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js', 'tesseract-core-relaxedsimd-lstm.wasm.js']
      .map(file => [`ocr/core/${file}`, join(core, file)] as [string, string]),
    ['ocr/lang/deu.traineddata.gz', join(packageDir('@tesseract.js-data/deu'), '4.0.0_best_int/deu.traineddata.gz')],
    ['ocr/pdf/pdf.worker.min.mjs', join(pdfjs, 'build/pdf.worker.min.mjs')],
    ['scan/opencv.js', join(packageDir('@techstark/opencv-js'), 'dist/opencv.js')],
    ...['wasm', 'standard_fonts', 'cmaps'].flatMap(dir => readdirSync(join(pdfjs, dir))
      .filter(file => !/^quickjs|\.md$|^LICENSE/.test(file))
      .map(file => [`ocr/pdf/${dir}/${file}`, join(pdfjs, dir, file)] as [string, string])),
  ]);
  const type = (file: string) => file.endsWith('.wasm') ? 'application/wasm' : /\.m?js$/.test(file) ? 'text/javascript' : 'application/octet-stream';
  return {
    name: 'ocr-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const file = files.get((req.url ?? '').split('?')[0].replace(/^\//, ''));
        if (!file) return next();
        res.setHeader('content-type', type(file));
        res.end(readFileSync(file));
      });
    },
    generateBundle() {
      for (const [fileName, file] of files) this.emitFile({ type: 'asset', fileName, source: readFileSync(file) });
    },
  };
}

// Five pages (the fifth, usta.html, is the owner's phone app, docs/USTA_APP.md): the admin (index.html), the kitchen host's page (kueche.html, docs/KUECHE_SUBDOMAIN.md), which starts
// the same main.tsx and loads only the kitchen board, the Kundendisplay (kundendisplay.html, docs/KUNDENDISPLAY.md) and
// the self-service kiosk (kiosk.html, docs/KIOSK.md).
export default defineConfig({
  plugins: [react(), ocrAssets()],
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        kueche: fileURLToPath(new URL('./kueche.html', import.meta.url)),
        // The Kundendisplay (docs/KUNDENDISPLAY.md): its own small entry, without the admin or the kitchen app.
        kundendisplay: fileURLToPath(new URL('./kundendisplay.html', import.meta.url)),
        // The self-service kiosk (docs/KIOSK.md): its own entry, without the admin, the kitchen app or supabase-js.
        kiosk: fileURLToPath(new URL('./kiosk.html', import.meta.url)),
        // The owner's phone app "Usta" (docs/USTA_APP.md): the same start as the admin, then only the app.
        usta: fileURLToPath(new URL('./usta.html', import.meta.url)),
      },
    },
  },
});
