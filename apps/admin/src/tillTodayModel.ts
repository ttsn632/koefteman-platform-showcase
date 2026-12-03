// "Kasse heute" on the kitchen's Übersicht (docs/KUECHE_SUBDOMAIN.md, Inhaber 02.12.2026: "in übersicht muss die küche
// sehen wieviel umsatz sie täglich gemacht haben, damit sie die kasse zählen können"). The figures come from one
// narrow RPC (get_kitchen_till_today_v1, migration 202612022001_kitchen_till_today.sql): today only (from local
// midnight until now), aggregates only, counted like the HelloCash receipts (paid, not cancelled, not refunded), split
// into cash (the expected amount in the till), card (SumUp) and online. The page never asks for another day.
import type { Role } from './roleModel';

export const TILL_TODAY_RPC = 'get_kitchen_till_today_v1';
// How often the card asks again while it is open (besides every change of the live orders).
export const TILL_TODAY_REFRESH_MS = 60_000;

export type TillToday = { day: string; cashCents: number; cardCents: number; onlineCents: number; totalCents: number; orders: number; cancelled: number };

// The kitchen sees the card; the other roles have their own revenue figures (owner, admin) or no Übersicht (cashier).
export function seesTillToday(role: Role | null | undefined): boolean {
  return role === 'kitchen';
}

const cents = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;

// The RPC's answer, strictly: anything missing or malformed is null (the card says "konnte nicht geladen werden").
export function parseTillToday(value: unknown): TillToday | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const day = typeof v.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.day) ? v.day : null;
  const fields = { cashCents: cents(v.cashCents), cardCents: cents(v.cardCents), onlineCents: cents(v.onlineCents), totalCents: cents(v.totalCents),
    orders: cents(v.orders), cancelled: cents(v.cancelled) };
  if (!day || Object.values(fields).some(f => f === null)) return null;
  return { day, ...(fields as Omit<TillToday, 'day'>) };
}

// The line under the order count: "bezahlt · 1 storniert (nicht mitgezählt)" (cancellations are not in the count).
export function tillOrdersHint(till: Pick<TillToday, 'cancelled'>): string {
  return till.cancelled ? `bezahlt · ${till.cancelled} storniert (nicht mitgezählt)` : 'bezahlt, keine Stornos';
}
