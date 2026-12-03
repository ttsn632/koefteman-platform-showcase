import type { ReactNode } from 'react';
import Button from './Button';

// The foot of a form panel: status message on the left, the save button on the right. Without onSave the button
// submits the surrounding form.
export default function SaveBar({ message, saving = false, label = 'Änderungen speichern', onSave, disabled = false, extra }:
  { message?: ReactNode; saving?: boolean; label?: string; onSave?: () => void; disabled?: boolean; extra?: ReactNode }) {
  return <div className="save-bar">
    <span className="save-bar-message" role="status">{message}</span>
    {extra}
    <Button type={onSave ? 'button' : 'submit'} busy={saving} disabled={disabled} onClick={onSave}>{label}</Button>
  </div>;
}
