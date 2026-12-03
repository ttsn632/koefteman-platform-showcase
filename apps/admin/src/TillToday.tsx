import { useEffect, useState } from 'react';
import { money } from './orderModel';
import { parseTillToday, TILL_TODAY_REFRESH_MS, TILL_TODAY_RPC, tillOrdersHint, type TillToday } from './tillTodayModel';
import KeyFigure from './ui/KeyFigure';

// "Kasse heute" (tillTodayModel.ts): the kitchen's figures to count the till, today only, live. Read again whenever the
// live orders change (signature) and every minute; the cash figure large, card, online and the paid orders beside it.
type State = TillToday | 'error' | null;

export function useTillToday(db: any, tenantId: string, signature: string): State {
  const [state, setState] = useState<State>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick(n => n + 1), TILL_TODAY_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!db) return;
    let live = true;
    Promise.resolve(db.rpc(TILL_TODAY_RPC, { p_tenant_id: tenantId }))
      .then((r: any) => { if (live) setState(r?.error ? 'error' : parseTillToday(r?.data) ?? 'error'); },
        () => { if (live) setState('error'); });
    return () => { live = false; };
  }, [db, tenantId, signature, tick]);
  return state;
}

export default function TillTodayCard({ db, tenantId, signature }: { db: any; tenantId: string; signature: string }) {
  const till = useTillToday(db, tenantId, signature);
  const value = (pick: (t: TillToday) => string | number) => till === null ? '…' : till === 'error' ? '–' : pick(till);
  return <section className="till-today" aria-labelledby="till-today-title">
    <h2 id="till-today-title" className="till-today-title">Kasse heute</h2>
    <div className="key-figures till-today-figures">
      <KeyFigure icon="euro" label="Bar in der Kasse" value={value(t => money(t.cashCents))}
        hint={till === 'error' ? 'konnte nicht geladen werden' : 'seit Mitternacht, bezahlt, ohne Stornos'} />
      <KeyFigure icon="card" label="Karte (SumUp)" value={value(t => money(t.cardCents))} />
      <KeyFigure icon="integrations" label="Online" value={value(t => money(t.onlineCents))} />
      <KeyFigure icon="bag" label="Bestellungen" value={value(t => t.orders)} hint={till && till !== 'error' ? tillOrdersHint(till) : undefined} />
    </div>
  </section>;
}
