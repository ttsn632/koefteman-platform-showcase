// The document scanner of the Belege page (docs/BELEGE.md "Seiten scannen"), the pure part: finding the sheet of paper
// in a photo, straightening it (perspective), making it readable (contrast), the order of the pages and one PDF made of
// them. Pixels in, pixels out; no browser, no network. The pages never leave the device for any of this.

export type Point = { x: number; y: number };
// Corners of the sheet in image pixels: top left, top right, bottom right, bottom left.
export type Quad = [Point, Point, Point, Point];
export type Enhancement = 'color' | 'bw' | 'gray' | 'original';
export const ENHANCEMENTS: ReadonlyArray<{ value: Enhancement; label: string }> = [
  { value: 'color', label: 'Verbessert' }, { value: 'bw', label: 'Schwarzweiß' }, { value: 'gray', label: 'Graustufen' }, { value: 'original', label: 'Original' },
];

// A letter or a bundle of receipts; more pages are a second document.
export const MAX_PAGES = 30;
// Long edge of a photo kept for editing, and of a finished page: about 260 and 200 dpi on A4, sharp enough to read and
// to recognize the text, small enough for a phone's memory.
export const SOURCE_MAX_EDGE = 3000;
export const PAGE_MAX_EDGE = 2200;
// Long edge of the copy the sheet is searched in.
export const DETECT_MAX_EDGE = 480;
// One scanned document stays below the 10 MB upload limit, with room for the PDF structure.
export const PDF_MAX_BYTES = 9.5 * 1024 * 1024;
export const JPEG_QUALITIES = [0.82, 0.7, 0.58, 0.46] as const;

export const fitWithin = (width: number, height: number, maxEdge: number) => {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), scale };
};

// The whole picture, a little inside its border (the sheet fills the photo, or it was not found).
export function defaultQuad(width: number, height: number, inset = 0): Quad {
  const dx = width * inset, dy = height * inset;
  return [{ x: dx, y: dy }, { x: width - dx, y: dy }, { x: width - dx, y: height - dy }, { x: dx, y: height - dy }];
}

// Luminance (0..255) of RGBA pixels.
export function toGray(rgba: ArrayLike<number>, width: number, height: number) {
  const gray = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) gray[i] = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
  return gray;
}

// Otsu's threshold of a histogram: the brightness that best splits dark from light.
export function otsu(gray: ArrayLike<number>) {
  const histogram = new Array<number>(256).fill(0);
  for (let i = 0; i < gray.length; i++) histogram[gray[i]]++;
  let sum = 0;
  for (let v = 0; v < 256; v++) sum += v * histogram[v];
  let sumBelow = 0, below = 0, best = 0, threshold = 127;
  for (let v = 0; v < 256; v++) {
    below += histogram[v];
    if (!below) continue;
    const above = gray.length - below;
    if (!above) break;
    sumBelow += v * histogram[v];
    const between = below * above * (sumBelow / below - (sum - sumBelow) / above) ** 2;
    if (between > best) { best = between; threshold = v; }
  }
  return threshold;
}

const area = (q: Quad) => Math.abs(q.reduce((s, p, i) => { const n = q[(i + 1) % 4]; return s + p.x * n.y - n.x * p.y; }, 0)) / 2;
const cross = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
export const isConvex = (q: Quad) => {
  const turns = q.map((p, i) => Math.sign(cross(p, q[(i + 1) % 4], q[(i + 2) % 4])));
  return turns.every(t => t > 0) || turns.every(t => t < 0);
};

// The sheet of paper in a (small, grayscale) photo: the largest connected bright area, if it is a plausible sheet, and
// its four corners as the extremes along the diagonals. Null when there is none (a white table, a photo of the page
// alone): the caller then keeps the whole picture and the human can drag the corners.
export function findSheet(gray: Uint8Array, width: number, height: number): Quad | null {
  const total = width * height;
  if (total < 64) return null;
  const threshold = otsu(gray);
  const label = new Int32Array(total).fill(-1);
  const queue = new Int32Array(total);
  let best = { size: 0, id: -1 }, id = 0;
  for (let start = 0; start < total; start++) {
    if (label[start] !== -1 || gray[start] <= threshold) continue;
    let head = 0, tail = 0, size = 0;
    queue[tail++] = start; label[start] = id;
    while (head < tail) {
      const i = queue[head++]; size++;
      const x = i % width;
      for (const j of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
        if (j >= 0 && j < total && label[j] === -1 && gray[j] > threshold) { label[j] = id; queue[tail++] = j; }
      }
    }
    if (size > best.size) best = { size, id };
    id++;
  }
  // A sheet covers a good part of the photo, but not all of it (then the bright part is the background or the whole page).
  if (best.size < total * 0.12 || best.size > total * 0.97) return null;
  let tl = { v: Infinity, p: { x: 0, y: 0 } }, br = { v: -Infinity, p: { x: 0, y: 0 } }, tr = { v: -Infinity, p: { x: 0, y: 0 } }, bl = { v: Infinity, p: { x: 0, y: 0 } };
  for (let i = 0; i < total; i++) {
    if (label[i] !== best.id) continue;
    const x = i % width, y = (i - x) / width;
    if (x + y < tl.v) tl = { v: x + y, p: { x, y } };
    if (x + y > br.v) br = { v: x + y, p: { x: x + 1, y: y + 1 } };
    if (x - y > tr.v) tr = { v: x - y, p: { x: x + 1, y } };
    if (x - y < bl.v) bl = { v: x - y, p: { x, y: y + 1 } };
  }
  const quad: Quad = [tl.p, tr.p, br.p, bl.p];
  // The four corners must enclose most of the area found (a sheet, not a blob).
  if (!isConvex(quad) || area(quad) < best.size * 0.85 || area(quad) > best.size * 1.25) return null;
  return quad;
}

// Whether a sheet found in an uploaded picture is the paper itself and not something printed on it: it covers a good
// part of the picture and what lies around it is clearly darker (a table). A ruled table, a framed address block or a
// picture on a page, a screenshot or a scan has the same paper around it; then the whole picture is read.
export function isPaperOutline(gray: ArrayLike<number>, width: number, height: number, q: Quad) {
  const inside = (x: number, y: number) => q.every((p, i) => cross(p, q[(i + 1) % 4], { x, y }) >= 0) || q.every((p, i) => cross(p, q[(i + 1) % 4], { x, y }) <= 0);
  let inSum = 0, inCount = 0, outSum = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const v = gray[y * width + x];
    if (inside(x + 0.5, y + 0.5)) { inSum += v; inCount++; } else outSum += v;
  }
  const total = width * height, outCount = total - inCount;
  if (inCount < total * 0.12) return false;
  // The sheet fills the picture: little is lost either way.
  if (outCount < total * 0.03) return true;
  return inSum / inCount - outSum / outCount >= 40;
}

export const scaleQuad = (q: Quad, factor: number): Quad => q.map(p => ({ x: p.x * factor, y: p.y * factor })) as Quad;
// The quad pulled towards its centre by a share of its size: a found edge sits on the border between paper and table,
// and a hair inside it no table shows at the page's edge.
export function insetQuad(q: Quad, share: number): Quad {
  const cx = q.reduce((s, p) => s + p.x, 0) / 4, cy = q.reduce((s, p) => s + p.y, 0) / 4;
  return q.map(p => ({ x: p.x + (cx - p.x) * share * 2, y: p.y + (cy - p.y) * share * 2 })) as Quad;
}
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

// Size of the straightened page: the longer of the opposite edges, at most PAGE_MAX_EDGE on the long side.
export function pageSize(q: Quad, maxEdge = PAGE_MAX_EDGE) {
  const width = Math.max(distance(q[0], q[1]), distance(q[3], q[2]));
  const height = Math.max(distance(q[0], q[3]), distance(q[1], q[2]));
  return fitWithin(Math.max(1, width), Math.max(1, height), maxEdge);
}

// The projective map from the page rectangle (0,0)-(width,height) to the quad in the photo, as the 8 coefficients of
// x' = (a x + b y + c) / (g x + h y + 1), y' = (d x + e y + f) / (g x + h y + 1).
export function homography(width: number, height: number, q: Quad): number[] {
  const from = [[0, 0], [width, 0], [width, height], [0, height]];
  const rows: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = from[i], { x: u, y: v } = q[i];
    rows.push([x, y, 1, 0, 0, 0, -x * u, -y * u, u]);
    rows.push([0, 0, 0, x, y, 1, -x * v, -y * v, v]);
  }
  // Gaussian elimination with partial pivoting.
  for (let col = 0; col < 8; col++) {
    let pivot = col;
    for (let r = col + 1; r < 8; r++) if (Math.abs(rows[r][col]) > Math.abs(rows[pivot][col])) pivot = r;
    [rows[col], rows[pivot]] = [rows[pivot], rows[col]];
    const p = rows[col][col];
    if (Math.abs(p) < 1e-12) throw new Error('degenerate quad');
    for (let c = col; c < 9; c++) rows[col][c] /= p;
    for (let r = 0; r < 8; r++) {
      if (r === col) continue;
      const f = rows[r][col];
      if (f) for (let c = col; c < 9; c++) rows[r][c] -= f * rows[col][c];
    }
  }
  return rows.map(r => r[8]);
}

export function mapPoint(h: number[], x: number, y: number): Point {
  const w = h[6] * x + h[7] * y + 1;
  return { x: (h[0] * x + h[1] * y + h[2]) / w, y: (h[3] * x + h[4] * y + h[5]) / w };
}

// The sheet cut out and straightened: every page pixel is sampled (bilinear) from the quad in the photo.
export function warp(src: ArrayLike<number>, srcWidth: number, srcHeight: number, q: Quad, width: number, height: number) {
  const h = homography(width, height, q);
  const out = new Uint8ClampedArray(width * height * 4);
  const maxX = srcWidth - 1, maxY = srcHeight - 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const px = x + 0.5, py = y + 0.5;
      const w = h[6] * px + h[7] * py + 1;
      const sx = Math.min(maxX, Math.max(0, (h[0] * px + h[1] * py + h[2]) / w - 0.5));
      const sy = Math.min(maxY, Math.max(0, (h[3] * px + h[4] * py + h[5]) / w - 0.5));
      const x0 = Math.floor(sx), y0 = Math.floor(sy), x1 = Math.min(maxX, x0 + 1), y1 = Math.min(maxY, y0 + 1);
      const fx = sx - x0, fy = sy - y0;
      const a = (y0 * srcWidth + x0) * 4, b = (y0 * srcWidth + x1) * 4, c = (y1 * srcWidth + x0) * 4, d = (y1 * srcWidth + x1) * 4;
      const o = (y * width + x) * 4;
      for (let k = 0; k < 3; k++) {
        out[o + k] = (src[a + k] * (1 - fx) + src[b + k] * fx) * (1 - fy) + (src[c + k] * (1 - fx) + src[d + k] * fx) * fy;
      }
      out[o + 3] = 255;
    }
  }
  return out;
}

// The value below which `share` of the histogram lies.
function percentile(histogram: number[], count: number, share: number) {
  let seen = 0;
  for (let v = 0; v < 256; v++) { seen += histogram[v]; if (seen >= count * share) return v; }
  return 255;
}

// How bright the paper is around each pixel, per channel: the bright end (80th percentile) of blocks of about a 24th of
// the page, interpolated between block centres. Shadows, a lamp's yellow and light falling off towards one edge are in
// it; ink is not (it is the dark minority of a block).
function paperLevels(rgba: Uint8ClampedArray, width: number, height: number) {
  const size = Math.max(16, Math.round(Math.max(width, height) / 24));
  const columns = Math.ceil(width / size), rows = Math.ceil(height / size);
  const levels = new Float32Array(columns * rows * 3);
  for (let by = 0; by < rows; by++) {
    for (let bx = 0; bx < columns; bx++) {
      const x1 = Math.min(width, (bx + 1) * size), y1 = Math.min(height, (by + 1) * size);
      for (let k = 0; k < 3; k++) {
        const histogram = new Array<number>(256).fill(0);
        let count = 0;
        for (let y = by * size; y < y1; y += 2) for (let x = bx * size; x < x1; x += 2) { histogram[rgba[(y * width + x) * 4 + k]]++; count++; }
        levels[(by * columns + bx) * 3 + k] = Math.max(48, percentile(histogram, count, 0.8));
      }
    }
  }
  return (x: number, y: number, k: number) => {
    const fx = Math.min(columns - 1, Math.max(0, (x + 0.5) / size - 0.5)), fy = Math.min(rows - 1, Math.max(0, (y + 0.5) / size - 0.5));
    const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(columns - 1, x0 + 1), y1 = Math.min(rows - 1, y0 + 1), tx = fx - x0, ty = fy - y0;
    const at = (cx: number, cy: number) => levels[(cy * columns + cx) * 3 + k];
    return (at(x0, y0) * (1 - tx) + at(x1, y0) * tx) * (1 - ty) + (at(x0, y1) * (1 - tx) + at(x1, y1) * tx) * ty;
  };
}

// Readability: 'color' divides out the light (the paper turns evenly white, shadows and lamp light go, colours stay)
// and deepens the ink; 'gray' does the same in gray; 'bw' is a scanner look (adaptive threshold: shadows and uneven
// light do not turn into black areas); 'original' leaves the pixels. Works in place and returns the pixels.
export function enhance(rgba: Uint8ClampedArray, width: number, height: number, mode: Enhancement) {
  if (mode === 'original') return rgba;
  if (mode === 'color' || mode === 'gray') {
    const paper = paperLevels(rgba, width, height);
    // Relative brightness against the paper: 1 is paper, ink lies well below; a curve keeps ink dark and paper white.
    const tone = (relative: number) => 255 * Math.min(1, Math.max(0, (relative - 0.08) / 0.84)) ** 1.6;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = (y * width + x) * 4;
        if (mode === 'color') {
          for (let k = 0; k < 3; k++) rgba[p + k] = tone(rgba[p + k] / paper(x, y, k));
        } else {
          const relative = (0.3 * rgba[p] / paper(x, y, 0) + 0.59 * rgba[p + 1] / paper(x, y, 1) + 0.11 * rgba[p + 2] / paper(x, y, 2));
          rgba[p] = rgba[p + 1] = rgba[p + 2] = tone(relative);
        }
      }
    }
    return rgba;
  }
  const gray = toGray(rgba, width, height);
  // Bradley's adaptive threshold over an integral image: darker than 85 % of the neighbourhood's mean is ink.
  const integral = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += gray[y * width + x];
      integral[(y + 1) * (width + 1) + x + 1] = integral[y * (width + 1) + x + 1] + row;
    }
  }
  const half = Math.max(8, Math.round(Math.max(width, height) / 32));
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - half), y1 = Math.min(height, y + half + 1);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - half), x1 = Math.min(width, x + half + 1);
      const sum = integral[y1 * (width + 1) + x1] - integral[y0 * (width + 1) + x1] - integral[y1 * (width + 1) + x0] + integral[y0 * (width + 1) + x0];
      const mean = sum / ((x1 - x0) * (y1 - y0));
      const p = (y * width + x) * 4;
      rgba[p] = rgba[p + 1] = rgba[p + 2] = gray[y * width + x] < mean * 0.85 ? 0 : 255;
    }
  }
  return rgba;
}

// A quarter turn clockwise (a page photographed sideways).
export function rotateQuarter(rgba: ArrayLike<number>, width: number, height: number) {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = (y * width + x) * 4, to = (x * height + (height - 1 - y)) * 4;
      out[to] = rgba[from]; out[to + 1] = rgba[from + 1]; out[to + 2] = rgba[from + 2]; out[to + 3] = rgba[from + 3];
    }
  }
  return { rgba: out, width: height, height: width };
}

// ---------------------------------------------------------------------------------------------
// Deskew: text lines that still run at a slant after straightening (a sheet cut out by hand, a receipt that is not a
// clean quad, a page photographed edge to edge) are turned level.
// ---------------------------------------------------------------------------------------------
// The angle in degrees (clockwise positive, at most maxDegrees either way) that makes the text lines of a page level,
// or 0 when there are no clear lines. Projection profiles: the dark pixels (ink) of a small copy are projected onto
// the vertical at each angle; at the right angle the lines fall into few rows with empty rows between them, so the
// sum of the squared row counts peaks.
export function estimateSkew(gray: ArrayLike<number>, width: number, height: number, maxDegrees = 8): number {
  const scale = Math.min(1, 900 / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
  const small = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) small[y * w + x] = gray[Math.min(height - 1, Math.floor(y / scale)) * width + Math.min(width - 1, Math.floor(x / scale))];
  const threshold = otsu(small);
  // Ink only: dark and clearly darker than the paper (Otsu on a nearly blank page would split the paper itself).
  const xs: number[] = [], ys: number[] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (small[y * w + x] <= Math.min(threshold, 170)) { xs.push(x - w / 2); ys.push(y - h / 2); }
  if (xs.length < 200 || xs.length > w * h * 0.4) return 0;
  const rows = Math.ceil(Math.hypot(w, h)) + 2;
  const profile = new Float64Array(rows);
  const score = (degrees: number) => {
    const a = degrees * Math.PI / 180, sin = Math.sin(a), cos = Math.cos(a);
    profile.fill(0);
    for (let i = 0; i < xs.length; i++) profile[Math.round(ys[i] * cos - xs[i] * sin + rows / 2)]++;
    let sum = 0;
    for (let r = 1; r < rows; r++) sum += (profile[r] - profile[r - 1]) ** 2;
    return sum;
  };
  let best = 0, bestScore = score(0);
  const level = bestScore;
  for (let d = -maxDegrees; d <= maxDegrees; d += 0.5) { const s = score(d); if (s > bestScore) { bestScore = s; best = d; } }
  for (let d = best - 0.45; d <= best + 0.45; d += 0.05) { const s = score(d); if (s > bestScore) { bestScore = s; best = d; } }
  // Only a clear improvement over level counts (a photo, a blank page or a table gives no clear angle).
  // The lines run at best degrees clockwise; turning the page back by that much levels them.
  return bestScore > level * 1.08 && Math.abs(best) >= 0.25 ? -Math.round(best * 100) / 100 : 0;
}

// The page turned by degrees (clockwise positive) about its centre, same size; corners that come in from outside are
// filled with the colour of the page's border.
export function rotateBy(rgba: ArrayLike<number>, width: number, height: number, degrees: number) {
  const out = new Uint8ClampedArray(width * height * 4);
  const a = -degrees * Math.PI / 180, sin = Math.sin(a), cos = Math.cos(a);
  const cx = width / 2, cy = height / 2;
  const fill = [0, 1, 2].map(k => {
    const values: number[] = [];
    for (let x = 0; x < width; x += 4) values.push(rgba[x * 4 + k], rgba[((height - 1) * width + x) * 4 + k]);
    for (let y = 0; y < height; y += 4) values.push(rgba[y * width * 4 + k], rgba[(y * width + width - 1) * 4 + k]);
    return values.sort((p, q) => p - q)[Math.floor(values.length * 0.75)] ?? 255;
  });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
      const sx = dx * cos - dy * sin + cx - 0.5, sy = dx * sin + dy * cos + cy - 0.5;
      const o = (y * width + x) * 4;
      out[o + 3] = 255;
      if (sx < 0 || sy < 0 || sx > width - 1 || sy > height - 1) { out[o] = fill[0]; out[o + 1] = fill[1]; out[o + 2] = fill[2]; continue; }
      const x0 = Math.floor(sx), y0 = Math.floor(sy), x1 = Math.min(width - 1, x0 + 1), y1 = Math.min(height - 1, y0 + 1), fx = sx - x0, fy = sy - y0;
      for (let k = 0; k < 3; k++) {
        out[o + k] = (rgba[(y0 * width + x0) * 4 + k] * (1 - fx) + rgba[(y0 * width + x1) * 4 + k] * fx) * (1 - fy)
          + (rgba[(y1 * width + x0) * 4 + k] * (1 - fx) + rgba[(y1 * width + x1) * 4 + k] * fx) * fy;
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The page image for text recognition: large enough for small print, gray, the paper evenly white, the ink crisp.
// Kept on the device for recognition only; the PDF keeps the page as the human chose to see it.
// ---------------------------------------------------------------------------------------------
// Long edge of the recognition image: small receipt print needs about 300 dpi; larger pages are not read better.
export const OCR_MIN_EDGE = 2400;
export const OCR_MAX_EDGE = 3400;
export function ocrSize(q: Quad) {
  const page = pageSize(q, Number.MAX_SAFE_INTEGER);
  const long = Math.max(page.width, page.height);
  return fitWithin(page.width * Math.max(1, OCR_MIN_EDGE / long), page.height * Math.max(1, OCR_MIN_EDGE / long), OCR_MAX_EDGE);
}

// Levels of the recognition image, on the gray page in place: below the black point is ink, above the white point is
// paper. Creases, folds, shadows of a crumpled sheet and faint stains are mid gray after the paper is evened out and
// turn white, so the recognition does not read them as strokes or split lines at them; the ink stays black.
export const OCR_BLACK_POINT = 40, OCR_WHITE_POINT = 150;
export function ocrLevels(rgba: Uint8ClampedArray) {
  for (let p = 0; p < rgba.length; p += 4) {
    const v = Math.min(255, Math.max(0, (rgba[p] - OCR_BLACK_POINT) * 255 / (OCR_WHITE_POINT - OCR_BLACK_POINT)));
    rgba[p] = rgba[p + 1] = rgba[p + 2] = v;
  }
  return rgba;
}

// Unsharp mask on a gray RGBA page in place: the ink's edges get crisper, flat paper stays as it is.
export function sharpen(rgba: Uint8ClampedArray, width: number, height: number, amount = 0.7) {
  const gray = toGray(rgba, width, height);
  const blur = new Float32Array(gray.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const yy = y + dy, xx = x + dx;
        if (yy >= 0 && yy < height && xx >= 0 && xx < width) { sum += gray[yy * width + xx]; n++; }
      }
      blur[y * width + x] = sum / n;
    }
  }
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    const v = Math.min(255, Math.max(0, gray[i] + amount * (gray[i] - blur[i])));
    rgba[p] = rgba[p + 1] = rgba[p + 2] = v;
  }
  return rgba;
}

// ---------------------------------------------------------------------------------------------
// One image of a page from the photo's pixels, as the scanner makes it (in a Web Worker where it can, scanWorker.ts):
// 'page' for the PDF (page size, the look the human chose), 'ocr' for the text recognition (recognition size, gray,
// sharpened, levelled like the page). skew: the levelling angle; measured when not given.
// ---------------------------------------------------------------------------------------------
export type PageJob = { kind: 'page'; quad: Quad; turns: number; enhancement: Enhancement }
  | { kind: 'ocr'; quad: Quad; turns: number; skew?: number };
export function pageImage(pixels: { data: ArrayLike<number>; width: number; height: number }, job: PageJob) {
  const size = job.kind === 'page' ? pageSize(job.quad) : ocrSize(job.quad);
  let page = { rgba: warp(pixels.data, pixels.width, pixels.height, job.quad, size.width, size.height), width: size.width, height: size.height };
  const skew = job.kind === 'ocr' && job.skew !== undefined ? job.skew : estimateSkew(toGray(page.rgba, page.width, page.height), page.width, page.height);
  if (skew) page = { ...page, rgba: rotateBy(page.rgba, page.width, page.height, skew) };
  for (let i = 0; i < ((job.turns % 4) + 4) % 4; i++) page = rotateQuarter(page.rgba, page.width, page.height);
  enhance(page.rgba, page.width, page.height, job.kind === 'page' ? job.enhancement : 'gray');
  if (job.kind === 'ocr') { ocrLevels(page.rgba); sharpen(page.rgba, page.width, page.height); }
  return { ...page, skew, quality: job.kind === 'page' ? JPEG_QUALITIES[0] : 0.92 };
}

// Page order: move one page by delta (clamped), or remove it.
export function movePage<T>(pages: readonly T[], index: number, delta: number): T[] {
  const target = Math.min(pages.length - 1, Math.max(0, index + delta));
  if (index < 0 || index >= pages.length || target === index) return [...pages];
  const next = [...pages];
  const [page] = next.splice(index, 1);
  next.splice(target, 0, page);
  return next;
}
export const removePage = <T,>(pages: readonly T[], index: number): T[] => pages.filter((_, i) => i !== index);

// The recognized text of the pages as stored: pages separated by a form feed.
export const joinPageTexts = (texts: readonly string[]) => texts.map(t => t.replace(/\f/g, '\n').trim()).join('\f');
export const splitPageTexts = (text: string) => text.split('\f');

const pad = (n: number) => String(n).padStart(2, '0');
// File name of a scan: the name the human typed, else "Scan <date> <time>".
export function scanFileName(now: Date, name?: string) {
  const typed = (name ?? '').replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\.pdf$/i, '').slice(0, 120);
  return `${typed || `Scan ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}-${pad(now.getMinutes())}`}.pdf`;
}

export type PdfPage = { jpeg: Uint8Array; width: number; height: number };
// A4's long side in points; each page keeps the shape of its image.
const A4_LONG = 841.89;
const ascii = (text: string) => new TextEncoder().encode(text);

// One PDF with one JPEG image per page. Nothing but images: no fonts, no scripts, no actions. Each image stream gives
// its /Length directly, so the upload's active-content check skips the image bytes (packages/documents/src/files.ts).
export function buildPdf(pages: readonly PdfPage[], producer = 'Belege-Scanner'): Uint8Array {
  if (!pages.length) throw new Error('no pages');
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (part: Uint8Array | string) => { const bytes = typeof part === 'string' ? ascii(part) : part; chunks.push(bytes); length += bytes.length; };
  const object = (n: number, body: string | Uint8Array[]) => {
    offsets[n] = length;
    push(`${n} 0 obj\n`);
    if (typeof body === 'string') push(body); else body.forEach(push);
    push('\nendobj\n');
  };
  // Header, then four bytes above 127: the file is binary.
  push('%PDF-1.4\n');
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  const pageIds = pages.map((_, i) => 4 + i * 3);
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] >>`);
  object(3, `<< /Producer (${producer.replace(/[()\\]/g, '')}) >>`);
  pages.forEach((page, i) => {
    const id = pageIds[i];
    const portrait = page.height >= page.width;
    const w = portrait ? A4_LONG * page.width / page.height : A4_LONG, h = portrait ? A4_LONG : A4_LONG * page.height / page.width;
    const size = `${w.toFixed(2)} ${h.toFixed(2)}`;
    const content = `q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} 0 0 cm /Im${i} Do Q`;
    object(id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${size}] /Resources << /XObject << /Im${i} ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`);
    object(id + 1, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    object(id + 2, [ascii(`<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`),
      page.jpeg, ascii('\nendstream')]);
  });
  const count = 4 + pages.length * 3;
  const xref = length;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let n = 1; n < count; n++) push(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) { out.set(chunk, at); at += chunk.length; }
  return out;
}
