import { useEffect, useRef, useState, type FormEvent } from 'react';
import { supabase } from './main';
import {
  AGE_CHECK_LABELS, DEFAULT_QUERY, NEWSLETTER_LABELS, RAFFLE_LABELS, customerContact, customerCountLabel, customerDay, customerInitials, customerTitle,
  loadCustomers, money, setCustomerStudent, studentMeta,
  type Customer, type CustomerKindFilter, type CustomerList, type CustomerQuery, type CustomerSort, type NewsletterFilter, type NewsletterStatus,
  type StudentFilter,
} from './customerModel';
import KeyFigure from './ui/KeyFigure';
import Button from './ui/Button';
import DataTable, { TableSearch } from './ui/DataTable';
import EmptyState from './ui/EmptyState';
import { Select } from './ui/Field';
import Icon from './ui/Icon';
import Notice from './ui/Notice';
import PageHeader from './ui/PageHeader';
import Segmented from './ui/Segmented';
import Sheet from './ui/Sheet';
import StatusBadge from './ui/StatusBadge';
import { CustomerRaffle, OnsiteAddForm, RaffleSheet } from './StudentRaffle';

const NEWSLETTER_TONES: Record<NewsletterStatus, 'ok' | 'warn' | 'neutral'> = { confirmed: 'ok', pending: 'warn', unsubscribed: 'neutral' };
const customerKey = (c: Customer) => c.customerId ?? `guest:${c.email}`;

// Kunden -> Kunden (v2): everyone who ordered or has an account, from the restaurant's own orders and customer accounts,
// as a table (customer with contact, number and value of orders, last order, newsletter consent); a row opens the
// customer in the right panel. Search by name, e-mail or phone; the search runs on submit (Enter), and clearing the
// field shows the whole list again, so each search is one entry in the read log. Nothing leaves the admin (no export of the
// list; the raffle's draw file holds only participant numbers and lots, StudentRaffle.tsx). Same audited RPC an API client or AI agent calls
// (customerModel.ts).
export default function Customers({ tenantId }: { tenantId: string }) {
  const db = supabase as any;
  const [query, setQuery] = useState<CustomerQuery>(DEFAULT_QUERY);
  const [search, setSearch] = useState('');
  const [list, setList] = useState<CustomerList | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [raffleOpen, setRaffleOpen] = useState(false);
  const request = useRef(0);

  async function load(next: CustomerQuery, offset = 0) {
    const id = ++request.current;
    setLoading(true); setError('');
    try {
      const page = await loadCustomers(db, tenantId, next, offset);
      if (id !== request.current) return;
      setList(current => (offset && current ? { ...page, customers: [...current.customers, ...page.customers] } : page));
    } catch (e) { if (id === request.current) setError(e instanceof Error ? e.message : 'Die Kunden konnten nicht geladen werden.'); }
    finally { if (id === request.current) setLoading(false); }
  }
  useEffect(() => { setList(null); void load(query); }, [tenantId, query]);
  useEffect(() => { setQuery(DEFAULT_QUERY); setSearch(''); setOpenKey(null); setRaffleOpen(false); setStudentError(''); }, [tenantId]);
  const change = (patch: Partial<CustomerQuery>) => setQuery(q => ({ ...q, ...patch }));
  const submit = (event: FormEvent) => { event.preventDefault(); change({ search: search.trim() }); };
  const typed = (value: string) => { setSearch(value); if (!value.trim() && query.search) change({ search: '' }); };
  const filtered = query.search !== '' || query.kind !== 'all' || query.newsletter !== 'all' || query.student !== 'all';
  const [studentBusy, setStudentBusy] = useState(false);
  const [studentError, setStudentError] = useState('');
  // Student mark (docs/SCHUELERANGEBOT.md): set or remove for a customer account; the row updates in place.
  async function toggleStudent(c: Customer) {
    if (!c.customerId) return;
    setStudentBusy(true); setStudentError('');
    try {
      const mark = await setCustomerStudent(db, tenantId, c.customerId, !c.student);
      // The mark no longer touches the raffle (202611172001): only the mark changes.
      setList(current => current && {
        ...current, counts: { ...current.counts, students: current.counts.students + (mark ? 1 : 0) - (c.student ? 1 : 0) },
        customers: current.customers.map(x => x.customerId === c.customerId ? { ...x, student: mark } : x),
      });
    } catch (e) { setStudentError(e instanceof Error ? e.message : 'Das hat nicht geklappt.'); }
    finally { setStudentBusy(false); }
  }
  const chosen = list?.customers.find(c => customerKey(c) === openKey) ?? null;

  return <div className="customers-page">
    <PageHeader title="Kunden" description={list
      ? `${list.counts.customers} Kunden · ${list.counts.accounts} mit Kundenkonto · Abrufe werden protokolliert`
      : 'Alle, die bei dir bestellt oder ein Kundenkonto haben. Abrufe werden protokolliert.'}
      actions={list && list.counts.raffle > 0 && <Button variant="secondary" onClick={() => setRaffleOpen(true)}>Gewinnspiel</Button>} />
    {list && <section className="key-figures" aria-label="Kunden in Zahlen">
      <KeyFigure icon="customers" label="Kunden" value={list.counts.customers} hint={`${list.counts.accounts} mit Kundenkonto, ${list.counts.guests} Gäste`} />
      <KeyFigure icon="newsletter" label="Newsletter" value={list.counts.subscribed} hint="mit bestätigter Einwilligung" />
      <KeyFigure icon="customers" label="Schüler" value={list.counts.students} hint="Schülerangebot freigeschaltet" />
    </section>}
    <DataTable className="customers-table"
      toolbar={<>
        <form className="customers-search" role="search" onSubmit={submit}>
          <TableSearch value={search} onChange={typed} placeholder="Name, E-Mail oder Telefon" />
        </form>
        <Segmented label="Kunden zeigen" value={query.kind} onChange={(kind: CustomerKindFilter) => change({ kind })}
          options={[{ value: 'all', label: 'Alle' }, { value: 'account', label: 'Kundenkonten' }, { value: 'guest', label: 'Gäste' }]} />
        <Select aria-label="Newsletter" value={query.newsletter} onChange={e => change({ newsletter: e.target.value as NewsletterFilter })}>
          <option value="all">Newsletter: alle</option><option value="confirmed">Angemeldet</option><option value="pending">Wartet auf Bestätigung</option>
          <option value="unsubscribed">Abgemeldet</option><option value="none">Nie angemeldet</option></Select>
        <Select aria-label="Schüler" value={query.student} onChange={e => change({ student: e.target.value as StudentFilter })}>
          <option value="all">Schüler: alle</option><option value="student">Nur Schüler</option><option value="not_student">Keine Schüler</option></Select>
        <span className="tbl-tools-end"><Select aria-label="Sortieren" value={query.sort} onChange={e => change({ sort: e.target.value as CustomerSort })}>
          <option value="last_order">Sortieren: Letzte Bestellung</option><option value="revenue">Sortieren: Umsatz</option>
          <option value="orders">Sortieren: Anzahl Bestellungen</option><option value="name">Sortieren: Name</option></Select></span>
      </>}
      banner={error && <div className="tbl-banner"><Notice tone="danger">{error}</Notice></div>}
      foot={list && list.customers.length > 0 && <>
        <span>{customerCountLabel(list, filtered)}</span>
        {list.hasMore && <Button variant="secondary" size="sm" disabled={loading} onClick={() => void load(query, list.customers.length)}>Mehr laden</Button>}
      </>}>
      {!list ? (!error && <EmptyState compact title="Lädt …" />)
        : list.customers.length === 0 ? <EmptyState icon="customers" title={filtered ? 'Keine Treffer.' : 'Noch keine Kunden.'}>
          {filtered ? 'Suche oder Filter ändern.' : 'Sobald jemand bestellt oder ein Kundenkonto anlegt, steht er hier.'}</EmptyState>
        : <table className="tbl tbl-stack customers-tbl" aria-busy={loading}>
          <thead><tr><th>Kunde</th><th className="num">Bestellungen</th><th className="num">Umsatz</th><th>Zuletzt</th><th>Newsletter</th>
            <th className="w0 hide-m"><span className="sr-only">Öffnen</span></th></tr></thead>
          <tbody>{list.customers.map(c => {
            const key = customerKey(c);
            return <tr key={key} className={`tbl-click${key === openKey ? ' selected' : ''}`} onClick={() => setOpenKey(key)}>
              <td><div className="cell-customer"><span className="avatar" aria-hidden="true">{customerInitials(c)}</span>
                <div className="cell-customer-text"><span className="cell-customer-name"><button type="button" className="cell-customer-open strong" onClick={e => { e.stopPropagation(); setOpenKey(key); }}>{customerTitle(c)}</button>
                  {c.kind === 'account' && <StatusBadge tone="neutral">Kundenkonto</StatusBadge>}
                  {c.student && <StatusBadge tone="ok">Schüler/in</StatusBadge>}
                  {c.ageCheck && c.ageCheck !== 'active' && <StatusBadge tone="warn">{AGE_CHECK_LABELS[c.ageCheck]}</StatusBadge>}</span>
                  <span className="sub">{customerContact(c)}</span></div></div></td>
              <td className="num m-inline">{`${c.orders}×`}</td>
              <td className="num m-right strong">{money(c.revenueCents, list.currency)}</td>
              <td className="m-inline">{customerDay(c.lastOrderAt)}</td>
              <td className="hide-m">{c.newsletter ? <StatusBadge tone={NEWSLETTER_TONES[c.newsletter]}>{NEWSLETTER_LABELS[c.newsletter]}</StatusBadge> : <span className="muted">—</span>}</td>
              <td className="w0 hide-m cell-chevron"><Icon name="chevron" size={16} /></td>
            </tr>;
          })}</tbody>
        </table>}
    </DataTable>
    <Sheet open={!!chosen} onClose={() => setOpenKey(null)} side="right" title={chosen ? customerTitle(chosen) : ''}
      leading={chosen && <span className="avatar avatar-lg" aria-hidden="true">{customerInitials(chosen)}</span>}
      subtitle={chosen && (chosen.kind === 'account' ? (chosen.registeredAt ? `Kundenkonto seit ${customerDay(chosen.registeredAt)}` : 'Kundenkonto') : 'Gast (nach E-Mail-Adresse)')}>
      {chosen && list && <div className="customer-panel">
        <section className="key-figures customer-figures" aria-label="Bestellungen">
          <KeyFigure label="Bestellungen" value={chosen.orders} />
          <KeyFigure label="Umsatz" value={money(chosen.revenueCents, list.currency)} />
          <KeyFigure label="Ø Wert" value={chosen.orders ? money(Math.round(chosen.revenueCents / chosen.orders), list.currency) : '–'} />
        </section>
        <dl className="customer-facts">
          <dt>E-Mail</dt><dd>{chosen.email ?? '—'}</dd>
          <dt>Telefon</dt><dd>{chosen.phone ? <a href={`tel:${chosen.phone}`}>{chosen.phone}</a> : '—'}</dd>
          <dt>Erste Bestellung</dt><dd>{customerDay(chosen.firstOrderAt)}</dd>
          <dt>Letzte Bestellung</dt><dd>{customerDay(chosen.lastOrderAt)}</dd>
          <dt>Newsletter</dt><dd>{chosen.newsletter ? NEWSLETTER_LABELS[chosen.newsletter] : 'Nie angemeldet'}</dd>
          {chosen.kind === 'account' && <><dt>Schüler/in</dt><dd>{chosen.student ? studentMeta(chosen.student) : 'Nein'}</dd></>}
          {chosen.raffle && <><dt>Gewinnspiel</dt><dd>{`Teilnehmernummer ${chosen.raffle.participantNumber} · ${RAFFLE_LABELS[chosen.raffle.status]}`}</dd></>}
          {chosen.ageCheck && <><dt>Konto</dt><dd>{AGE_CHECK_LABELS[chosen.ageCheck]}</dd></>}
        </dl>
        {chosen.kind === 'account' && chosen.customerId && <div className="customer-student">
          <Button variant={chosen.student ? 'secondary' : 'primary'} size="sm" disabled={studentBusy} onClick={() => void toggleStudent(chosen)}>
            {chosen.student ? 'Schüler-Kennzeichen entfernen' : 'Als Schüler/in kennzeichnen'}</Button>
          {studentError && <Notice tone="danger">{studentError}</Notice>}
        </div>}
        {(chosen.raffle || chosen.kind === 'account') && chosen.customerId && <CustomerRaffle db={db} tenantId={tenantId} customerId={chosen.customerId} onChange={() => void load(query)}/>}
        {/* Gewinnspiel (docs/GEWINNSPIEL.md): a 14-17-year-old is entered here after the parent signed at the food truck.
            Offered for every account without an entry. */}
        {!chosen.raffle && chosen.kind === 'account' && chosen.customerId
          && <OnsiteAddForm db={db} tenantId={tenantId} customerId={chosen.customerId} onAdded={() => void load(query)}/>}
        <Notice>Gezählt werden Bestellungen, die nicht storniert, nicht erstattet und nicht an der Zahlung gescheitert sind. Jeder Abruf der Kundenliste wird protokolliert.</Notice>
      </div>}
    </Sheet>
    <RaffleSheet db={db} tenantId={tenantId} open={raffleOpen} onClose={() => setRaffleOpen(false)}/>
  </div>;
}
