import { useRef, useState } from 'react';
import { matchImageFiles, suggestedFileName, type OptionImageTarget } from './optionImageModel';
import { PHOTO_ACCEPT, photoUrl, productImageOf, saveProductImage, type PhotoDb, type PhotoDraft, type ProductImageColumns } from './productImage';
import { photoDraftFromFile } from './productImageFile';
import Button from './ui/Button';
import Notice from './ui/Notice';
import Sheet from './ui/Sheet';

// Images of option items under Sortiment → Extras & Optionen (docs/OPTION_RULES.md, "Bilder der Optionen"). The image
// of an option is the photo of its product (docs/PRODUKTFOTOS.md): uploading, replacing and removing go through the
// media library and set_product_image_v1 (owners and admins, audited), take effect at once and show everywhere the
// product is shown. A square image on white is kept whole (the largest centred crops). Without an image the option is
// a text tile in the shop, at the Theke and at the kitchen counter.

export type OptionImageProduct = { id: string; name: string } & ProductImageColumns;
// Draws a chosen file into a photo draft (browser canvas); replaced in tests.
export type DraftFromFile = (file: File) => Promise<PhotoDraft>;

export async function setOptionImage(db: PhotoDb, tenantId: string, productId: string, file: File | null, draftFrom: DraftFromFile = photoDraftFromFile) {
  await saveProductImage(db, tenantId, productId, file ? await draftFrom(file) : { kind: 'remove' });
}

// The image of one option in the editor's table: the square crop (or "Kein Bild"), and for owners and admins
// Hochladen / Ersetzen / Entfernen.
export function OptionImageCell({ db, tenantId, product, canEdit, onChanged, draftFrom }: {
  db: PhotoDb; tenantId: string; product: OptionImageProduct | undefined; canEdit: boolean; onChanged: () => void | Promise<void>; draftFrom?: DraftFromFile;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const image = productImageOf(product);
  async function change(file: File | null) {
    if (!product) return;
    setBusy(true); setProblem('');
    try { await setOptionImage(db, tenantId, product.id, file, draftFrom); await onChanged(); }
    catch (e) { setProblem(e instanceof Error ? e.message : 'Das Bild konnte nicht gespeichert werden.'); }
    finally { setBusy(false); }
  }
  const name = product?.name ?? '';
  return <div className="option-image-cell">
    <span className="option-image-thumb">{image ? <img src={photoUrl(db, image.square)} alt={`Bild ${name}`} width={48} height={48} loading="lazy" /> : <span>Kein Bild</span>}</span>
    {canEdit && product && <span className="option-image-actions">
      <input ref={input} type="file" accept={PHOTO_ACCEPT} hidden aria-label={`Bild für ${name} wählen`}
        onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void change(file); }} />
      <Button variant="ghost" size="sm" busy={busy} onClick={() => input.current?.click()}>{image ? 'Ersetzen' : 'Hochladen'}</Button>
      {image && !busy && <Button variant="ghost" size="sm" aria-label={`Bild von ${name} entfernen`} onClick={() => void change(null)}>Entfernen</Button>}
    </span>}
    {problem && <small className="option-image-problem" role="alert">{problem}</small>}
  </div>;
}

type Result = { file: string; name: string; ok: boolean; message?: string };
// Several image files at once, assigned by file name: "sumak-zwiebel.png" → the option "Sumak-Zwiebel". Shows what
// goes where (and which image it replaces) and the files it does not assign, then saves the assigned ones one by one.
export function OptionImageBulk({ open, onClose, db, tenantId, targets, products, onChanged, draftFrom }: {
  open: boolean; onClose: () => void; db: PhotoDb; tenantId: string; targets: OptionImageTarget[]; products: OptionImageProduct[];
  onChanged: () => void | Promise<void>; draftFrom?: DraftFromFile;
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [saving, setSaving] = useState(false);
  const [results, setResults] = useState<Result[]>([]);
  const { matched, unmatched } = matchImageFiles(files, targets);
  const byId = new Map(products.map(p => [p.id, p]));
  const missing = targets.filter(t => !productImageOf(byId.get(t.productId)) && !matched.some(m => m.productId === t.productId));
  const close = () => { if (!saving) { setFiles([]); setResults([]); onClose(); } };
  async function save() {
    setSaving(true);
    const done: Result[] = [];
    for (const m of matched) {
      try { await setOptionImage(db, tenantId, m.productId, m.file, draftFrom); done.push({ file: m.file.name, name: m.name, ok: true }); }
      catch (e) { done.push({ file: m.file.name, name: m.name, ok: false, message: e instanceof Error ? e.message : 'nicht gespeichert' }); }
      setResults([...done]);
    }
    setFiles([]); setSaving(false);
    await onChanged();
  }
  return <Sheet open={open} onClose={close} wide side="right" title="Bilder per Dateiname zuordnen"
    footer={requestClose => <div className="option-group-footer"><span className="option-group-footer-actions">
      <Button variant="ghost" onClick={requestClose}>{results.length ? 'Schließen' : 'Abbrechen'}</Button>
      <Button busy={saving} disabled={!matched.length} onClick={() => void save()}>{matched.length === 1 ? '1 Bild speichern' : matched.length ? `${matched.length} Bilder speichern` : 'Bilder speichern'}</Button>
    </span></div>}>
    <div className="option-image-bulk">
      <p className="option-group-note">Mehrere Bilder auf einmal hochladen. Jede Datei wird der Option zugeordnet, deren Name sie trägt: Kleinbuchstaben,
        Bindestrich statt Leerzeichen, ß als ss, Umlaute als ae/oe/ue oder ohne e (z. B. „sumak-zwiebel.png“ für Sumak-Zwiebel, „knoblauchsosse.png“
        für Knoblauchsoße). Am besten quadratisch auf weißem Hintergrund. Das Bild gehört zum Produkt der Option und ersetzt dessen Foto überall.</p>
      <label className="option-image-pick">
        <input type="file" accept={PHOTO_ACCEPT} multiple disabled={saving} aria-label="Bilddateien wählen"
          onChange={e => { setFiles(Array.from(e.target.files ?? [])); setResults([]); e.target.value = ''; }} />
      </label>
      {matched.length > 0 && <section><h3>Wird zugeordnet</h3><ul className="option-image-list">{matched.map(m =>
        <li key={m.file.name}><code>{m.file.name}</code> → <strong>{m.name}</strong>{productImageOf(byId.get(m.productId)) && <small> ersetzt das vorhandene Bild</small>}</li>)}</ul></section>}
      {unmatched.length > 0 && <section><h3>Nicht zugeordnet</h3><ul className="option-image-list option-image-unmatched">{unmatched.map(u =>
        <li key={u.file.name}><code>{u.file.name}</code> <small>{u.reason}</small></li>)}</ul></section>}
      {results.length > 0 && <section><h3>Gespeichert</h3><ul className="option-image-list">{results.map(r =>
        <li key={r.file}>{r.ok ? '✓' : '✕'} <strong>{r.name}</strong> <code>{r.file}</code>{r.message && <small> {r.message}</small>}</li>)}</ul></section>}
      {results.some(r => !r.ok) && <Notice tone="danger">Nicht alle Bilder wurden gespeichert.</Notice>}
      {missing.length > 0 && <section><h3>Noch ohne Bild</h3><ul className="option-image-list">{missing.map(t =>
        <li key={t.productId}>{t.name} <small>{suggestedFileName(t.name)}</small></li>)}</ul></section>}
      {!targets.length && <p className="option-group-note">Noch keine Optionen mit Produkt.</p>}
    </div>
  </Sheet>;
}
