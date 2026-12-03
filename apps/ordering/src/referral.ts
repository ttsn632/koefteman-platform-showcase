// Freunde werben in the shop (migrations 202610241401 and 202610241901, docs/EMPFEHLUNGEN.md). The database decides
// every claim and reward; these helpers keep the invitation code of a link until the visitor has an account, claim it
// once signed in (before the first order, so that order can qualify), show the customer's own code, link, invites and
// rewards, and share the link. Nothing here shows data of another person: the server sends only dates and statuses.
import { clearPendingReferral, readPendingReferral, readReferralPrompt, referralDeviceId, savePendingReferral, saveReferralPrompt, REFERRAL_CODE_PATTERN, REFERRAL_PROMPT_STORAGE_KEY } from './shopStorage';

type Storage = Parameters<typeof readPendingReferral>[0];
type Rpc = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> };
// A reward coupon of the program (202611181401): what it gives, its own conditions (minimum goods value, combinable,
// end of the promotion) and the products it is for (empty: no single product, e.g. a category or the whole cart).
export type ReferralReward = { label: string; type: string; percent: number | null; amountCents: number | null;
  minOrderCents: number; combinable: boolean; endsAt: string | null; rewardPercent: number | null; productIds: string[] };
// The account offer (offer for every customer account, once): its coupon, its status and its personal code (null
// until the customer takes it, take_member_offer_v1).
export type MemberOffer = ReferralReward & { status: 'available' | 'redeemed' | 'unavailable'; code: string | null };
export type InviteStatus = 'pending' | 'review' | 'rewarded' | 'closed';
export type OwnReward = { id: string; recipient: 'referrer' | 'invitee'; code: string | null; label: string;
  status: 'held' | 'available' | 'redeemed' | 'unavailable' | 'revoked' | 'rejected'; createdAt: string; reward: ReferralReward | null };
export type MyReferral = {
  enabled: boolean; signedIn: boolean; minOrderCents: number; referrerReward: ReferralReward | null; inviteeReward: ReferralReward | null;
  code: string | null; invites: { claimedAt: string; status: InviteStatus }[]; rewards: OwnReward[];
  referredBy: { status: string; claimedAt: string } | null;
  // The brake: at most maxRewardsPerPeriod rewards per referrer in rewardPeriodDays days (null: no brake).
  maxRewardsPerPeriod: number | null; rewardPeriodDays: number | null;
  // The account offer's coupon (for the terms page and guests) and, signed in, this account's offer.
  memberReward: ReferralReward | null; memberOffer: MemberOffer | null;
};

export const REFERRAL_PARAM = 'ref';
const text = (v: unknown) => (typeof v === 'string' ? v : '');
const intOrNull = (v: unknown) => (Number.isInteger(v) ? v as number : null);
const INVITE_STATUSES: InviteStatus[] = ['pending', 'review', 'rewarded', 'closed'];
const REWARD_STATUSES: OwnReward['status'][] = ['held', 'available', 'redeemed', 'unavailable', 'revoked', 'rejected'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((id): id is string => typeof id === 'string' && UUID.test(id)) : []);
function rewardInfo(raw: any): ReferralReward | null {
  return raw && typeof raw === 'object' ? { label: text(raw.label), type: text(raw.type), percent: typeof raw.percent === 'number' ? raw.percent : null, amountCents: intOrNull(raw.amountCents),
    minOrderCents: intOrNull(raw.minOrderCents) ?? 0, combinable: raw.combinable === true, endsAt: typeof raw.endsAt === 'string' && raw.endsAt ? raw.endsAt : null,
    rewardPercent: typeof raw.rewardPercent === 'number' ? raw.rewardPercent : null, productIds: ids(raw.productIds) } : null;
}
const MEMBER_STATUSES: MemberOffer['status'][] = ['available', 'redeemed', 'unavailable'];
export function toMemberOffer(raw: any): MemberOffer | null {
  const info = rewardInfo(raw);
  if (!info || !MEMBER_STATUSES.includes(raw.status)) return null;
  return { ...info, status: raw.status, code: raw.status === 'available' && typeof raw.code === 'string' && raw.code ? raw.code : null };
}
export function toMyReferral(raw: any): MyReferral {
  return {
    enabled: raw?.enabled === true, signedIn: raw?.signedIn === true, minOrderCents: intOrNull(raw?.minOrderCents) ?? 0,
    referrerReward: rewardInfo(raw?.referrerReward), inviteeReward: rewardInfo(raw?.inviteeReward),
    code: typeof raw?.code === 'string' && REFERRAL_CODE_PATTERN.test(raw.code) ? raw.code : null,
    // Only date and status per invite, whatever else a response might carry.
    invites: Array.isArray(raw?.invites) ? raw.invites.filter((i: any) => INVITE_STATUSES.includes(i?.status)).map((i: any) => ({ claimedAt: text(i.claimedAt), status: i.status })) : [],
    rewards: Array.isArray(raw?.rewards) ? raw.rewards.filter((g: any) => typeof g?.id === 'string' && REWARD_STATUSES.includes(g.status))
      .map((g: any) => ({ id: g.id, recipient: g.recipient === 'invitee' ? 'invitee' : 'referrer', code: typeof g.code === 'string' ? g.code : null, label: text(g.label), status: g.status, createdAt: text(g.createdAt), reward: rewardInfo(g) })) : [],
    referredBy: raw?.referredBy && typeof raw.referredBy === 'object' ? { status: text(raw.referredBy.status), claimedAt: text(raw.referredBy.claimedAt) } : null,
    maxRewardsPerPeriod: (intOrNull(raw?.maxRewardsPerPeriod) ?? 0) > 0 ? raw.maxRewardsPerPeriod : null,
    rewardPeriodDays: (intOrNull(raw?.rewardPeriodDays) ?? 0) > 0 ? raw.rewardPeriodDays : null,
    memberReward: rewardInfo(raw?.memberReward), memberOffer: toMemberOffer(raw?.memberOffer),
  };
}

// The code of an invitation link (?ref=CODE), upper case, or null.
export function referralParam(search: string): string | null {
  const code = new URLSearchParams(search).get(REFERRAL_PARAM)?.trim().toUpperCase() ?? '';
  return REFERRAL_CODE_PATTERN.test(code) ? code : null;
}
// Opening an invitation link: the code is kept for the registration and the address loses ?ref (not bookmarked or
// shared on by accident). Returns the address to replace the current one with, or null without a valid code.
export function captureReferral(href: string, storage: Storage): string | null {
  const url = new URL(href);
  const code = referralParam(url.search);
  if (!url.searchParams.has(REFERRAL_PARAM)) return null;
  if (code) try { savePendingReferral(storage, code); } catch { /* storage blocked: the link still opens the account page */ }
  url.searchParams.delete(REFERRAL_PARAM);
  return url.pathname + (url.search ? url.search : '') + url.hash;
}
export const referralLink = (origin: string, code: string) => `${origin.replace(/\/+$/, '')}/?${REFERRAL_PARAM}=${encodeURIComponent(code)}`;
export const pendingReferral = (storage: Storage) => { try { return readPendingReferral(storage); } catch { return null; } };
// Where the sign-up confirmation e-mail leads: with a pending invitation its link, so the code is kept again when the
// e-mail opens in another browser than the one that registered.
export function signupRedirect(origin: string, storage: Storage) {
  const code = pendingReferral(storage);
  return code ? referralLink(origin, code) : `${origin.replace(/\/+$/, '')}/`;
}
const deviceId = (storage: Storage) => { try { return referralDeviceId(storage); } catch { return null; } };

// null when the program cannot be loaded; the account then shows no "Freunde werben". Without the device id (guests
// and every account load) the server notes no signals and no device id is written.
export async function loadMyReferral(db: Rpc, tenantId: string, storage: Storage, withDevice: boolean): Promise<MyReferral | null> {
  try {
    const { data, error } = await db.rpc('get_my_referral_v1', { p_tenant_id: tenantId, p_device_id: withDevice ? deviceId(storage) : null });
    return error ? null : toMyReferral(data);
  } catch { return null; }
}
// Opening "Freunde werben": only then, and only while the program is on, the device id is written and sent. Keeps the
// loaded program when the call fails.
export async function openMyReferral(db: Rpc, tenantId: string, storage: Storage, current: MyReferral | null): Promise<MyReferral | null> {
  if (!current?.enabled || !current.signedIn) return current;
  return (await loadMyReferral(db, tenantId, storage, true)) ?? current;
}

export const REFERRAL_NOT_AVAILABLE = 'Diese Empfehlung kann für dieses Konto nicht genutzt werden.';
export type ClaimOutcome = { claimed: boolean; message: string };
export function claimMessage(data: any, money: (cents: number) => string): ClaimOutcome {
  if (data?.claimed === true) {
    const min = intOrNull(data.minOrderCents) ?? 0;
    return { claimed: true, message: `Einladung angenommen. Sobald deine erste Bestellung${min > 0 ? ` ab ${money(min)}` : ''} abgeholt ist, bekommt dein Freund seine Belohnung.` };
  }
  if (data?.reason === 'unknown_code') return { claimed: false, message: 'Dieser Einladungscode ist nicht (mehr) gültig.' };
  if (data?.reason === 'disabled') return { claimed: false, message: 'Freunde werben ist gerade nicht aktiv.' };
  return { claimed: false, message: REFERRAL_NOT_AVAILABLE };
}
// Claims the code of an invitation link for the signed-in customer, once: the stored code is removed after the
// server's answer (claimed or refused); on a network or auth error it stays for the next attempt. The device id is
// written and sent only while the program is on. Concurrent callers (account page and checkout) share one request.
// null when there is nothing to claim or no answer.
let running: Promise<ClaimOutcome | null> | null = null;
export function claimPendingReferral(db: Rpc, tenantId: string, storage: Storage, money: (cents: number) => string): Promise<ClaimOutcome | null> {
  const code = pendingReferral(storage);
  if (!code) return Promise.resolve(null);
  if (running) return running;
  running = (async () => {
    try {
      const program = await loadMyReferral(db, tenantId, storage, false);
      if (!program) return null;
      const { data, error } = await db.rpc('claim_referral_v1', { p_tenant_id: tenantId, p_code: code, p_device_id: program.enabled ? deviceId(storage) : null });
      if (error) return null;
      try { clearPendingReferral(storage); } catch { /* storage blocked */ }
      return claimMessage(data, money);
    } catch { return null; }
    finally { running = null; }
  })();
  return running;
}

// Mein Konto: an invitation link opened before is claimed first, then the own program loads (without the device id).
export async function loadAccountReferral(db: Rpc, tenantId: string, storage: Storage, money: (cents: number) => string) {
  const claim = await claimPendingReferral(db, tenantId, storage, money);
  return { claim, program: await loadMyReferral(db, tenantId, storage, false) };
}
// The checkout claims a pending invitation before the order is created, so this first order can qualify; the order
// is placed whether or not there was anything to claim.
export async function claimBeforeOrder<T>(db: Rpc, tenantId: string, storage: Storage, money: (cents: number) => string, placeOrder: () => PromiseLike<T>): Promise<T> {
  await claimPendingReferral(db, tenantId, storage, money);
  return placeOrder();
}

export function rewardText(reward: ReferralReward | null, money: (cents: number) => string) {
  if (!reward) return '';
  if (reward.label) return reward.label;
  if (reward.percent !== null) return `${reward.percent} % Rabatt`;
  if (reward.amountCents !== null) return `${money(reward.amountCents)} Rabatt`;
  return 'eine Belohnung';
}
export const INVITE_TEXT: Record<InviteStatus, string> = { pending: 'Wartet auf die erste Bestellung', review: 'Wird vom Restaurant geprüft',
  rewarded: 'Belohnt', closed: 'Ohne Belohnung' };
export function ownRewardText(g: OwnReward) {
  switch (g.status) {
    case 'available': return `Code ${g.code} – an der Kasse eingeben`;
    case 'redeemed': return 'Eingelöst';
    case 'held': return 'Wird vom Restaurant geprüft';
    case 'unavailable': return 'Derzeit nicht einlösbar';
    case 'revoked': return 'Widerrufen';
    default: return 'Abgelehnt';
  }
}
export function shareMessage(info: Pick<MyReferral, 'minOrderCents' | 'inviteeReward'>, shopName: string, money: (cents: number) => string) {
  const welcome = info.inviteeReward ? ` Du bekommst ${rewardText(info.inviteeReward, money)}.` : '';
  return `Bestell bei ${shopName || 'uns'}: Registriere dich mit meinem Link${info.minOrderCents > 0 ? ` und bestelle ab ${money(info.minOrderCents)}` : ''}.${welcome}`;
}
// "Per WhatsApp teilen": a short ready-made message with the own link, last so WhatsApp shows its preview. The
// friend's welcome reward is named only when the restaurant has one; the referrer's own reward and the minimum order
// stay out (that is the referrer's business, the account page explains it). Same wording for every restaurant: the
// shop's name, else its address. No emoji: WhatsApp's click-to-chat pages turn emoji and other symbols outside the
// usual letters into "�" (wa.me in the message itself, api.whatsapp.com in its preview).
export function whatsAppText(info: Pick<MyReferral, 'inviteeReward'>, shopName: string, link: string, money: (cents: number) => string) {
  let host = '';
  try { host = new URL(link).host.replace(/^www\./, ''); } catch { /* not a full address: the text works without it */ }
  const shop = shopName.trim() || host || 'uns';
  const welcome = info.inviteeReward ? ` Zur Begrüßung bekommst du ${rewardText(info.inviteeReward, money)}.` : '';
  return `Hol dir was Leckeres bei ${shop}!${welcome} Registrier dich über meinen Link und bestell${host ? ` auf ${host}` : ''}: ${link}`;
}
// Opens WhatsApp (app on the phone, WhatsApp Web on a computer) with the text ready to send to a chosen contact.
// api.whatsapp.com/send, not wa.me: wa.me redirects there and replaces emoji in the text with "�" on the way, so a
// shop name with one would arrive broken. Nothing goes through the shop's server and nothing is tracked.
export const whatsAppShareUrl = (text: string) => `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
type ShareNavigator = { share?: (data: { title?: string; text?: string; url?: string }) => Promise<void>; clipboard?: { writeText(text: string): Promise<void> } };
// The device's share sheet (Web Share API), else the link to the clipboard. 'cancelled' when the customer closed the sheet.
export async function shareReferral(nav: ShareNavigator, data: { title: string; text: string; url: string }): Promise<'shared' | 'copied' | 'cancelled' | 'failed'> {
  if (typeof nav.share === 'function') {
    try { await nav.share(data); return 'shared'; }
    catch (error) { if ((error as { name?: string })?.name === 'AbortError') return 'cancelled'; }
  }
  return copyText(nav, data.url);
}
export async function copyText(nav: ShareNavigator, value: string): Promise<'copied' | 'failed'> {
  try { if (!nav.clipboard) return 'failed'; await nav.clipboard.writeText(value); return 'copied'; } catch { return 'failed'; }
}

// --- The 2-€ offer in the shop (docs/EMPFEHLUNGEN.md, "Angebot im Shop") ---------------------------------------------
// What the shop's banner offers a signed-in customer while the program is on: the welcome reward of a referred friend
// (available, with its code) first, else the account offer (once per account, its code comes when taken). Only with a
// product of the coupon that the shop sells; null otherwise (the account page still shows a welcome code).
export type ShopOffer = { kind: 'welcome' | 'member'; code: string | null; label: string; reward: ReferralReward; productId: string };
export function shopOffer(info: MyReferral | null, sells: (productId: string) => boolean): ShopOffer | null {
  if (!info?.enabled || !info.signedIn) return null;
  const welcome = info.rewards.find(g => g.recipient === 'invitee' && g.status === 'available' && g.code && g.reward);
  if (welcome) {
    const productId = welcome.reward!.productIds.find(sells);
    return productId ? { kind: 'welcome', code: welcome.code, label: welcome.label || welcome.reward!.label, reward: welcome.reward!, productId } : null;
  }
  // A referred friend whose welcome reward is used up, held or gone gets no account offer (the server sends none).
  const member = info.memberOffer;
  if (member?.status !== 'available') return null;
  const productId = member.productIds.find(sells);
  return productId ? { kind: 'member', code: member.code, label: member.label, reward: member, productId } : null;
}
// The price of one piece of the product with the coupon, as the price run gives it for a cart with just this piece
// (docs/AKTIONEN_COUPONS.md "Rechnen"); null when one piece does not get it (minimum order, buy X get Y, free
// delivery). Only for the banner and its dialog: the cart always shows the server's price.
export function offerPriceCents(reward: Pick<ReferralReward, 'type' | 'percent' | 'amountCents' | 'rewardPercent' | 'minOrderCents'>, priceCents: number): number | null {
  if (reward.minOrderCents > priceCents) return null;
  const off = (percent: number | null) => (percent === null ? null : priceCents - Math.round(priceCents * percent / 100));
  switch (reward.type) {
    case 'amount_off': return reward.amountCents === null ? null : Math.max(0, priceCents - reward.amountCents);
    case 'percent_off': return off(reward.percent);
    case 'free_product': return off(reward.rewardPercent);
    default: return null;
  }
}
// The banner image of a business, shown only while the offer is exactly what the image promises (product price and
// offer price), like a menu banner (docs/MENU_BANNER.md); otherwise the shop draws the banner from the data. Köfteman's
// "Köfte-Brötchen für 2 € statt 5,50 €" (owner, 20.11.2026), bound to its tenant id so no other business shows it.
export type OfferImage = { src: string; width: number; height: number; priceCents: number; wasCents: number };
export const OFFER_IMAGES: Record<string, OfferImage> = {
  'cafe0000-0000-4000-8000-00000000f00d': { src: '/images/angebote/koefte-broetchen-2-euro.webp', width: 1672, height: 941, priceCents: 200, wasCents: 550 },
};
export function offerImage(tenantId: string | null | undefined, priceCents: number | null, wasCents: number): OfferImage | null {
  const image = tenantId ? OFFER_IMAGES[tenantId] : undefined;
  return image && priceCents === image.priceCents && wasCents === image.wasCents ? image : null;
}
// "1 €" for whole euros, else "1,50 €".
export function shortMoney(cents: number, money: (cents: number) => string) {
  return cents % 100 === 0 ? money(cents).replace(/,00(?=\s|$)/, '') : money(cents);
}
// --- The promo card on the start page (docs/EMPFEHLUNGEN.md, "Werbung auf der Startseite") ------------------------------
// Advertises the program to every visitor (guests too) while it is on, unless the visitor already sees the personal
// 1-€ banner (shown: then the promo would say the same twice). What both get comes from the configured coupons, never
// from the code: the friend's welcome reward as its product and price for one piece when the shop sells the product
// (else its label), the referrer's reward as its label. The business's promo image (PROMO_IMAGES) is used only while
// the friend's price, the product's price and the referrer's voucher are exactly what the image says.
export type PromoImage = OfferImage & { voucherCents: number };
// Köfteman's "Freunde werben: Dein Freund zahlt 2 € fürs Köfte-Brötchen (statt 5,50 €), du bekommst 5 € Gutschein"
// (owner, 20.11.2026), bound to its tenant id so no other business shows it.
export const PROMO_IMAGES: Record<string, PromoImage> = {
  'cafe0000-0000-4000-8000-00000000f00d': { src: '/images/angebote/freunde-werben-2-euro-5-euro.webp', width: 1672, height: 941, priceCents: 200, wasCents: 550, voucherCents: 500 },
};
// The referrer's reward as a fixed amount off the order (a voucher), else null.
const voucherCents = (reward: ReferralReward) => (reward.type === 'amount_off' && reward.productIds.length === 0 ? reward.amountCents : null);
export function promoImage(tenantId: string | null | undefined, priceCents: number | null, wasCents: number, referrer: ReferralReward): PromoImage | null {
  const image = tenantId ? PROMO_IMAGES[tenantId] : undefined;
  return image && priceCents === image.priceCents && wasCents === image.wasCents && voucherCents(referrer) === image.voucherCents ? image : null;
}
export type ReferralPromo = { friend: string | null; own: string; productName: string | null; priceCents: number | null; wasCents: number;
  minOrderCents: number; image: PromoImage | null };
export function referralPromo(info: MyReferral | null, offerShown: boolean, product: (id: string) => { name: string; priceCents: number } | null,
  tenantId: string | null | undefined, money: (cents: number) => string): ReferralPromo | null {
  if (!info?.enabled || !info.referrerReward || offerShown) return null;
  const invitee = info.inviteeReward;
  const sold = invitee ? invitee.productIds.map(id => product(id)).find(Boolean) ?? null : null;
  const priceCents = invitee && sold ? offerPriceCents(invitee, sold.priceCents) : null;
  const friend = !invitee ? null : sold && priceCents !== null ? `${sold.name} für ${shortMoney(priceCents, money)}` : rewardText(invitee, money);
  return { friend, own: rewardText(info.referrerReward, money), productName: sold?.name ?? null, priceCents, wasCents: sold?.priceCents ?? 0,
    minOrderCents: info.minOrderCents, image: sold ? promoImage(tenantId, priceCents, sold.priceCents, info.referrerReward) : null };
}

// Taking the account offer: its personal code, issued once (take_member_offer_v1). null when it is not (or no longer)
// there for this account or on any error.
export async function takeMemberOffer(db: Rpc, tenantId: string): Promise<MemberOffer | null> {
  try {
    const { data, error } = await db.rpc('take_member_offer_v1', { p_tenant_id: tenantId });
    return error ? null : toMemberOffer(data);
  } catch { return null; }
}

// --- After an order (docs/EMPFEHLUNGEN.md, "Nach der Bestellung") -----------------------------------------------------
// The prompt "Werbe jetzt deine Freunde" after a completed order: only for a signed-in customer with a code while the
// program is on, at most once a day per account (code), remembered on this device.
export const localDay = (now: Date) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
export function promptsAfterOrder(info: MyReferral | null, storage: Storage, now = new Date()): boolean {
  if (!info?.enabled || !info.signedIn || !info.code || !info.referrerReward) return false;
  // Without a readable storage the day cannot be kept: no prompt rather than one after every order.
  try { storage.getItem(REFERRAL_PROMPT_STORAGE_KEY); } catch { return false; }
  const last = readReferralPrompt(storage);
  return !(last && last.code === info.code && last.day === localDay(now));
}
export function notePromptShown(info: MyReferral, storage: Storage, now = new Date()) {
  try { if (info.code) saveReferralPrompt(storage, info.code, localDay(now)); } catch { /* storage blocked: shown once in this view */ }
}

// --- Teilnahmebedingungen (docs/EMPFEHLUNGEN.md, "Teilnahmebedingungen") ------------------------------------------------
// The terms of the program on its own page (not in the AGB, whose text the restaurant's legal-text provider feeds),
// written from the settings: the rewards' labels and conditions, the minimum, the brake. Nothing here is a fixed
// promise; a change in the admin changes the page.
export { REFERRAL_TERMS_PATH } from './legal';
export type TermsProvider = { name: string; address: string };
// The provider line of the terms: the business's name and address from its tenant row (public, like the shop's
// header line); a part that is not set is left out.
export function providerOf(row: { name?: unknown; address_line1?: unknown; postal_code?: unknown; city?: unknown } | null): TermsProvider {
  const part = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const place = [part(row?.postal_code), part(row?.city)].filter(Boolean).join(' ');
  return { name: part(row?.name), address: [part(row?.address_line1), place].filter(Boolean).join(', ') };
}
const day = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin' }); };
// The conditions of a coupon as a sentence part: "einmal und nur mit dem eigenen Kundenkonto ..., ab 10,00 € Warenwert,
// nicht mit anderen Rabatten kombinierbar, gültig bis 31.12.2026".
export function couponConditions(reward: ReferralReward, money: (cents: number) => string) {
  return ['nur einmal und nur mit dem eigenen Kundenkonto bei einer Online-Bestellung einlösbar',
    ...(reward.minOrderCents > 0 ? [`ab ${money(reward.minOrderCents)} Warenwert`] : []),
    ...(reward.combinable ? [] : ['nicht mit anderen Rabatten kombinierbar']),
    ...(reward.endsAt && day(reward.endsAt) ? [`gültig bis ${day(reward.endsAt)}`] : [])].join(', ');
}
export function referralTerms(info: MyReferral, shop: { name: string; host: string }, provider: TermsProvider | null, money: (cents: number) => string): string[] {
  const where = shop.host || 'dieser Website';
  const by = shop.name || 'uns';
  const terms = [`Jede Person mit Kundenkonto auf ${where} erhält unter „Mein Konto → Freunde werben“ einen persönlichen Empfehlungslink.`];
  if (info.inviteeReward) terms.push(`Wer sich als neue Kundin oder neuer Kunde über einen solchen Link registriert, erhält einmalig: ${rewardText(info.inviteeReward, money)}. Der Gutschein steht danach im eigenen Kundenkonto bereit und ist ${couponConditions(info.inviteeReward, money)}.`);
  if (info.memberReward) terms.push(`Kundinnen und Kunden, die sich vor Beginn dieses Angebots bereits registriert hatten, erhalten außerdem einmal je Kundenkonto: ${rewardText(info.memberReward, money)}. Das Angebot ist ${couponConditions(info.memberReward, money)}. ${info.inviteeReward
    ? 'Später angelegte Kundenkonten erhalten es nicht, sondern nur das Willkommensangebot über einen Empfehlungslink. Je Kundenkonto gibt es nur eines der beiden Angebote: Wer über einen Empfehlungslink ein Willkommensangebot erhalten hat, erhält dieses Angebot nicht, und wer dieses Angebot genommen hat, erhält über einen Empfehlungslink kein Willkommensangebot.'
    : 'Später angelegte Kundenkonten erhalten es nicht.'}`);
  const minimum = info.minOrderCents > 0 ? ` mit einem Warenwert von mindestens ${money(info.minOrderCents)} (vor Rabatten, ohne Liefergebühr)` : ', unabhängig vom Bestellwert,';
  terms.push(`Schließt die eingeladene Person ihre erste Bestellung nach der Registrierung${minimum} ab (Abholung erfolgt, nicht storniert oder erstattet), erhält die werbende Person einen persönlichen Gutschein: ${rewardText(info.referrerReward, money)}. Das gilt für jede eingeladene Person einmal.`);
  if (info.referrerReward) terms.push(`Der Gutschein ist ${couponConditions(info.referrerReward, money)}. Keine Barauszahlung, keine Übertragung.`);
  terms.push(`Als neu gilt, wer bei ${by} noch nicht online bestellt hat und noch nicht über einen Empfehlungslink geworben wurde. Selbstempfehlungen (z. B. über ein zweites Konto, dieselbe E-Mail-Adresse, Telefonnummer, dasselbe Gerät oder dieselbe Adresse) sind ausgeschlossen.`);
  if (info.maxRewardsPerPeriod && info.rewardPeriodDays) terms.push(`Pro werbender Person werden höchstens ${info.maxRewardsPerPeriod} Gutscheine innerhalb von ${info.rewardPeriodDays} Tagen vergeben.`);
  terms.push('Wird die qualifizierende Bestellung storniert oder erstattet, entfällt ein noch nicht eingelöster Gutschein. Bei Verdacht auf Missbrauch können wir eine Empfehlung oder ein Angebot prüfen und den Gutschein verweigern oder widerrufen.');
  terms.push('Wir können das Programm jederzeit mit Wirkung für die Zukunft ändern oder beenden; bereits erhaltene Gutscheine bleiben bis zum Ende ihrer Laufzeit gültig.');
  if (provider?.name || provider?.address) terms.push(`Anbieter: ${[provider.name, provider.address].filter(Boolean).join(', ')}.`);
  return terms;
}
