import { FIELD_BY_NAME } from './staffModel';
import { childrenOf, countryOptions, type StaffDraft, type StaffInput } from './staffUiModel';
import Field, { Select } from './ui/Field';

// One input of the Personalbogen (docs/PERSONALBOGEN.md), for "Mein Personalbogen" and the owner's sheets: the control
// that fits the field's kind (staffModel.ts STAFF_FIELDS), the Worker's error for it, and for a masked field (Steuer-ID,
// SV-Nummer, IBAN on the employee's own form) the stored value only as its last 4 characters in the hint, with an
// empty input: typing overwrites it, nothing reads it back in full.
export default function StaffField({ name, draft, onChange, error, stored, disabled = false }:
  { name: string; draft: StaffDraft; onChange: (name: string, value: StaffInput) => void; error?: string; stored?: string | null; disabled?: boolean }) {
  const f = FIELD_BY_NAME.get(name);
  if (!f) return null;
  const value = draft[name];
  const text = typeof value === 'string' ? value : '';
  const optional = f.required === false && f.who === 'employee';
  const label = optional ? `${f.label} (freiwillig)` : f.label;
  const set = (v: StaffInput) => onChange(name, v);
  const hint = f.masked && stored ? `Gespeichert: ${stored}. Zum Ändern neu eingeben.` : f.who === 'employer' ? f.hint : undefined;

  if (f.kind === 'bool' && f.store === 'plain') {
    return <div className={`field staff-check${error ? ' field-invalid' : ''}`}>
      <label className="staff-check-row"><input type="checkbox" checked={value === true} disabled={disabled} onChange={e => set(e.target.checked)} />{label}</label>
      {error && <span className="field-error" role="alert">{error}</span>}
    </div>;
  }
  if (f.kind === 'dates') {
    const count = childrenOf(draft);
    if (!count) return null;
    const dates = Array.isArray(value) ? value : [];
    return <fieldset className={`field staff-dates${error ? ' field-invalid' : ''}`} disabled={disabled}>
      <legend className="field-label">{label}</legend>
      <div className="staff-dates-list">{Array.from({ length: count }, (_, i) => <input key={i} type="date" aria-label={`Geburtsdatum Kind ${i + 1}`}
        value={dates[i] ?? ''} onChange={e => { const next = [...dates]; while (next.length < count) next.push(''); next[i] = e.target.value; set(next.slice(0, count)); }} />)}</div>
      {error && <span className="field-error" role="alert">{error}</span>}
    </fieldset>;
  }
  return <Field label={label} hint={hint} error={error}>{(id, describedBy) => {
    const common = { id, 'aria-describedby': describedBy, disabled, 'data-field': name };
    switch (f.kind) {
      case 'enum':
        return <Select {...common} value={text} onChange={e => set(e.target.value)}>
          <option value="">Bitte wählen</option>
          {Object.entries(f.options ?? {}).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </Select>;
      case 'bool':
        return <Select {...common} value={text} onChange={e => set(e.target.value)}>
          <option value="">Bitte wählen</option><option value="true">Ja</option><option value="false">Nein</option>
        </Select>;
      case 'country':
        return <Select {...common} value={text} onChange={e => set(e.target.value)}>
          <option value="">Bitte wählen</option>
          {countryOptions().map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
        </Select>;
      case 'date':
        return <input {...common} type="date" value={text} onChange={e => set(e.target.value)} />;
      case 'number':
        return <input {...common} inputMode="decimal" value={text} onChange={e => set(e.target.value)} />;
      default:
        return <input {...common} type={f.kind === 'phone' ? 'tel' : 'text'} maxLength={f.maxLength ?? (f.kind === 'iban' ? 42 : 40)}
          inputMode={f.kind === 'taxId' ? 'numeric' : undefined} autoComplete={f.masked ? 'off' : undefined} spellCheck={false}
          placeholder={f.masked && stored ? 'Neu eingeben, um zu ändern' : undefined} value={text} onChange={e => set(e.target.value)} />;
    }
  }}</Field>;
}
