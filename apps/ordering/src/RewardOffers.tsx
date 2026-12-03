import { rewardPrompt, rewardSetAside, type QuoteReward, type RewardProduct } from './cartQuote';

function money(cents: number, currency: string) { return new Intl.NumberFormat('de-DE', { style: 'currency', currency }).format(cents / 100); }

// The rewards of the quote at the checkout (price_cart's rewards, docs/AKTIONEN_COUPONS.md): a buy-X-get-Y reward
// still missing ("Pommes gratis dazunehmen?") or a free product to choose ("ab 25 € Getränk nach Wahl"); a reward whose
// pieces are in the cart but that does not apply (rewardSetAside) shows nothing. A product
// is chosen with a tap; one that is not in the cart yet, and every buy-X-get-Y reward (a tap adds one more piece),
// needs canAdd (the shop's checkout adds it, the account's checkout cannot). The price shown is the product's; what it takes off comes back with the next quote.
export function RewardOffers({ rewards, cartProductIds, currency, canAdd, onChoose }: {
  rewards: readonly QuoteReward[]; cartProductIds: readonly string[]; currency: string; canAdd: boolean;
  onChoose: (reward: QuoteReward, product: RewardProduct) => void;
}) {
  return <>{rewards.filter(r => r.products.length > 0 && !rewardSetAside(r)).map(reward => {
    const products = reward.products.slice(0, 6);
    return <section className="reward-offer" key={reward.promotionId} aria-label={reward.label}>
      <p className="reward-offer-label">{reward.code ? `Gutschein ${reward.code} · ` : ''}{reward.label}</p>
      <p className="reward-offer-prompt">{rewardPrompt(reward)}</p>
      <div className="reward-offer-products">{products.map(product => {
        const inCart = cartProductIds.includes(product.productId);
        const active = reward.chosenProductId === product.productId;
        return <button type="button" key={product.productId} disabled={!canAdd && (!inCart || reward.type === 'buy_x_get_y')}
          className={`reward-offer-product ${active ? 'active' : ''}`} aria-pressed={active}
          onClick={() => onChoose(reward, product)}>
          <strong>{product.productName}</strong><span>{product.needsOptions ? 'ab ' : ''}{money(product.priceCents, currency)}{inCart ? ' · im Warenkorb' : ''}</span>
        </button>;
      })}</div>
    </section>;
  })}</>;
}
