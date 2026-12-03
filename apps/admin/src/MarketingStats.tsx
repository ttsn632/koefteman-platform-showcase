import { useEffect, useRef, useState, type ReactNode } from 'react';
import { supabase } from './main';
import { formatEuro } from '@koefteman/database/product-labels';
import {
  AD_PROVIDER_LABELS, COVERAGE_LABELS, RANGE_PRESETS, adPurchaseText, adTrackingVisible, coverageText, discountText, referralFunnelActive, rewardPromotions,
  loadAdTrackingStats, loadLoyaltyCostStats, loadMarketingStats, loyaltyStatsVisible, percentText, presetRange, promotionKind, rangeProblem, rangeText,
  redemptionRateText, upsellStatsText, usesStatsText,
  type AdTrackingStats, type LoyaltyCostStats, type MarketingStats as Stats, type RangePreset, type StatsRange,
} from './marketingStatsModel';
import Panel from './ui/Panel';
import KeyFigure from './ui/KeyFigure';
import ListRow from './ui/ListRow';
import Field from './ui/Field';
import Segmented from './ui/Segmented';
import EmptyState from './ui/EmptyState';
import PageHeader from './ui/PageHeader';
import Notice from './ui/Notice';

// One block of the page. Buy-X-get-Y filters the promotion rows; Empfehlungen uses the referrals funnel key.
type Section = { key: string; title: string; description: string; render: (s: Stats) => ReactNode };
const SECTIONS: Section[] = [
  { key: 'promotions', title: 'Aktionen und Coupons', description: 'Je Aktion und Coupon: wie oft eingelöst, Umsatz der Bestellungen (nach Rabatt) und gewährter Rabatt. Eine Bestellung mit zwei Rabatten zählt bei beiden. Persönliche Empfehlungs-Belohnungen stehen unter Empfehlungen.',
    render: s => s.promotions.length ? s.promotions.map(p => <ListRow key={`${p.promotionId}-${p.trigger}`} title={p.name}
      meta={<>{promotionKind(p)}{p.publicLabel && p.publicLabel !== p.name && <> · „{p.publicLabel}“</>}<br />{usesStatsText(p)}</>}
      trailing={<strong className="stats-amount">{discountText(p)}</strong>} />) : <p className="upsell-empty">Im Zeitraum wurde keine Aktion und kein Coupon eingelöst.</p> },
  { key: 'rewards', title: 'Kaufe X – bekomme Y', description: 'Aktionen und Coupons, die ein Produkt verschenken oder vergünstigen (Kaufe X – bekomme Y, Gratisprodukt nach Wahl). Der Rabatt ist der Wert der verschenkten Stücke; die Zahlen sind auch oben enthalten.',
    render: s => { const rows = rewardPromotions(s); return rows.length ? rows.map(p => <ListRow key={`${p.promotionId}-${p.trigger}`} title={p.name} meta={<>{promotionKind(p)}<br />{usesStatsText(p)}</>}
      trailing={<strong className="stats-amount">{discountText(p)}</strong>} />) : <p className="upsell-empty">Im Zeitraum wurde keine solche Aktion eingelöst.</p>; } },
  { key: 'coupons', title: 'Gutscheincodes', description: 'Einlösungen je Code (ohne persönliche Empfehlungs-Belohnungen).',
    render: s => s.coupons.length ? s.coupons.map(c => <ListRow key={c.codeId} title={<code>{c.code}</code>}
      meta={<>{c.promotionName}<br />{usesStatsText(c)}</>} trailing={<strong className="stats-amount">{discountText(c)}</strong>} />)
      : <p className="upsell-empty">Im Zeitraum wurde kein Code eingelöst.</p> },
  { key: 'referrals', title: 'Empfehlungen', description: 'Trichter des Empfehlungsprogramms im Zeitraum: eingeladen, qualifiziert (erste Bestellung ab Mindestwert abgeschlossen) und belohnt. Persönliche Belohnungscodes zählen hier als eingelöst, nicht unter Gutscheincodes.',
    render: s => {
      const r = s.referrals;
      return <div className="key-figures">
        <KeyFigure label="Eingeladen" value={r.claimed} hint={r.pending ? `${r.pending} warten auf die erste Bestellung` : 'Claims im Zeitraum'} />
        <KeyFigure label="Qualifiziert" value={r.qualified} hint="erste Bestellung ab Mindestwert abgeschlossen" />
        <KeyFigure label="Belohnt" value={r.rewarded} hint={`${r.rewardsRedeemed} Belohnungen eingelöst`} />
        <KeyFigure label="Zur Prüfung" value={r.held} hint="Belohnungen warten auf Freigabe" />
        <KeyFigure label="Abgelehnt" value={r.refused} hint={`${r.revoked} Belohnungen widerrufen · ${r.fraud} Betrug · ${r.cancelled} storniert`} />
      </div>;
    } },
  { key: 'upselling', title: 'Upselling', description: 'Vorschläge, die der Shop im Zeitraum gezeigt hat, und davon die angenommenen mit ihrem Mehrumsatz.',
    render: s => <>
      <div className="key-figures">
        <KeyFigure label="Angezeigt" value={s.upselling.shown} />
        <KeyFigure label="Angenommen" value={s.upselling.accepted} hint={percentText(s.upselling.accepted, s.upselling.shown) ? `${percentText(s.upselling.accepted, s.upselling.shown)} der angezeigten` : 'noch keine'} />
        <KeyFigure label="Mehrumsatz" value={formatEuro(s.upselling.extraCents)} hint="Serverpreis der angenommenen Vorschläge" />
      </div>
      {s.upselling.rules.map(r => <ListRow key={r.ruleId} title={<>{r.name}{!r.isActive && <small className="upsell-headline"> · ausgeschaltet</small>}</>} meta={upsellStatsText(r)} />)}
    </> },
];

// Werbe-Tracking: the banner's decisions and the server purchase events per channel in the range. Aggregates only.
function AdTrackingPanel({ ads }: { ads: AdTrackingStats }) {
  const d = ads.decisions;
  return <Panel className="stats-section" title="Werbe-Tracking" description="Entscheidungen im Einwilligungsbanner und Kauf-Ereignisse, die der Server an Meta und TikTok gemeldet hat (nur mit Einwilligung). Nur Summen, nichts je Person.">
    <div className="key-figures">
      <KeyFigure label="Entscheidungen" value={ads.visitors} hint={`${d.grant} erlaubt · ${d.deny} abgelehnt · ${d.change} geändert · ${d.withdraw} widerrufen`} />
      <KeyFigure label="Werbung erlaubt" value={percentText(ads.allowed.any, ads.visitors) ?? '–'} hint={`Meta ${ads.allowed.meta} · TikTok ${ads.allowed.tiktok} · Google Ads ${ads.allowed.google_ads} · Google Analytics ${ads.allowed.google_analytics} (letzte Entscheidung im Zeitraum)`} />
    </div>
    {ads.purchases.length ? ads.purchases.map(p => <ListRow key={p.provider} title={AD_PROVIDER_LABELS[p.provider]} meta={adPurchaseText(p)} />)
      : <p className="upsell-empty">Im Zeitraum wurde kein Kauf-Ereignis vorgemerkt.</p>}
  </Panel>;
}

// Treueprogramm: what the free rewards of the stamp cards cost in the range against what the loyalty share in the prices
// brought, with the open claims and the actual redemption rate. Aggregates only.
function LoyaltyCostPanel({ loyalty }: { loyalty: LoyaltyCostStats }) {
  const l = loyalty;
  return <Panel className="stats-section" title="Treueprogramm" description="Gratis-Prämien der Stempelkarten zu ihren variablen Kosten (Wareneinsatz + Verpackung bei der Einlösung) gegen den Treueanteil in den Preisen. Nur Summen, nichts je Person.">
    <div className="key-figures">
      <KeyFigure label="Ist-Kosten" value={formatEuro(Math.round(l.costCents))} hint={`${l.redeemed} ${l.redeemed === 1 ? 'Prämie' : 'Prämien'} eingelöst · Plan ${formatEuro(Math.round(l.plannedCostCents))}${l.withoutCost ? ` · ${l.withoutCost} ohne Kosten` : ''}`} />
      <KeyFigure label="Treue-Erlös" value={formatEuro(Math.round(l.loyaltyRevenueCents))} hint="verkaufte Stück × heutiger Treueanteil (netto)" />
      <KeyFigure label="Deckung" value={COVERAGE_LABELS[l.coverage.light]} tone={l.coverage.light === 'red' || l.coverage.light === 'yellow' ? 'danger' : 'neutral'} hint={coverageText(l)} />
      <KeyFigure label="Offene Ansprüche" value={formatEuro(Math.round(l.openClaims.costCents))} hint={`${l.openClaims.rewards} freigeschaltet · ${l.openClaims.fractions.toFixed(1).replace('.', ',')} Prämien angesammelt (heute)${l.openClaims.withoutCost ? ` · davon ${l.openClaims.withoutCost.toFixed(1).replace('.', ',')} ohne Kosten` : ''}`} />
      <KeyFigure label="Einlösequote" value={l.redemptionRate.rate == null ? '–' : `${Math.round(l.redemptionRate.rate * 100)} %`} hint={redemptionRateText(l)} />
    </div>
    {l.cards.map(c => <ListRow key={c.cardId} title={<>{c.name}{!c.isActive && <small className="upsell-headline"> · ausgeschaltet</small>}</>}
      meta={`${c.redeemed}× eingelöst`} trailing={<strong className="stats-amount">{formatEuro(Math.round(c.costCents))}</strong>} />)}
  </Panel>;
}

// Marketing -> Statistiken: promotions, coupons, Buy-X-get-Y, referral funnel and upselling for a date range, read-only.
// Same RPC an API client or AI agent calls (marketingStatsModel.ts); the server counts, this page only shows.
export default function MarketingStats({ tenantId }: { tenantId: string }) {
  const db = supabase as any;
  const [preset, setPreset] = useState<RangePreset>('30d');
  const [custom, setCustom] = useState<StatsRange>(() => presetRange('30d', new Date()));
  const [stats, setStats] = useState<Stats | null>(null);
  const [ads, setAds] = useState<AdTrackingStats | null>(null);
  const [loyalty, setLoyalty] = useState<LoyaltyCostStats | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const request = useRef(0);
  const range = preset === 'custom' ? custom : presetRange(preset, new Date());
  const problem = rangeProblem(range);

  // Another tenant's numbers never stay on screen while the new ones load.
  useEffect(() => { setStats(null); setAds(null); setLoyalty(null); }, [tenantId]);
  useEffect(() => {
    const id = ++request.current;
    if (problem) { setStats(null); setAds(null); setLoyalty(null); setError(problem); return; }
    setLoading(true); setError('');
    // The Werbe-Tracking block is optional: when its numbers fail to load, the page goes without it.
    loadAdTrackingStats(db, tenantId, range)
      .then(next => { if (id === request.current) setAds(next); })
      .catch(() => { if (id === request.current) setAds(null); });
    // The Treueprogramm block is optional in the same way.
    loadLoyaltyCostStats(db, tenantId, range)
      .then(next => { if (id === request.current) setLoyalty(next); })
      .catch(() => { if (id === request.current) setLoyalty(null); });
    loadMarketingStats(db, tenantId, range)
      .then(next => { if (id === request.current) setStats(next); })
      .catch(e => { if (id === request.current) { setStats(null); setError(e instanceof Error ? e.message : 'Die Statistiken konnten nicht geladen werden.'); } })
      .finally(() => { if (id === request.current) setLoading(false); });
  }, [tenantId, range.from, range.to]);

  const choose = (next: RangePreset) => { if (next === 'custom') setCustom(range); setPreset(next); };
  const t = stats?.totals;
  return <div className="settings-page upsell-page stats-page">
    <PageHeader title="Statistiken"
      description={<>Bestellungen ohne Stornos, Erstattungen und gescheiterte Zahlungen, wie bei den Einlösungen unter Aktionen & Coupons · {stats
        ? `${rangeText(stats.range)}, ganze Tage${stats.range.timeZone ? ` · Zeitzone ${stats.range.timeZone}` : ''}` : rangeText(range)}</>}
      actions={<Segmented label="Zeitraum" options={RANGE_PRESETS} value={preset} onChange={choose} />} />
    {preset === 'custom' && <div className="form-grid stats-range">
      <Field label="Von">{id => <input id={id} type="date" value={custom.from} max={custom.to || undefined} onChange={e => setCustom({ ...custom, from: e.target.value })} />}</Field>
      <Field label="Bis">{id => <input id={id} type="date" value={custom.to} min={custom.from || undefined} onChange={e => setCustom({ ...custom, to: e.target.value })} />}</Field>
    </div>}
    {error && <Notice tone="danger">{error}</Notice>}
    {!stats && !error && loading && <EmptyState compact title="Lädt …" />}
    {stats && t && <div aria-busy={loading}>
      <div className="key-figures">
        <KeyFigure label="Umsatz" value={formatEuro(t.revenueCents)} hint={`${t.orders} ${t.orders === 1 ? 'Bestellung' : 'Bestellungen'}`} />
        <KeyFigure label="Mit Rabatt" value={t.discountedOrders} hint={`${percentText(t.discountedOrders, t.orders) ?? '0 %'} der Bestellungen · ${formatEuro(t.discountedRevenueCents)}`} />
        <KeyFigure label="Rabatt gesamt" value={`−${formatEuro(t.discountCents)}`} hint={`${t.uses}× eingelöst, davon ${t.couponUses}× mit Code`} />
        <KeyFigure label="Upselling" value={formatEuro(stats.upselling.extraCents)} hint={`${stats.upselling.accepted} von ${stats.upselling.shown} Vorschlägen angenommen`} />
      </div>
      {t.orders === 0 && stats.upselling.shown === 0 && !referralFunnelActive(stats.referrals)
        ? <EmptyState icon="statistics" title="Keine Zahlen in diesem Zeitraum.">Wähle einen längeren Zeitraum.</EmptyState>
        : SECTIONS.map(s => <Panel key={s.key} className="stats-section" title={s.title} description={s.description}>{s.render(stats)}</Panel>)}
      {loyalty && loyaltyStatsVisible(loyalty) && <LoyaltyCostPanel loyalty={loyalty} />}
      {ads && adTrackingVisible(ads) && <AdTrackingPanel ads={ads} />}
    </div>}
  </div>;
}
