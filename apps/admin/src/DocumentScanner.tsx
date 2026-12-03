import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { detectLanguage } from '@koefteman/documents/language';
import { ocrImage, readPhoto, renderPage, scanPdf, type ScanPage } from './documentScan';
import { TESSERACT_ENGINE, ocrSupported, recognizeImage, type RecognizedText } from './documentOcr';
import LiveCapture, { liveCameraSupported } from './LiveCapture';
import { loadOpenCv } from './opencv';
import { UPLOAD_KINDS, type UploadKind } from './documentsModel';
import { ENHANCEMENTS, MAX_PAGES, defaultQuad, joinPageTexts, movePage, removePage, scanFileName, type Enhancement, type Quad } from './scanModel';
import Button from './ui/Button';
import Field from './ui/Field';
import Icon from './ui/Icon';
import Notice from './ui/Notice';
import Segmented from './ui/Segmented';
import Sheet from './ui/Sheet';
import Switch from './ui/Switch';

// "Seiten scannen" on the Belege page (docs/BELEGE.md): photograph a letter or receipt page by page with the live camera
// (the sheet's outline is shown and the page is taken by itself once the picture is steady), with the camera app, or
// choose photos. Each page is found in the photo, straightened, levelled and made readable at once; its text is
// recognized on the device from a recognition image of the page once the camera is closed. Pages can be reordered,
// removed, cropped and turned; the result goes up as one PDF. A sensitive letter is not recognized at all. Nothing
// leaves the device before upload. A scan is a Beleg (the default) or a Brief, which is never read by the AI.
export type ScanResult = { file: File; sensitive: boolean; documentType: UploadKind; text: Promise<RecognizedText | null> };
type PageText = { status: 'running' | 'done' | 'failed'; promise: Promise<string | null> };

// onUpload answers why the upload failed (the pages stay for another try) or null.
export default function DocumentScanner({ open, onClose, onUpload }: { open: boolean; onClose: () => void; onUpload: (result: ScanResult) => Promise<string | null> }) {
  const [pages, setPages] = useState<ScanPage[]>([]);
  const [texts, setTexts] = useState<Record<string, PageText['status']>>({});
  const textJobs = useRef(new Map<string, PageText & { output: Blob }>());
  const [enhancement, setEnhancement] = useState<Enhancement>('color');
  const [name, setName] = useState('');
  const [sensitive, setSensitive] = useState(false);
  const [kind, setKind] = useState<UploadKind>('receipt_unspecified');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  // The live camera is open (text recognition waits meanwhile, so the preview stays smooth).
  const [live, setLive] = useState(false);
  const camera = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  const recognize = !sensitive && ocrSupported();

  // The detector loads with the scanner, so the first page is found at once.
  useEffect(() => { if (open) loadOpenCv().catch(() => null); }, [open]);

  // Text of a page, recognized once per result image (a cropped or turned page is read again), from its recognition
  // image (gray, large, crisp), not from the page as it looks in the PDF.
  const pageText = (page: ScanPage) => ocrImage(page).then(recognizeImage);
  function startText(page: ScanPage) {
    const known = textJobs.current.get(page.id);
    if (known && known.output === page.output) return;
    const job = { status: 'running' as const, output: page.output, promise: pageText(page).then(
      text => { if (textJobs.current.get(page.id) === job) setTexts(t => ({ ...t, [page.id]: 'done' })); return text; },
      () => { if (textJobs.current.get(page.id) === job) setTexts(t => ({ ...t, [page.id]: 'failed' })); return null; }) };
    textJobs.current.set(page.id, job);
    setTexts(t => ({ ...t, [page.id]: 'running' }));
  }
  useEffect(() => { if (recognize && !live) pages.forEach(startText); }, [pages, recognize, live]);
  // Pages and their images are freed when the scanner closes.
  useEffect(() => () => pagesRef.current.forEach(free), []);

  function free(page: ScanPage) {
    URL.revokeObjectURL(page.url);
    if (!pagesRef.current.some(p => p !== page && p.source === page.source)) URL.revokeObjectURL(page.source.url);
  }
  function reset() {
    pages.forEach(free);
    textJobs.current.clear();
    setPages([]); setTexts({}); setName(''); setSensitive(false); setKind('receipt_unspecified'); setError(''); setEditing(null); setConfirmClose(false); setLive(false);
  }
  function close() {
    if (pages.length && !confirmClose) { setConfirmClose(true); return; }
    reset();
    onClose();
  }

  async function addPhotos(files: FileList | null) {
    const list = Array.from(files ?? []).filter(f => f.type.startsWith('image/') || !f.type);
    if (camera.current) camera.current.value = '';
    if (library.current) library.current.value = '';
    if (!list.length) return;
    setError('');
    const room = MAX_PAGES - pagesRef.current.length;
    if (list.length > room) setError(`Höchstens ${MAX_PAGES} Seiten pro Dokument. Weitere Seiten bitte als neues Dokument scannen.`);
    for (const [index, file] of list.slice(0, Math.max(0, room)).entries()) {
      setBusy(list.length > 1 ? `Seite ${index + 1} von ${list.length} wird aufbereitet …` : 'Seite wird aufbereitet …');
      try {
        const photo = await readPhoto(file);
        const page = await renderPage(photo.source, photo.quad, 0, enhancement);
        setPages(p => [...p, { id: crypto.randomUUID(), source: photo.source, quad: photo.quad, detected: photo.detected, turns: 0, enhancement, ...page }]);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Das Foto konnte nicht gelesen werden.');
      }
    }
    setBusy(null);
  }

  // A page from the live camera: the frame and the outline found in it (checked again on the full frame). Pages are
  // worked up one after the other in the order they were taken, while the camera goes on.
  const captures = useRef(Promise.resolve());
  const [working, setWorking] = useState(0);
  function addCapture(photo: Blob, quad: Quad | null) {
    setWorking(n => n + 1);
    captures.current = captures.current.then(async () => {
      if (pagesRef.current.length >= MAX_PAGES) return;
      try {
        const read = await readPhoto(photo, quad);
        const page = await renderPage(read.source, read.quad, 0, enhancement);
        const next = { id: crypto.randomUUID(), source: read.source, quad: read.quad, detected: read.detected, turns: 0, enhancement, ...page };
        pagesRef.current = [...pagesRef.current, next];
        setPages(p => [...p, next]);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Die Seite konnte nicht aufbereitet werden.');
      } finally {
        setWorking(n => n - 1);
      }
    });
    return captures.current;
  }

  async function changePage(id: string, change: Partial<Pick<ScanPage, 'quad' | 'turns' | 'enhancement'>>) {
    const page = pagesRef.current.find(p => p.id === id);
    if (!page) return;
    setBusy('Seite wird aufbereitet …');
    try {
      const next = { ...page, ...change };
      const rendered = await renderPage(page.source, next.quad, next.turns, next.enhancement);
      URL.revokeObjectURL(page.url);
      setPages(p => p.map(x => x.id === id ? { ...next, ...rendered } : x));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Die Seite konnte nicht geändert werden.');
    } finally {
      setBusy(null);
    }
  }
  async function setLook(next: Enhancement) {
    setEnhancement(next);
    for (const page of pagesRef.current) if (page.enhancement !== next) await changePage(page.id, { enhancement: next });
  }
  function remove(index: number) {
    const page = pages[index];
    textJobs.current.delete(page.id);
    setPages(p => removePage(p, index));
    free(page);
  }

  async function upload() {
    if (!pages.length) return;
    setBusy('PDF wird erstellt …'); setError('');
    try {
      const pdf = await scanPdf(pages);
      const file = new File([pdf], scanFileName(new Date(), name), { type: 'application/pdf' });
      // The pages' texts in their final order (a page whose text is not on its way yet is recognized now); none at all
      // for a sensitive letter. Null when no page could be read: the text then waits for the AI.
      const textOf = (p: ScanPage) => {
        const job = textJobs.current.get(p.id);
        return job && job.output === p.output ? job.promise : pageText(p).catch(() => null);
      };
      const text = sensitive || !ocrSupported() ? Promise.resolve(null) : Promise.all(pages.map(textOf)).then(list => {
        if (list.some(t => t === null) && list.every(t => !t)) return null;
        const joined = joinPageTexts(list.map(t => t ?? ''));
        return { text: joined, pages: list.length, method: 'device_ocr' as const, language: detectLanguage(joined), engine: TESSERACT_ENGINE };
      });
      const problem = await onUpload({ file, sensitive, documentType: kind, text });
      if (problem) { setError(problem); return; }
      reset();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Das PDF konnte nicht erstellt werden.');
    } finally {
      setBusy(null);
    }
  }

  const page = editing ? pages.find(p => p.id === editing) : undefined;
  const textLabel = (id: string) => sensitive ? 'Sensibel: kein Text' : !ocrSupported() ? null
    : texts[id] === 'done' ? 'Text erkannt' : texts[id] === 'failed' ? 'Text nicht erkannt' : 'Text wird erkannt …';

  const footer = page || live ? null : <>
    {confirmClose ? <div className="scan-confirm"><span>{pages.length === 1 ? 'Die gescannte Seite verwerfen?' : `${pages.length} gescannte Seiten verwerfen?`}</span>
      <Button variant="danger" onClick={close}>Verwerfen</Button><Button variant="ghost" onClick={() => setConfirmClose(false)}>Weiter scannen</Button></div>
      : <><Button variant="ghost" onClick={close}>Abbrechen</Button>
        <Button icon="upload" busy={busy === 'PDF wird erstellt …' || working > 0} disabled={!pages.length || busy !== null || working > 0} onClick={() => void upload()}>
          {pages.length > 1 ? `Als PDF hochladen (${pages.length} Seiten)` : 'Als PDF hochladen'}</Button></>}
  </>;

  return <Sheet open={open} onClose={live ? () => setLive(false) : close} title={page ? `Seite ${pages.indexOf(page) + 1} zuschneiden` : live ? `Seite ${pages.length + working + 1} aufnehmen` : 'Seiten scannen'}
    wide className="scan-sheet" footer={footer}>
    <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={e => void addPhotos(e.target.files)} />
    <input ref={library} type="file" accept="image/jpeg,image/png,image/webp,image/*" multiple hidden onChange={e => void addPhotos(e.target.files)} />
    {page ? <CornerEditor page={page} busy={busy !== null} onDone={async change => { if (change) await changePage(page.id, change); setEditing(null); }} />
      : live ? <LiveCapture pages={pages.length + working} maxPages={MAX_PAGES} onCapture={addCapture} onDone={() => setLive(false)}
        onFallback={() => { setLive(false); camera.current?.click(); }} />
      : <div className="scan-body">
        {!pages.length && <div className="scan-intro">
          <Icon name="scan" size={28} />
          <p><strong>Seite für Seite fotografieren.</strong> Brief oder Beleg auf eine dunklere Fläche legen und die Kamera darüber halten: Die Ränder werden
            erkannt und die Seite wird von selbst aufgenommen, sobald das Bild ruhig ist. Jede Seite wird sofort zugeschnitten, begradigt und lesbar
            gemacht{ocrSupported() ? '; der Text wird direkt auf diesem Gerät erkannt' : ''}.</p>
        </div>}
        {busy && busy !== 'PDF wird erstellt …' && <Notice tone="info">{busy}</Notice>}
        {!busy && working > 0 && <Notice tone="info">{working === 1 ? 'Eine Seite wird noch aufbereitet …' : `${working} Seiten werden noch aufbereitet …`}</Notice>}
        {error && <Notice tone="danger">{error}</Notice>}
        {pages.length > 0 && <ol className="scan-pages" aria-label="Gescannte Seiten">
          {pages.map((p, i) => <li key={p.id} className="scan-page">
            <button type="button" className="scan-thumb" onClick={() => setEditing(p.id)} aria-label={`Seite ${i + 1} zuschneiden`}>
              <img src={p.url} alt={`Seite ${i + 1}`} />
              {!p.detected && <span className="scan-flag">Ränder prüfen</span>}
            </button>
            <div className="scan-page-meta"><strong>Seite {i + 1}</strong>{textLabel(p.id) && <span className={`scan-text scan-text-${sensitive ? 'off' : texts[p.id] ?? 'running'}`}>{textLabel(p.id)}</span>}</div>
            <div className="scan-page-actions">
              <button type="button" className="icon-btn" aria-label={`Seite ${i + 1} nach vorne`} disabled={i === 0 || busy !== null} onClick={() => setPages(x => movePage(x, i, -1))}><Icon name="up" size={18} /></button>
              <button type="button" className="icon-btn" aria-label={`Seite ${i + 1} nach hinten`} disabled={i === pages.length - 1 || busy !== null} onClick={() => setPages(x => movePage(x, i, 1))}><Icon name="down" size={18} /></button>
              <button type="button" className="icon-btn" aria-label={`Seite ${i + 1} drehen`} disabled={busy !== null} onClick={() => void changePage(p.id, { turns: p.turns + 1 })}><Icon name="rotate" size={18} /></button>
              <button type="button" className="icon-btn" aria-label={`Seite ${i + 1} zuschneiden`} disabled={busy !== null} onClick={() => setEditing(p.id)}><Icon name="crop" size={18} /></button>
              <button type="button" className="icon-btn scan-remove" aria-label={`Seite ${i + 1} entfernen`} disabled={busy !== null} onClick={() => remove(i)}><Icon name="trash" size={18} /></button>
            </div>
          </li>)}
        </ol>}
        <div className="scan-add">
          <Button icon="camera" variant={pages.length ? 'secondary' : 'primary'} disabled={busy !== null || pages.length >= MAX_PAGES}
            onClick={() => liveCameraSupported() ? setLive(true) : camera.current?.click()}>
            {pages.length ? 'Nächste Seite fotografieren' : 'Seite fotografieren'}</Button>
          <Button variant="ghost" disabled={busy !== null || pages.length >= MAX_PAGES} onClick={() => library.current?.click()}>Fotos auswählen</Button>
        </div>
        <div className="scan-options">
          {pages.length > 0 && <div className="scan-look"><span>Darstellung</span>
            <Segmented label="Darstellung der Seiten" options={ENHANCEMENTS} value={enhancement} onChange={look => void setLook(look)} /></div>}
          {pages.length > 0 && <Field label="Name (optional)" hint="Sonst „Scan“ mit Datum und Uhrzeit.">
            {id => <input id={id} value={name} maxLength={120} placeholder={scanFileName(new Date()).replace(/\.pdf$/, '')} onChange={e => setName(e.target.value)} />}</Field>}
          <div className="scan-look"><span>Art</span><Segmented label="Art des Scans" options={UPLOAD_KINDS} value={kind} onChange={setKind} /></div>
          {/* Before the first page if the letter is sensitive: then no page is ever recognized. */}
          <Switch label="Sensibel" checked={sensitive} onChange={e => setSensitive(e.target.checked)}
            description="Gesundheit, Religion, Gewerkschaft, Strafsachen (z. B. Krankmeldung, Bußgeldbescheid): kein Text wird erkannt, nie mit KI ausgelesen." />
        </div>
      </div>}
  </Sheet>;
}

// Drag the four corners onto the sheet's corners; turn; or use the whole photo.
function CornerEditor({ page, busy, onDone }: { page: ScanPage; busy: boolean;
  onDone: (change: Partial<Pick<ScanPage, 'quad' | 'turns' | 'enhancement'>> | null) => void }) {
  const { width, height } = page.source;
  const [quad, setQuad] = useState<Quad>(page.quad);
  const [turns, setTurns] = useState(page.turns);
  const [look, setLook] = useState(page.enhancement);
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<number | null>(null);
  const handle = Math.max(width, height) / 34;

  function move(e: ReactPointerEvent<SVGSVGElement>) {
    if (drag.current === null || !svg.current) return;
    const box = svg.current.getBoundingClientRect();
    const x = Math.min(width, Math.max(0, (e.clientX - box.left) / box.width * width));
    const y = Math.min(height, Math.max(0, (e.clientY - box.top) / box.height * height));
    setQuad(q => q.map((p, i) => i === drag.current ? { x, y } : p) as Quad);
  }
  const changed = turns !== page.turns || look !== page.enhancement || quad.some((p, i) => p.x !== page.quad[i].x || p.y !== page.quad[i].y);

  return <div className="scan-editor">
    <p className="scan-editor-hint">Die vier Punkte auf die Ecken des Blatts ziehen.</p>
    <div className="scan-editor-frame">
      <img src={page.source.url} alt="" draggable={false} />
      <svg ref={svg} viewBox={`0 0 ${width} ${height}`} onPointerMove={move} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
        <polygon points={quad.map(p => `${p.x},${p.y}`).join(' ')} className="scan-quad" />
        {quad.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={handle} className="scan-handle" role="slider" tabIndex={0}
          aria-label={['Ecke oben links', 'Ecke oben rechts', 'Ecke unten rechts', 'Ecke unten links'][i]}
          aria-valuetext={`${Math.round(p.x)}, ${Math.round(p.y)}`}
          onKeyDown={e => {
            const step = Math.max(width, height) / 100, d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
            if (!d) return;
            e.preventDefault();
            setQuad(q => q.map((c, j) => j === i ? { x: Math.min(width, Math.max(0, c.x + d[0])), y: Math.min(height, Math.max(0, c.y + d[1])) } : c) as Quad);
          }}
          onPointerDown={e => { drag.current = i; svg.current?.setPointerCapture(e.pointerId); e.preventDefault(); }} />)}
      </svg>
    </div>
    <div className="scan-editor-tools">
      <Button variant="secondary" size="sm" icon="rotate" onClick={() => setTurns(t => t + 1)}>Drehen{turns % 4 ? ` (${(turns % 4) * 90}°)` : ''}</Button>
      <Button variant="ghost" size="sm" onClick={() => setQuad(defaultQuad(width, height))}>Ganzes Foto</Button>
      <Button variant="ghost" size="sm" onClick={() => setQuad(page.quad)}>Zurücksetzen</Button>
    </div>
    <Segmented label="Darstellung dieser Seite" options={ENHANCEMENTS} value={look} onChange={setLook} />
    <div className="scan-editor-actions">
      <Button variant="ghost" disabled={busy} onClick={() => onDone(null)}>Abbrechen</Button>
      <Button icon="check" busy={busy} onClick={() => onDone(changed ? { quad, turns, enhancement: look } : null)}>Übernehmen</Button>
    </div>
  </div>;
}
