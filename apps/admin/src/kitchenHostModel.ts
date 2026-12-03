// The kitchen host (docs/KUECHE_SUBDOMAIN.md): rules shared by the admin Worker (kitchenHost.ts) and the kitchen page
// (KitchenApp.tsx). The Worker enforces them; the page only follows them so nobody is offered what will be refused.

export const KITCHEN_LOGIN_PATH = '/api/kitchen/login';

// An account may use the kitchen host only when it is a member of at least one business and has the kitchen role in
// every business it belongs to. An account that is owner, admin, cashier, ... anywhere (even with kitchen elsewhere) is
// refused: a session handed out on the public kitchen host can then never carry more than kitchen rights.
export function kitchenOnly(roles: readonly (string | null | undefined)[]): boolean {
  return roles.length > 0 && roles.every(role => role === 'kitchen');
}

export const KITCHEN_LOGIN_TEXTS = {
  invalid: 'Bitte E-Mail und Passwort eingeben.',
  wrongCredentials: 'E-Mail oder Passwort ist falsch.',
  refused: 'Dieses Konto ist für die Küche nicht freigegeben.',
  unavailable: 'Die Anmeldung ist gerade nicht möglich. Bitte gleich noch einmal versuchen.',
} as const;

// "Zu viele Versuche" with the wait in whole minutes (at least one).
export function lockoutText(retryAfterSeconds: unknown): string {
  const seconds = typeof retryAfterSeconds === 'number' && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0 ? retryAfterSeconds : 60;
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return `Zu viele Anmeldeversuche. Die Anmeldung ist für ${minutes === 1 ? '1 Minute' : `${minutes} Minuten`} gesperrt.`;
}

// The message the kitchen page shows for an answer of POST /api/kitchen/login that is not a session.
export function kitchenLoginMessage(status: number, body: { error?: unknown; retryAfterSeconds?: unknown } | null): string {
  if (status === 429) return lockoutText(body?.retryAfterSeconds);
  if (status === 401) return KITCHEN_LOGIN_TEXTS.wrongCredentials;
  if (status === 403) return KITCHEN_LOGIN_TEXTS.refused;
  if (status === 400) return KITCHEN_LOGIN_TEXTS.invalid;
  return KITCHEN_LOGIN_TEXTS.unavailable;
}

// The tabs of the kitchen page, in this order: what the kitchen role has in the admin's sidebar minus "Mein
// Personalbogen" (personal data stays off the public host). Temperaturen is the HACCP log (docs/HACCP_TEMPERATUREN.md); Stempeluhr is the time clock with personal PINs (docs/ZEITERFASSUNG.md). The Theke books counter sales with cash or card: on the SumUp
// Solo when the Cloud API is switched on (the Worker allows only the Theke's checkout routes of /api/sumup here), otherwise
// typed on the terminal by hand.
// Küche is the default. The open tab is kept in the address (#uebersicht, #bestellungen, #theke, #temperaturen, #stempeluhr) so a reload or the
// return from PassPRNT lands on the same tab.
export type KitchenTab = 'overview' | 'orders' | 'theke' | 'kitchen' | 'haccp' | 'timeClock';
export const KITCHEN_TABS: readonly { view: KitchenTab; label: string; hash: string }[] = [
  { view: 'overview', label: 'Übersicht', hash: '#uebersicht' },
  { view: 'orders', label: 'Bestellungen', hash: '#bestellungen' },
  { view: 'theke', label: 'Theke', hash: '#theke' },
  { view: 'kitchen', label: 'Küche', hash: '' },
  { view: 'haccp', label: 'Temperaturen', hash: '#temperaturen' },
  { view: 'timeClock', label: 'Stempeluhr', hash: '#stempeluhr' },
];
export const KITCHEN_DEFAULT_TAB: KitchenTab = 'kitchen';
// The views the pages on the kitchen host may link to (Overview's and Operations' `allowed`).
export const KITCHEN_TAB_VIEWS: readonly KitchenTab[] = KITCHEN_TABS.map(tab => tab.view);

export function isKitchenTab(view: unknown): view is KitchenTab {
  return KITCHEN_TABS.some(tab => tab.view === view);
}

// The tab of an address hash; anything unknown (or none) is the kitchen board.
export function kitchenTabFromHash(hash: string | null | undefined): KitchenTab {
  return (hash && KITCHEN_TABS.find(tab => tab.hash && tab.hash === hash)?.view) || KITCHEN_DEFAULT_TAB;
}

export function kitchenTabHash(view: KitchenTab): string {
  return KITCHEN_TABS.find(tab => tab.view === view)?.hash ?? '';
}
