// The refusal of a confirmed card of Usta in Angebote, Treueprogramm or Liefergebiet as the line the card shows (stale or
// the page's own message). Kept apart from changeAgentModel.ts so the chat's message types stay free of the settings
// pages' models (loyaltyModel imports @koefteman/database), which the admin's light module tests load without packages.
import { promotionError } from './promotionModel';
import { loyaltyError } from './loyaltyModel';
import { deliveryErrorMessage, type ZoneForm } from './deliverySettingsModel';
import type { ChangeCard } from './changeAgentModel';

const isRecord = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
type DbError = { code?: string; hint?: string; message?: string; details?: string | null } | null | undefined;
const HINTS: Record<string, string> = {
  agent_off: 'Usta ist für diesen Bereich inzwischen ausgeschaltet. Nichts geändert.',
  role_not_released: 'Deine Rolle darf das über Usta nicht. Nichts geändert.',
  read_only: 'Deine Rolle darf hier über Usta nur lesen. Nichts geändert.',
  owner_only: 'Löschen nimmt nur der Inhaber an. Nichts geändert.',
  referral: 'Angebote des Empfehlungsprogramms werden nur unter Marketing → Empfehlungen geändert. Nichts geändert.',
  code_needed: 'Ein neuer Coupon braucht seinen Code. Nichts geändert.',
  invalid_minutes: 'Wartezeiten sind 1 bis 240 Minuten. Nichts geändert.',
};
// A refusal of the card's call: stale when the "Vorher" is no longer stored (or the thing is gone), else the line to show.
export function changeError(card: ChangeCard, error: DbError): { stale: boolean; message: string } {
  if (error?.hint === 'stale' || error?.code === 'P0002') return { stale: true, message: '' };
  if (error?.hint && HINTS[error.hint]) return { stale: false, message: HINTS[error.hint] };
  if (!error) return { stale: false, message: 'Speichern hat nicht geklappt. Bitte erneut versuchen.' };
  const e = { code: error.code, message: error.message };
  if (card.proposal.area === 'promotions') return { stale: false, message: promotionError(e) };
  if (card.proposal.area === 'loyalty') return { stale: false, message: loyaltyError(e) };
  if (card.proposal.call.fn === 'usta_save_delivery_settings_v1') {
    const zones = (isRecord(card.proposal.call.args.p_settings) && Array.isArray(card.proposal.call.args.p_settings.zones) ? card.proposal.call.args.p_settings.zones : [])
      .map((z: any) => ({ id: '', name: typeof z?.name === 'string' ? z.name : '', postal_codes: '', delivery_fee: '', minimum_order: '', is_active: true }) as ZoneForm);
    return { stale: false, message: deliveryErrorMessage({ code: error.code, message: error.message, details: error.details ?? null }, zones) };
  }
  return { stale: false, message: error.code === '42501' ? 'Nur Inhaber und Admins eines aktiven Betriebs dürfen das ändern.' : 'Speichern hat nicht geklappt. Bitte erneut versuchen.' };
}
