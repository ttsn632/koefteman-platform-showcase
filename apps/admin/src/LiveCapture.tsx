import { useEffect, useRef, useState } from 'react';
import { loadOpenCv } from './opencv';
import type { Quad } from './scanModel';
import { SteadySheet, detectSheet, sharpness, sheetSignature, type Cv, type LiveState } from './sheetDetect';
import Button from './ui/Button';
import Icon from './ui/Icon';

// The live camera of the scanner (docs/BELEGE.md "Seiten scannen"), like a document scanner app: the camera's picture
// with the sheet's outline drawn on it while it is searched; when the outline stands still and the picture is sharp the
// page is taken by itself (Automatisch), or with the shutter at any time. After a page the next one is taken only once
// a page that looks different lies there (turn the page); the same page is not taken twice by itself. Taking a page
// only grabs the frame; the scanner works it up in the background, in order, so the next page can be taken at once.
// Everything runs on the device: the picture never leaves it.
// onCapture gets the frame as a JPEG and the outline in its pixels (null: none found, the whole frame); taken counts the
// pages taken in this session (onCapture may still be working on them).

// Long edge of the preview copy the sheet is searched in, and how often.
const DETECT_EDGE = 420;
const DETECT_EVERY_MS = 110;

export const liveCameraSupported = () => typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia)
  && typeof window !== 'undefined' && window.isSecureContext;

type Problem = 'denied' | 'unavailable' | null;
const HINTS: Record<LiveState | 'loading' | 'manual', string> = {
  loading: 'Kantenerkennung wird geladen …',
  manual: 'Blatt ins Bild nehmen und auf den Auslöser tippen.',
  searching: 'Blatt ganz ins Bild nehmen, am besten auf einer dunkleren Fläche.',
  moving: 'Ruhig halten …',
  hold: 'Ruhig halten, gleich wird aufgenommen …',
  capture: 'Aufgenommen.',
  turn_page: 'Aufgenommen. Nächste Seite hinlegen oder auf „Fertig“ tippen.',
};

export default function LiveCapture({ pages, maxPages, onCapture, onDone, onFallback }: {
  pages: number; maxPages: number; onCapture: (photo: Blob, quad: Quad | null) => Promise<void>; onDone: () => void; onFallback: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const tracker = useRef(new SteadySheet());
  const cv = useRef<Cv | null>(null);
  const busy = useRef(false);
  // The look of the sheet in the latest frame (for the page just taken).
  const signature = useRef<Float32Array | undefined>(undefined);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [live, setLive] = useState<{ state: LiveState | 'loading' | 'manual'; quad: Quad | null; progress: number }>({ state: 'loading', quad: null, progress: 0 });
  const [problem, setProblem] = useState<Problem>(null);
  const [auto, setAuto] = useState(true);
  const [torch, setTorch] = useState<boolean | null>(null);
  const [flash, setFlash] = useState(0);
  const autoRef = useRef(auto);
  autoRef.current = auto;
  const full = pages >= maxPages;
  const fullRef = useRef(full);
  fullRef.current = full;

  async function capture(quad: Quad | null) {
    const v = video.current;
    if (!v || busy.current || fullRef.current || !v.videoWidth) return;
    busy.current = true;
    tracker.current.taken(quad, signature.current);
    setFlash(f => f + 1);
    navigator.vibrate?.(30);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = v.videoWidth; canvas.height = v.videoHeight;
      canvas.getContext('2d')!.drawImage(v, 0, 0);
      const photo = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.95));
      canvas.width = canvas.height = 0;
      if (photo) void onCapture(photo, quad);
    } finally {
      busy.current = false;
    }
  }

  useEffect(() => {
    let stopped = false;
    let timer = 0;
    const small = document.createElement('canvas');
    const ctx = small.getContext('2d', { willReadFrequently: true })!;
    (async () => {
      try {
        const media = await navigator.mediaDevices.getUserMedia({ audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } } });
        if (stopped) { media.getTracks().forEach(t => t.stop()); return; }
        stream.current = media;
        const v = video.current!;
        v.srcObject = media;
        await v.play().catch(() => {});
        const track = media.getVideoTracks()[0];
        const capabilities = (track.getCapabilities?.() ?? {}) as { torch?: boolean };
        if (capabilities.torch) setTorch(false);
      } catch (error) {
        setProblem(error instanceof DOMException && ['NotAllowedError', 'SecurityError'].includes(error.name) ? 'denied' : 'unavailable');
        return;
      }
      loadOpenCv().then(m => { cv.current = m.cv; }, () => { if (!stopped) setLive(l => ({ ...l, state: 'manual' })); });
      const tick = () => {
        if (stopped) return;
        const v = video.current;
        if (v && v.videoWidth && cv.current) {
          const scale = Math.min(1, DETECT_EDGE / Math.max(v.videoWidth, v.videoHeight));
          small.width = Math.round(v.videoWidth * scale); small.height = Math.round(v.videoHeight * scale);
          ctx.drawImage(v, 0, 0, small.width, small.height);
          const frame = ctx.getImageData(0, 0, small.width, small.height);
          let found = null, sharp: number | undefined;
          try {
            found = detectSheet(cv.current, frame);
            sharp = sharpness(cv.current, frame);
            if (found) found.signature = sheetSignature(frame, found.quad);
          } catch {
            found = null;
          }
          signature.current = found?.signature;
          const update = tracker.current.update(found, performance.now(), sharp);
          const quad = update.quad ? update.quad.map(p => ({ x: p.x / scale, y: p.y / scale })) as Quad : null;
          setSize(s => s && s.width === v.videoWidth && s.height === v.videoHeight ? s : { width: v.videoWidth, height: v.videoHeight });
          setLive({ state: update.state, quad, progress: update.progress });
          if (update.state === 'capture' && autoRef.current && !busy.current) void capture(quad);
        } else if (v?.videoWidth) {
          setSize(s => s ?? { width: v.videoWidth, height: v.videoHeight });
        }
        timer = window.setTimeout(tick, DETECT_EVERY_MS);
      };
      tick();
    })();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stream.current?.getTracks().forEach(t => t.stop());
      stream.current = null;
      small.width = small.height = 0;
    };
    // The camera runs once per opening of the live view.
  }, []);

  async function switchTorch() {
    const track = stream.current?.getVideoTracks()[0];
    if (!track || torch === null) return;
    try {
      await track.applyConstraints({ advanced: [{ torch: !torch } as MediaTrackConstraintSet] });
      setTorch(!torch);
    } catch {
      setTorch(null);
    }
  }

  if (problem) return <div className="scan-live-problem">
    <p>{problem === 'denied' ? 'Die Kamera ist für diese Seite nicht freigegeben. Bitte in den Einstellungen des Browsers erlauben, oder die Kamera-App nutzen.'
      : 'Die Kamera lässt sich hier nicht öffnen. Bitte die Kamera-App nutzen oder Fotos auswählen.'}</p>
    <div className="scan-live-actions"><Button icon="camera" onClick={onFallback}>Mit der Kamera-App fotografieren</Button><Button variant="ghost" onClick={onDone}>Zurück</Button></div>
  </div>;

  const hint = full ? `Höchstens ${maxPages} Seiten pro Dokument.` : HINTS[live.state];
  const located = live.quad && size;
  return <div className="scan-live">
    <div className="scan-live-frame">
      <video ref={video} playsInline muted autoPlay aria-label="Kamerabild" />
      {size && <svg viewBox={`0 0 ${size.width} ${size.height}`} preserveAspectRatio="xMidYMid meet" aria-hidden="true">
        {located && <polygon points={live.quad!.map(p => `${p.x},${p.y}`).join(' ')}
          className={`scan-live-quad scan-live-${live.state}`} style={{ ['--hold' as string]: live.progress }} />}
      </svg>}
      {flash > 0 && <div key={flash} className="scan-live-flash" />}
      <p className="scan-live-hint" role="status" aria-live="polite">{hint}</p>
    </div>
    <div className="scan-live-controls">
      <div className="scan-live-side">
        <button type="button" className={`scan-live-toggle${auto ? ' on' : ''}`} aria-pressed={auto} onClick={() => setAuto(a => !a)}>Automatisch</button>
        {torch !== null && <button type="button" className={`scan-live-toggle${torch ? ' on' : ''}`} aria-pressed={torch} aria-label="Licht" onClick={() => void switchTorch()}>
          <Icon name="flash" size={18} /></button>}
      </div>
      <button type="button" className="scan-live-shutter" aria-label="Seite aufnehmen" disabled={full} onClick={() => void capture(live.quad)}>
        <span style={{ ['--hold' as string]: live.state === 'hold' ? live.progress : 0 }} /></button>
      <div className="scan-live-side scan-live-done">
        <Button variant={pages ? 'primary' : 'ghost'} onClick={onDone}>{pages ? `Fertig (${pages})` : 'Zurück'}</Button>
      </div>
    </div>
  </div>;
}
