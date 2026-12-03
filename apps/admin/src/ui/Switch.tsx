import type { InputHTMLAttributes, ReactNode } from 'react';

// On/off for a setting that applies at once or with the form (instead of a bare checkbox). A real checkbox with
// role="switch", so keyboard, forms and screen readers keep working.
export default function Switch({ label, description, className = '', ...input }:
  { label: ReactNode; description?: ReactNode } & Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  return <label className={`switch ${className}`.trim()}>
    <input type="checkbox" role="switch" {...input} />
    <span className="switch-track" aria-hidden="true" />
    <span className="switch-text"><span>{label}</span>{description && <small>{description}</small>}</span>
  </label>;
}
