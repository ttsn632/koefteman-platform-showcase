import { useState } from 'react';
import { copyText, INVITE_TEXT, ownRewardText, referralLink, REFERRAL_TERMS_PATH, rewardText, shareMessage, shareReferral, whatsAppShareUrl, whatsAppText, type MyReferral } from './referral';
import { WhatsAppIcon } from './WhatsAppIcon';

const day = (iso: string) => (iso ? new Date(iso).toLocaleDateString('de-DE') : '');

// "Freunde werben" in the customer account: the own link and code with share (device share sheet or WhatsApp with a
// ready-made text, only while the program is on) and copy, what the friend has to do and what the customer gets, the own invites (date and status only) and the own reward codes.
export function ReferralPanel({ info, origin, shopName, money }: { info: MyReferral; origin: string; shopName: string; money: (cents: number) => string }) {
  const [note, setNote] = useState('');
  if (!info.code) return null;
  const link = referralLink(origin, info.code);
  const said = (result: string, what: string) => setNote(result === 'copied' ? `${what} kopiert.` : result === 'shared' || result === 'cancelled' ? '' : `${what} konnte nicht kopiert werden. Bitte von Hand markieren.`);
  const share = async () => said(await shareReferral(navigator as any, { title: `${shopName || 'Bestellen'}: Freunde werben`, text: shareMessage(info, shopName, money), url: link }), 'Link');
  const own = info.rewards.filter(g => g.recipient === 'referrer');
  const welcome = info.rewards.filter(g => g.recipient === 'invitee');
  return <>
    <section className="account-section referral-section">
      <h2>FREUNDE WERBEN</h2>
      <p className="referral-lead">Gib deinen Link weiter. Registriert sich ein Freund damit und ist seine erste Bestellung{info.minOrderCents > 0 ? ` ab ${money(info.minOrderCents)}` : ''} abgeholt, bekommst du: <strong>{rewardText(info.referrerReward, money)}</strong>.{info.inviteeReward && <> Dein Freund bekommt: <strong>{rewardText(info.inviteeReward, money)}</strong>.</>}</p>
      <div className="referral-share">
        <label>Dein Link<input readOnly value={link} onFocus={e => e.currentTarget.select()} /></label>
        <label>Dein Code<input readOnly value={info.code} onFocus={e => e.currentTarget.select()} /></label>
        <div className="referral-buttons">
          <button className="account-primary" type="button" onClick={() => void share()}>LINK TEILEN</button>
          {info.enabled && <a className="referral-secondary referral-whatsapp" href={whatsAppShareUrl(whatsAppText(info, shopName, link, money))} target="_blank" rel="noopener noreferrer"><WhatsAppIcon />PER WHATSAPP TEILEN</a>}
          <button className="referral-secondary" type="button" onClick={() => void copyText(navigator as any, link).then(r => said(r, 'Link'))}>LINK KOPIEREN</button>
          <button className="referral-secondary" type="button" onClick={() => void copyText(navigator as any, info.code!).then(r => said(r, 'Code'))}>CODE KOPIEREN</button>
        </div>
        {note && <p className="form-message" role="status">{note}</p>}
      </div>
      <p className="subtle-note">Belohnt wird nur eine echte neue Person: nicht du selbst über ein zweites Konto, keine bisherigen Kunden. Verdächtige Fälle prüft das Restaurant, bevor die Belohnung kommt. <a href={REFERRAL_TERMS_PATH} target="_blank" rel="noopener noreferrer">Teilnahmebedingungen</a></p>
    </section>
    <section className="account-section">
      <h2>DEINE EINLADUNGEN</h2>
      {info.invites.length ? <ul className="referral-list">{info.invites.map((i, index) => <li key={`${i.claimedAt}-${index}`}><span>Registriert am {day(i.claimedAt)}</span><strong>{INVITE_TEXT[i.status]}</strong></li>)}</ul>
        : <p className="account-empty">Noch hat sich niemand mit deinem Link registriert.</p>}
    </section>
    {(own.length > 0 || welcome.length > 0) && <section className="account-section">
      <h2>DEINE BELOHNUNGEN</h2>
      <ul className="referral-list">{[...own, ...welcome].map(g => <li key={g.id}><span>{g.label || 'Belohnung'} · {day(g.createdAt)}{g.recipient === 'invitee' ? ' · Willkommen' : ''}</span><strong>{ownRewardText(g)}</strong></li>)}</ul>
      <p className="subtle-note">Der Code gilt nur in deinem Kundenkonto und einmal.</p>
    </section>}
  </>;
}

// On the sign-up page after opening an invitation link: what the friend gets and has to do.
export function ReferralInvitation({ info, money }: { info: MyReferral | null; money: (cents: number) => string }) {
  if (info && !info.enabled) return null;
  return <p className="referral-invitation">Du wurdest eingeladen. Registriere dich und bestelle{info && info.minOrderCents > 0 ? ` ab ${money(info.minOrderCents)}` : ''} – dein Freund bekommt dafür eine Belohnung{info?.inviteeReward ? <>, du bekommst: <strong>{rewardText(info.inviteeReward, money)}</strong></> : ''}.</p>;
}
