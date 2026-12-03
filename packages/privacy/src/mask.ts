// Masked values for the Vorführ-Modus (docs/VORFUEHRMODUS.md): the shape a person or an identifier takes on a screen
// that may be filmed. The same shapes as the database's demo_mask_* functions (202612021902_demo_mode.sql), so a name
// reads "M***" in Usta's answer exactly as on the boards. Nothing of the value is kept beyond what the shape shows.
import type { PlaceholderKind } from './placeholders';

export function maskName(value: string): string {
  const first = [...value.normalize('NFC').trim()][0];
  return first ? `${first.toLocaleUpperCase('de')}***` : '***';
}

// The last two digits only: "+49 *** ** 12" for a German number (0176…, 176…, +49…, + 49…, 0049…), else "+** *** ** 12".
export function maskPhone(value: string): string {
  const digits = value.replace(/\D/g, '');
  if (digits.length < 4) return '***';
  const german = /^ *(?:\+\s*49|0049|0?[1-9])/.test(value);
  return `${german ? '+49' : '+**'} *** ** ${digits.slice(-2)}`;
}

export function maskedValue(kind: PlaceholderKind, value: string): string {
  switch (kind) {
    case 'customer': case 'driver': case 'staff': case 'person': return maskName(value);
    case 'phone': return maskPhone(value);
    case 'email': return '***@***';
    case 'address': return 'Straße ausgeblendet';
    case 'iban': return 'IBAN ausgeblendet';
    default: return '***';
  }
}
