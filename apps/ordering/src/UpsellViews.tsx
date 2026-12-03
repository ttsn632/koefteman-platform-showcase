import { suggestionTitle, type UpsellSuggestion } from './upsell';

function money(cents: number, currency: string) { return new Intl.NumberFormat('de-DE', { style: 'currency', currency }).format(cents / 100); }

// One suggestion on adding, in the cart or before paying (upsell.ts). The price is the server's; "ab" when the product
// still needs its options in the product window.
export function UpsellCard({ suggestion, currency, onAccept, onDismiss }: { suggestion: UpsellSuggestion; currency: string; onAccept: () => void; onDismiss: () => void }) {
  return <section className="upsell-card" aria-label="Vorschlag">
    {suggestion.imageUrl && <img className="upsell-image" src={suggestion.imageUrl} alt="" loading="lazy" />}
    <div className="upsell-copy"><p className="make-menu-label">VORSCHLAG</p><p className="upsell-title">{suggestionTitle(suggestion)}</p>
      <p className="upsell-detail">{suggestion.productName} · {suggestion.needsOptions ? 'ab ' : ''}{money(suggestion.priceCents, currency)}</p></div>
    <div className="upsell-actions"><button type="button" className="make-menu-button" onClick={onAccept}>{suggestion.needsOptions ? 'AUSWÄHLEN →' : '+ HINZUFÜGEN'}</button>
      <button type="button" className="upsell-dismiss" onClick={onDismiss}>Nein, danke</button></div>
  </section>;
}
