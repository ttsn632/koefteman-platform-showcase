// The owner's "Bald erhältlich" text (owner, 09.11.2026; replaced by the owner 16.11.2026, changed again 16.11.2026: Hähnchenbrust moved to 08.12.). One text for
// both places so they never differ: the red running banner at the very top and the line at the very bottom of the menu,
// under the last section and before "Alle Preise inkl. MwSt.". Temporary constant until an admin setting replaces it;
// shown only in Köfteman's shop (bound to its tenant id), so other businesses never see it. Empty text = nothing shown.
export const SOON_NOTICE_TENANT_ID = 'cafe0000-0000-4000-8000-00000000f00d';
export const SOON_NOTICE = 'Bald erhältlich: Falafel ab 20.11. · Nuggets & Spießbraten ab 27.11. · Lieferung ab 01.12. · Hähnchenbrust ab 08.12.';

export function soonNoticeText(value: string | null | undefined): string | null {
  const text = value?.trim();
  return text ? text : null;
}

export function soonNoticeFor(tenantId: string | null | undefined, value: string | null | undefined = SOON_NOTICE): string | null {
  return tenantId === SOON_NOTICE_TENANT_ID ? soonNoticeText(value) : null;
}

// While delivery is switched off for Köfteman (tenant_delivery_settings.is_enabled = false), the header switch and
// the checkout keep the delivery choice visible but greyed out and not selectable, with this note (owner, 08.11.2026). Display only: the
// server still refuses a delivery order. null = the choice is shown as before, also while delivery is unknown (null).
export const DELIVERY_SOON_NOTE = 'Lieferung ab 01.12.';
export function deliverySoonNote(tenantId: string | null | undefined, deliveryEnabled: boolean | null): string | null {
  return tenantId === SOON_NOTICE_TENANT_ID && deliveryEnabled === false ? DELIVERY_SOON_NOTE : null;
}
