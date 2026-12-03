import { useEffect, useState } from 'react';
import { supabase } from './main';
import Panel from './ui/Panel';
import Field from './ui/Field';
import SaveBar from './ui/SaveBar';
import Button from './ui/Button';
import EmptyState from './ui/EmptyState';
import { AD_LIMITS, MAX_HASHTAGS, defaultHashtags, effectiveHashtags, hashtagText, loadAdHashtags, parseHashtags, saveAdHashtags, type AdHashtagSetting } from './adCopy';

// Einstellungen -> Werbetexte: the hashtags under the TikTok caption and the Instagram/Facebook post of the ad pack
// (tenants.ad_hashtags, docs/WERBETEXTE.md). Empty field = no hashtags; "Standard verwenden" = the business name as one tag.
export default function AdHashtagSettings({ tenantId }: { tenantId: string }) {
  const db = supabase as any;
  const [setting, setSetting] = useState<AdHashtagSetting | null>(null);
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [loadError, setLoadError] = useState('');

  function apply(next: AdHashtagSetting) { setSetting(next); setText(hashtagText(effectiveHashtags(next.stored, next.business))); }
  useEffect(() => {
    let live = true;
    setSetting(null); setLoadError(''); setMessage('');
    loadAdHashtags(db, tenantId).then(next => { if (live) apply(next); }, (error: Error) => { if (live) setLoadError(error.message); });
    return () => { live = false; };
  }, [tenantId]);

  if (loadError) return <EmptyState icon="promotions" title="Die Hashtags konnten nicht geladen werden.">{loadError}</EmptyState>;
  if (!setting) return <EmptyState compact title="Wird geladen …" />;
  const parsed = parseHashtags(text);
  const fallback = hashtagText(defaultHashtags(setting.business)) || 'keine';
  async function save(tags: string[] | null) {
    setSaving(true); setMessage('');
    try {
      const stored = await saveAdHashtags(db, tenantId, tags);
      apply({ ...setting!, stored });
      setMessage(stored ? 'Hashtags gespeichert.' : 'Standard wiederhergestellt.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Speichern fehlgeschlagen.'); }
    finally { setSaving(false); }
  }
  return <Panel className="settings-card" title="Hashtags für Werbemittel"
    description={`Stehen unter dem TikTok-Text (so viele, wie in ${AD_LIMITS.tiktokCaption} Zeichen passen, von vorne) und unter dem Instagram-/Facebook-Post (alle).`}>
    <Field label="Hashtags" error={parsed.problem ?? undefined}
      hint={`Mit Leerzeichen trennen, das # ist optional. Höchstens ${MAX_HASHTAGS}. Leer lassen für keine Hashtags. Standard: ${fallback}.`}>
      {(id, describedBy) => <textarea id={id} aria-describedby={describedBy} rows={2} value={text} disabled={saving}
        onChange={e => { setText(e.target.value); setMessage(''); }} />}
    </Field>
    <SaveBar message={message} saving={saving} disabled={!!parsed.problem} label="Hashtags speichern" onSave={() => void save(parsed.tags)}
      extra={setting.stored !== null && <Button variant="secondary" disabled={saving} onClick={() => void save(null)}>Standard verwenden</Button>} />
  </Panel>;
}
