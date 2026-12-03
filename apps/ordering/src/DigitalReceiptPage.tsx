// Digitaler Bon (docs/KUNDENDISPLAY.md "Digitaler Bon"): the receipt behind the QR code of the Kundendisplay, on the
// restaurant's shop host (/beleg#<token>). Read-only; shows the business, order number, date, lines with their options,
// deposit, total, the VAT per rate, the payment method and, once booked, the HelloCash receipt number with its TSE data.
// Nothing about the customer (the answer holds nothing).
import { parseVatBreakdown, vatRateLabel } from '@koefteman/orders/vat';
import { LineOptions, storedLine } from './LineOptions';
import { RECEIPT_TEXTS, money, paymentLabel, receiptDate, receiptDateTime, type DigitalReceipt, type ReceiptAnswer } from './digitalReceipt';

export default function DigitalReceiptPage({ answer }: { answer: ReceiptAnswer | null }) {
  if (!answer) return <main className="dr dr-message" aria-busy="true"><p>{RECEIPT_TEXTS.loading}</p></main>;
  if (answer.state === 'not_found') return <main className="dr dr-message"><h1>{RECEIPT_TEXTS.title}</h1><p>{RECEIPT_TEXTS.notFound}</p></main>;
  if (answer.state === 'rate_limited') return <main className="dr dr-message"><h1>{RECEIPT_TEXTS.title}</h1><p role="alert">{RECEIPT_TEXTS.rateLimited(answer.retryAfterSeconds)}</p></main>;
  if (answer.state === 'error') return <main className="dr dr-message"><h1>{RECEIPT_TEXTS.title}</h1><p role="alert">{RECEIPT_TEXTS.error}</p></main>;
  return <ReceiptView receipt={answer.receipt} />;
}

export function ReceiptView({ receipt: r }: { receipt: DigitalReceipt }) {
  const cur = r.currency;
  const vat = parseVatBreakdown(r.vatBreakdown);
  const address = [r.business.addressLine1, r.business.addressLine2, [r.business.postalCode, r.business.city].filter(Boolean).join(' ')].filter(Boolean);
  const register = r.cashRegister;
  return <main className="dr">
    <article className="dr-paper" aria-label={RECEIPT_TEXTS.title}>
      <header className="dr-head">
        <h1>{r.business.name}</h1>
        {address.map((line, i) => <p key={i}>{line}</p>)}
      </header>
      <dl className="dr-facts">
        <div><dt>Bestellung</dt><dd>Nr. {r.orderNumber}</dd></div>
        <div><dt>Datum</dt><dd>{receiptDateTime(r.createdAt, r.timezone)}</dd></div>
      </dl>
      {r.cancelled && <p className="dr-cancelled" role="status">{RECEIPT_TEXTS.cancelled}</p>}
      <section className="dr-lines" aria-label="Positionen">
        {r.items.map((item, i) => <div className="dr-line" key={i}>
          <div className="dr-line-text">
            <strong>{item.quantity} × {item.name}</strong>
            <span className="dr-options"><LineOptions line={storedLine(item.options)} currency={cur} /></span>
            {item.quantity > 1 && <span className="dr-unit">je {money(item.unitCents, cur)}</span>}
          </div>
          <span className="dr-amount">{money(item.lineTotalCents, cur)}</span>
        </div>)}
        {r.deliveryFeeCents > 0 && <div className="dr-line"><div className="dr-line-text"><strong>Liefergebühr</strong></div><span className="dr-amount">{money(r.deliveryFeeCents, cur)}</span></div>}
        {r.depositCents > 0 && <div className="dr-line"><div className="dr-line-text"><strong>Pfand</strong></div><span className="dr-amount">{money(r.depositCents, cur)}</span></div>}
        {r.discountCents > 0 && <div className="dr-line"><div className="dr-line-text"><strong>Rabatt</strong></div><span className="dr-amount">−{money(r.discountCents, cur)}</span></div>}
      </section>
      <div className="dr-total"><span>Summe</span><strong>{money(r.totalCents, cur)}</strong></div>
      {vat && vat.rates.length > 0 ? <table className="dr-vat" aria-label="Mehrwertsteuer">
        <thead><tr><th scope="col">MwSt.</th><th scope="col">Netto</th><th scope="col">Steuer</th><th scope="col">Brutto</th></tr></thead>
        <tbody>{vat.rates.map(rate => <tr key={rate.rate}>
          <th scope="row">{vatRateLabel(rate.rate).replace('enthaltene MwSt. ', '')}</th>
          <td>{money(rate.netCents, cur)}</td><td>{money(rate.vatCents, cur)}</td><td>{money(rate.grossCents, cur)}</td>
        </tr>)}</tbody>
      </table> : <p className="dr-vat-plain">inkl. MwSt.</p>}
      <dl className="dr-facts">
        <div><dt>Zahlung</dt><dd>{paymentLabel(r.paymentMethod)}{r.paymentStatus === 'paid' ? ' · bezahlt' : ''}</dd></div>
        {register?.number && <div><dt>Kassenbeleg</dt><dd>Nr. {register.number}</dd></div>}
      </dl>
      {register?.testMode && <p className="dr-test">{RECEIPT_TEXTS.test}</p>}
      {register?.url && <p className="dr-original"><a href={register.url} target="_blank" rel="noreferrer noopener">Kassenbeleg (HelloCash) öffnen</a></p>}
      {register && register.tse.length > 0 && <details className="dr-tse"><summary>TSE-Daten</summary>
        <dl>{register.tse.map((l, i) => <div key={i}><dt>{l.label}</dt><dd>{l.value}</dd></div>)}</dl></details>}
    </article>
    <footer className="dr-foot">
      <p>{RECEIPT_TEXTS.copy}</p>
      {r.expiresAt && <p>{RECEIPT_TEXTS.validUntil(receiptDate(r.expiresAt, r.timezone))}</p>}
    </footer>
  </main>;
}
