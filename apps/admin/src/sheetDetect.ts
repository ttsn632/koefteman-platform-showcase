// Finding the sheet of paper in a camera frame or photo (docs/BELEGE.md "Seiten scannen"), the way document scanners
// do it: edges and bright regions become contours, each contour's outline is reduced to four corners, and the
// candidate whose four sides lie on real edges and that covers the most of the picture wins. OpenCV.js does the pixel
// work (loaded from the admin itself, src/opencv.ts); this module only takes it as a parameter, so the same code runs
// on a phone's live preview, on a still photo and in the tests. Pixels in, corners out; nothing leaves the device.
import { homography, isConvex, mapPoint, type Point, type Quad } from './scanModel';

// The part of OpenCV.js used here (the package's own types are not shipped in its build).
export type Cv = any;
export type Frame = { data: Uint8ClampedArray; width: number; height: number };
// score: how sure the detector is (0..1); area: the sheet's share of the frame; signature: what the sheet looks like
// (sheetSignature), to tell a new page from the one just taken.
export type Detection = { quad: Quad; score: number; area: number; signature?: Float32Array };

// A sheet covers at least this share of the picture (smaller: a business card, a logo) and not all of it.
const MIN_AREA = 0.1;
const MAX_AREA = 0.985;
// Inner angles of a sheet seen at a slant stay within these bounds.
const MIN_ANGLE = 40, MAX_ANGLE = 140;
// Share of points along the four sides that must lie on an edge of the picture.
const MIN_EDGE_SUPPORT = 0.55;
const SAMPLES_PER_SIDE = 48;
// Edge strength (gradient) of Canny's hysteresis: low enough for white paper on a light table (a difference of about
// 25 gray levels), the candidates' checks keep the noise out.
const CANNY_LOW = 20, CANNY_HIGH = 60;

// Corners in reading order: top left, top right, bottom right, bottom left (clockwise on screen, starting with the
// corner nearest to the top left of the picture).
export function orderCorners(points: readonly Point[]): Quad {
  const cx = points.reduce((s, p) => s + p.x, 0) / points.length, cy = points.reduce((s, p) => s + p.y, 0) / points.length;
  const sorted = [...points].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  let first = 0;
  sorted.forEach((p, i) => { if (p.x + p.y < sorted[first].x + sorted[first].y) first = i; });
  return [0, 1, 2, 3].map(i => sorted[(first + i) % 4]) as Quad;
}

const angleAt = (a: Point, b: Point, c: Point) => {
  const v1 = { x: a.x - b.x, y: a.y - b.y }, v2 = { x: c.x - b.x, y: c.y - b.y };
  const cos = (v1.x * v2.x + v1.y * v2.y) / (Math.hypot(v1.x, v1.y) * Math.hypot(v2.x, v2.y) || 1);
  return Math.acos(Math.min(1, Math.max(-1, cos))) * 180 / Math.PI;
};
export const quadArea = (q: Quad) => Math.abs(q.reduce((s, p, i) => { const n = q[(i + 1) % 4]; return s + p.x * n.y - n.x * p.y; }, 0)) / 2;
export const plausibleSheet = (q: Quad) => isConvex(q) && q.every((p, i) => {
  const angle = angleAt(q[(i + 3) % 4], p, q[(i + 1) % 4]);
  return angle >= MIN_ANGLE && angle <= MAX_ANGLE;
});

// Share of points along the sides that lie on an edge (edges: a binary image, non-zero = edge).
function edgeSupport(edges: Uint8Array, width: number, height: number, q: Quad) {
  let on = 0, total = 0;
  for (let side = 0; side < 4; side++) {
    const a = q[side], b = q[(side + 1) % 4];
    // The corners themselves are skipped (rounded or folded corners).
    for (let k = 2; k < SAMPLES_PER_SIDE - 2; k++) {
      const t = k / SAMPLES_PER_SIDE;
      const x = Math.round(a.x + (b.x - a.x) * t), y = Math.round(a.y + (b.y - a.y) * t);
      total++;
      if (x >= 0 && y >= 0 && x < width && y < height && edges[y * width + x]) on++;
    }
  }
  return total ? on / total : 0;
}

// The picture's own border, not a sheet: three or more corners sit in the picture's corners (a page photographed edge
// to edge; the whole picture is used then anyway).
function isFrameBorder(q: Quad, width: number, height: number) {
  const reach = Math.hypot(width, height) * 0.03;
  const corners = [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }];
  return corners.filter(c => q.some(p => Math.hypot(p.x - c.x, p.y - c.y) <= reach)).length >= 3;
}

// The corners made exact: a straight line is fitted through the edge pixels along each side (a band around it, without
// the ends near the corners), twice, the second time without the pixels far from the first line; neighbouring lines
// meet in the corners. A side without enough edge pixels, or a corner that would move far, keeps the outline's corner.
export function refineCorners(edges: Uint8Array, width: number, height: number, q: Quad): Quad {
  const diagonal = Math.hypot(width, height);
  const band = Math.max(3, diagonal * 0.012);
  const lines: Array<{ px: number; py: number; dx: number; dy: number } | null> = [];
  for (let side = 0; side < 4; side++) {
    const a = q[side], b = q[(side + 1) % 4];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length < 10) { lines.push(null); continue; }
    const ux = (b.x - a.x) / length, uy = (b.y - a.y) / length;
    const points: Array<[number, number]> = [];
    const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x) - band)), x1 = Math.min(width - 1, Math.ceil(Math.max(a.x, b.x) + band));
    const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y) - band)), y1 = Math.min(height - 1, Math.ceil(Math.max(a.y, b.y) + band));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      if (!edges[y * width + x]) continue;
      const t = ((x - a.x) * ux + (y - a.y) * uy) / length, off = Math.abs((x - a.x) * uy - (y - a.y) * ux);
      if (t > 0.08 && t < 0.92 && off <= band) points.push([x, y]);
    }
    let line = fitLine(points);
    if (line) line = fitLine(points.filter(([x, y]) => Math.abs((x - line!.px) * line!.dy - (y - line!.py) * line!.dx) <= 1.5)) ?? line;
    lines.push(line && points.length >= length * 0.3 ? line : null);
  }
  return q.map((corner, i) => {
    const l1 = lines[(i + 3) % 4], l2 = lines[i];
    if (!l1 || !l2) return corner;
    const det = l1.dx * l2.dy - l1.dy * l2.dx;
    if (Math.abs(det) < 1e-6) return corner;
    const t = ((l2.px - l1.px) * l2.dy - (l2.py - l1.py) * l2.dx) / det;
    const p = { x: l1.px + l1.dx * t, y: l1.py + l1.dy * t };
    return Math.hypot(p.x - corner.x, p.y - corner.y) <= diagonal * 0.03 ? p : corner;
  }) as Quad;
}

// Least squares line (centre and direction) through points, or null for too few.
function fitLine(points: ReadonlyArray<[number, number]>) {
  if (points.length < 8) return null;
  let mx = 0, my = 0;
  for (const [x, y] of points) { mx += x; my += y; }
  mx /= points.length; my /= points.length;
  let sxx = 0, syy = 0, sxy = 0;
  for (const [x, y] of points) { sxx += (x - mx) ** 2; syy += (y - my) ** 2; sxy += (x - mx) * (y - my); }
  const angle = Math.atan2(2 * sxy, sxx - syy) / 2;
  return { px: mx, py: my, dx: Math.cos(angle), dy: Math.sin(angle) };
}

// Four corners for a contour: its convex hull reduced step by step until four points remain.
function fourCorners(cv: Cv, contour: Cv): Quad | null {
  const hull = new cv.Mat(), approx = new cv.Mat();
  try {
    cv.convexHull(contour, hull, false, true);
    const perimeter = cv.arcLength(hull, true);
    for (const share of [0.015, 0.025, 0.04, 0.06, 0.08]) {
      cv.approxPolyDP(hull, approx, share * perimeter, true);
      if (approx.rows === 4) {
        const d = approx.data32S as Int32Array;
        return orderCorners([0, 1, 2, 3].map(i => ({ x: d[i * 2], y: d[i * 2 + 1] })));
      }
      if (approx.rows < 4) break;
    }
    return null;
  } finally {
    hull.delete(); approx.delete();
  }
}

// The sheet in a frame (best at a long edge of 320 to 1000 pixels), or null. Candidates come from the edges and from
// the bright, colourless regions of two channels: brightness, and "paper-ness" (bright and unsaturated, so white paper
// stands out on a light wooden table as well).
export function detectSheet(cv: Cv, frame: Frame): Detection | null {
  const { width, height } = frame;
  const frameArea = width * height;
  const mats: Cv[] = [];
  const mat = (m: Cv) => { mats.push(m); return m; };
  try {
    const src = mat(cv.matFromImageData(frame));
    const rgb = mat(new cv.Mat()), hsv = mat(new cv.Mat()), gray = mat(new cv.Mat()), paper = mat(new cv.Mat());
    cv.cvtColor(src, rgb, cv.COLOR_RGBA2RGB);
    cv.cvtColor(rgb, gray, cv.COLOR_RGB2GRAY);
    cv.cvtColor(rgb, hsv, cv.COLOR_RGB2HSV);
    const channels = mat(new cv.MatVector());
    cv.split(hsv, channels);
    const s = channels.get(1), v = channels.get(2);
    mats.push(s, v);
    // paper = value * (1 - saturation): high for white and gray paper, low for coloured surfaces.
    const sd = s.data as Uint8Array, vd = v.data as Uint8Array;
    paper.create(height, width, cv.CV_8UC1);
    const pd = paper.data as Uint8Array;
    for (let i = 0; i < pd.length; i++) pd[i] = (vd[i] * (255 - sd[i])) / 255;

    const kernel3 = mat(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3)));
    const kernel5 = mat(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5)));
    // The edges every candidate is checked against: Canny on the blurred brightness, a little thickened.
    const blurred = mat(new cv.Mat()), edges = mat(new cv.Mat()), support = mat(new cv.Mat());
    cv.GaussianBlur(gray, blurred, new cv.Size(5, 5), 0);
    cv.Canny(blurred, edges, CANNY_LOW, CANNY_HIGH);
    cv.dilate(edges, support, kernel5);
    const supportData = support.data as Uint8Array, edgeData = edges.data as Uint8Array;

    // Contour sources: the edges (closed up) and the bright regions of both channels (Otsu).
    const sources: Cv[] = [];
    const closed = mat(new cv.Mat());
    cv.dilate(edges, closed, kernel3);
    cv.morphologyEx(closed, closed, cv.MORPH_CLOSE, kernel5);
    sources.push(closed);
    for (const channel of [blurred, paper]) {
      const smooth = mat(new cv.Mat()), binary = mat(new cv.Mat());
      cv.GaussianBlur(channel, smooth, new cv.Size(7, 7), 0);
      cv.threshold(smooth, binary, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
      cv.morphologyEx(binary, binary, cv.MORPH_OPEN, kernel5);
      cv.morphologyEx(binary, binary, cv.MORPH_CLOSE, kernel5);
      sources.push(binary);
    }

    let best: Detection | null = null;
    for (const source of sources) {
      const contours = mat(new cv.MatVector()), hierarchy = mat(new cv.Mat());
      cv.findContours(source, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
      for (let i = 0; i < contours.size(); i++) {
        const contour = contours.get(i);
        try {
          if (cv.contourArea(contour) < frameArea * MIN_AREA) continue;
          const outline = fourCorners(cv, contour);
          if (!outline || !plausibleSheet(outline) || isFrameBorder(outline, width, height)) continue;
          const quad = refineCorners(edgeData, width, height, outline);
          if (!plausibleSheet(quad)) continue;
          const area = quadArea(quad) / frameArea;
          if (area < MIN_AREA || area > MAX_AREA) continue;
          const onEdges = edgeSupport(supportData, width, height, quad);
          if (onEdges < MIN_EDGE_SUPPORT) continue;
          // Larger sheets with sides on real edges win; a sheet touching the picture's border all round is the border.
          const score = Math.min(1, area * 1.4) * 0.45 + onEdges * 0.55;
          if (!best || score > best.score) best = { quad, score, area };
        } finally {
          contour.delete();
        }
      }
    }
    return best;
  } finally {
    for (const m of mats) m.delete();
  }
}

// How sharp a frame is: the variance of the Laplacian of its brightness (higher is sharper; compare frames of one camera).
export function sharpness(cv: Cv, frame: Frame): number {
  const src = cv.matFromImageData(frame), gray = new cv.Mat(), lap = new cv.Mat(), mean = new cv.Mat(), std = new cv.Mat();
  try {
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    cv.Laplacian(gray, lap, cv.CV_64F);
    cv.meanStdDev(lap, mean, std);
    return std.doubleAt(0, 0) ** 2;
  } finally {
    src.delete(); gray.delete(); lap.delete(); mean.delete(); std.delete();
  }
}

// What the sheet looks like, independent of where it lies and of the light: its brightness on a size x size grid over
// the straightened sheet, made zero-mean and unit-variance. Two looks at the same page differ little; another page
// differs clearly (pageDifference).
export function sheetSignature(frame: Frame, quad: Quad, size = 32): Float32Array {
  const h = homography(size, size, quad);
  const values = new Float32Array(size * size);
  // Each cell is the mean of 4 x 4 points in it, so thin print and a pixel of shift do not change it much.
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let sum = 0;
    for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) {
      const p = mapPoint(h, x + (sx + 0.5) / 4, y + (sy + 0.5) / 4);
      const px = Math.min(frame.width - 1, Math.max(0, Math.round(p.x))), py = Math.min(frame.height - 1, Math.max(0, Math.round(p.y)));
      const o = (py * frame.width + px) * 4;
      sum += frame.data[o] * 0.3 + frame.data[o + 1] * 0.59 + frame.data[o + 2] * 0.11;
    }
    values[y * size + x] = sum / 16;
  }
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  const sd = Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length) || 1;
  return values.map(v => (v - mean) / sd);
}
// Mean absolute difference of two signatures (0: identical; about 1 for unrelated pages).
export const pageDifference = (a: Float32Array, b: Float32Array) => a.length === b.length ? a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length : Infinity;
// Below this difference two looks show the same page.
export const SAME_PAGE = 0.35;

// ---------------------------------------------------------------------------------------------
// Live preview: when is the picture steady enough to take the page by itself (auto-capture)?
// ---------------------------------------------------------------------------------------------
export type LiveState = 'searching' | 'moving' | 'hold' | 'capture' | 'turn_page';
export type LiveUpdate = { state: LiveState; quad: Quad | null; progress: number };

// Corners smoothed over the last frames for the overlay; steady when for holdMs no corner moved more than tolerance (a
// share of the sheet's diagonal) and the frame is sharp (at least sharpShare of the sharpest recent frame). One page is
// taken once: after a capture the next one needs a page that looks different (signatures), however long the sheet was
// out of sight; without signatures the sheet has to leave the picture or move clearly.
export class SteadySheet {
  private smooth: Quad | null = null;
  private last: Quad | null = null;
  private lastSignature: Float32Array | undefined;
  private since = 0;
  private lastSeen = 0;
  private captured: { quad: Quad; signature?: Float32Array } | null = null;
  private sharpest: Array<{ at: number; value: number }> = [];
  constructor(private readonly options: { holdMs?: number; tolerance?: number; lostMs?: number; sharpShare?: number } = {}) {}

  update(detection: Detection | null, now: number, sharp?: number): LiveUpdate {
    const { holdMs = 900, tolerance = 0.018, lostMs = 700, sharpShare = 0.6 } = this.options;
    if (!detection) {
      if (now - this.lastSeen > lostMs) {
        this.smooth = null; this.last = null;
        // A page taken is remembered by its look: it is not taken again when it comes back into the picture.
        if (!this.captured?.signature) this.captured = null;
      }
      this.since = now;
      return { state: this.captured ? 'turn_page' : 'searching', quad: now - this.lastSeen > lostMs ? null : this.smooth, progress: 0 };
    }
    this.lastSeen = now;
    const q = detection.quad;
    const diagonal = Math.hypot(q[2].x - q[0].x, q[2].y - q[0].y) || 1;
    // Motion between two detections; the smoothed corners are only for the overlay.
    const moved = this.last ? Math.max(...q.map((p, i) => Math.hypot(p.x - this.last![i].x, p.y - this.last![i].y))) / diagonal : Infinity;
    this.last = q;
    this.smooth = this.smooth && moved < 0.2 ? q.map((p, i) => ({ x: this.smooth![i].x * 0.5 + p.x * 0.5, y: this.smooth![i].y * 0.5 + p.y * 0.5 })) as Quad : q;
    const swapped = Boolean(detection.signature && this.lastSignature && pageDifference(detection.signature, this.lastSignature) >= SAME_PAGE);
    this.lastSignature = detection.signature;
    // Sharpness is compared within one scene only: a page with little print is never as "sharp" as one full of it.
    if (swapped || moved >= 0.2) this.sharpest = [];
    if (sharp !== undefined) {
      this.sharpest = [...this.sharpest.filter(s => now - s.at < 2500), { at: now, value: sharp }];
    }
    const sharpEnough = sharp === undefined || sharp >= sharpShare * Math.max(...this.sharpest.map(s => s.value));
    // Holding still starts again after a movement, a blurred frame (the camera refocusing) or another page put in the
    // same place.
    if (moved > tolerance || !sharpEnough || swapped) this.since = now;
    if (this.captured) {
      const { quad: before, signature } = this.captured;
      const same = signature && detection.signature ? pageDifference(signature, detection.signature) < SAME_PAGE
        : Math.max(...q.map((p, i) => Math.hypot(p.x - before[i].x, p.y - before[i].y))) / diagonal < 0.25;
      // The page taken is remembered until the next one is taken (not just seen): a page that was missed and then the
      // previous one again does not give the previous one twice.
      if (same) return { state: 'turn_page', quad: this.smooth, progress: 0 };
    }
    const held = now - this.since;
    if (moved > tolerance || !sharpEnough) return { state: 'moving', quad: this.smooth, progress: 0 };
    if (held >= holdMs) return { state: 'capture', quad: this.smooth, progress: 1 };
    return { state: 'hold', quad: this.smooth, progress: held / holdMs };
  }

  // The page was taken (by itself or by the shutter): wait for the next one. signature: its look when it was taken.
  taken(quad: Quad | null, signature?: Float32Array) {
    const at = quad ?? this.smooth;
    this.captured = at ? { quad: at, signature } : null;
  }
}
