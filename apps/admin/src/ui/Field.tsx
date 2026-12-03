import { useId, type ReactNode, type SelectHTMLAttributes } from 'react';

// A labelled form control with an optional hint and error. The child is the control itself (input, textarea,
// Select); it gets the generated id unless it brings its own.
export default function Field({ label, hint, error, children, className = '' }:
  { label: ReactNode; hint?: ReactNode; error?: ReactNode; children: (id: string, describedBy: string | undefined) => ReactNode; className?: string }) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  return <div className={`field${error ? ' field-invalid' : ''} ${className}`.trim()}>
    <label className="field-label" htmlFor={id}>{label}</label>
    {children(id, describedBy)}
    {hint && <span className="field-hint" id={hintId}>{hint}</span>}
    {error && <span className="field-error" id={errorId} role="alert">{error}</span>}
  </div>;
}

export function Select({ className = '', children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <span className={`select ${className}`.trim()}><select {...rest}>{children}</select></span>;
}
