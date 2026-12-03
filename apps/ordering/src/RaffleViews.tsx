import { useState } from 'react';
import { confirmRaffleAdult } from './raffle';
import { RAFFLE_TERMS_PATH } from './schueler';
import { raffleSummary, type StudentRaffle, type StudentSelf } from './studentRegistration';

// The raffle box (docs/GEWINNSPIEL.md): participant number, lots, the extra lots from the Köfte im Brot in paid online
// orders since the account was created (such an order makes the account a participant on its own), and whether the
// lots count. An older /schueler entry asks for "Ich bin mindestens 18 Jahre alt" (onConfirmed
// given); under 18 it says that a parent consents in person at the food truck. Shown on /gewinnspiel, on /schueler and
// under Mein Konto → Verlosung.
export function RaffleBox({ raffle, raffleOpen, adultConfirm }: { raffle: StudentRaffle; raffleOpen: boolean; adultConfirm?: { supabase: any; tenantId: string; onConfirmed: (self: StudentSelf) => void } }) {
  const summary = raffleSummary(raffle);
  return <div className="raffle-box">
    <p className="raffle-box-number">Teilnehmernummer <strong>{raffle.participantNumber}</strong></p>
    <div className="raffle-box-counts">
      <p><strong>{summary.lots}</strong><span>im Gewinnspiel</span></p>
      <p><strong>{summary.stamps}</strong><span>1 pro Köfte im Brot, auch im Menü</span></p>
    </div>
    <p className={summary.ok ? 'raffle-box-status is-ok' : 'raffle-box-status'}>{summary.ok ? '✓ ' : ''}{summary.status}</p>
    {summary.hint && <p className="raffle-box-hint">{summary.hint}</p>}
    {raffle.status === 'awaiting_adult' && adultConfirm && raffleOpen && <AdultConfirm {...adultConfirm}/>}
    <p className="raffle-box-rules">1 Los für die Teilnahme + 1 Los pro Köfte im Brot in bezahlten Online-Bestellungen seit Kontoeröffnung (auch im Menü), automatisch, ohne Obergrenze. {raffleOpen
      ? 'Teilnahmeschluss 05.12.2026, 17 Uhr.' : 'Der Teilnahmeschluss (05.12.2026, 17 Uhr) ist vorbei; neue Bestellungen zählen nicht mehr.'} <a href={RAFFLE_TERMS_PATH}>Teilnahmebedingungen</a></p>
  </div>;
}

// "Ich bin mindestens 18 Jahre alt" for an older entry (confirm_raffle_adult_v1), together with the current terms.
function AdultConfirm({ supabase, tenantId, onConfirmed }: { supabase: any; tenantId: string; onConfirmed: (self: StudentSelf) => void }) {
  const [terms, setTerms] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  async function confirm() {
    if (!terms) { setError('Bitte akzeptiere die Teilnahmebedingungen.'); return; }
    setBusy(true); setError('');
    const result = await confirmRaffleAdult(supabase, tenantId);
    setBusy(false);
    if (result.ok) onConfirmed(result.self); else setError(result.error);
  }
  return <div className="raffle-box-confirm">
    <label className="raffle-box-check"><input type="checkbox" checked={terms} onChange={e => setTerms(e.target.checked)}/>
      <span>Ich akzeptiere die <a href={RAFFLE_TERMS_PATH} target="_blank" rel="noopener">Teilnahmebedingungen</a>.</span></label>
    <button className="raffle-box-button" type="button" disabled={busy} onClick={() => void confirm()}>{busy ? 'Bitte warten …' : 'Ich bin mindestens 18'}</button>
    {error && <p className="raffle-box-error" role="alert">{error}</p>}
  </div>;
}
