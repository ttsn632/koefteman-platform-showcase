import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from 'react';
import Icon, { type IconName } from './Icon';

// Buttons: primary (ink, one per area), secondary (outlined), ghost (quiet), danger (destructive, always outlined in
// red so it never looks like the main action); size "lg" is the full-width card action of the operating mode.
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';
type Look = { variant?: ButtonVariant; size?: ButtonSize; block?: boolean; icon?: IconName };

export function buttonClass({ variant = 'primary', size = 'md', block = false }: Look, extra = '') {
  return ['btn', `btn-${variant}`, `btn-${size}`, block && 'btn-block', extra].filter(Boolean).join(' ');
}

function iconSize(size?: ButtonSize) {
  return size === 'lg' ? 20 : undefined;
}

export default function Button({ variant, size, block, icon, busy = false, className = '', children, disabled, type = 'button', ...rest }:
  Look & { busy?: boolean; children?: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type={type} className={buttonClass({ variant, size, block }, className)} disabled={disabled || busy} aria-busy={busy || undefined} {...rest}>
    {icon && <Icon name={icon} size={iconSize(size)} />}{busy ? 'Bitte warten …' : children}
  </button>;
}

// A link that looks like a button, e.g. "Navigation" and "Anrufen" on a delivery card.
export function ButtonLink({ variant, size, block, icon, className = '', children, ...rest }: Look & AnchorHTMLAttributes<HTMLAnchorElement>) {
  return <a className={buttonClass({ variant: variant ?? 'secondary', size, block }, className)} {...rest}>{icon && <Icon name={icon} size={iconSize(size)} />}{children}</a>;
}
