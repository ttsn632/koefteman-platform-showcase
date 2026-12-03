import type { ReactNode } from 'react';
import Icon, { type IconName } from './Icon';

// One key figure: a short label (optionally with an icon tile in the accent), the value large and a hint below.
// tone "danger" marks a value that needs attention (e.g. a waiting time over the limit); the label keeps its colour.
// trend shows the hint as a green ("up") or red ("down") pill with a trend arrow, for a change against a comparison
// value. chart is a small picture under the hint (a Sparkline of the day).
export type KeyFigureTrend = 'up' | 'down';

export default function KeyFigure({ label, value, hint, tone = 'neutral', icon, trend, chart }:
  { label: ReactNode; value: ReactNode; hint?: ReactNode; tone?: 'neutral' | 'danger'; icon?: IconName; trend?: KeyFigureTrend; chart?: ReactNode }) {
  return <div className={`key-figure${tone === 'danger' ? ' key-figure-danger' : ''}`}>
    <span className="key-figure-label">{icon && <span className="key-figure-icon"><Icon name={icon} size={16} /></span>}{label}</span>
    <strong className="key-figure-value">{value}</strong>
    {hint && <span className={trend ? `key-figure-hint key-figure-trend ${trend}` : 'key-figure-hint'}>
      {trend && <Icon name={trend === 'up' ? 'trendUp' : 'trendDown'} size={12} />}{hint}</span>}
    {chart}
  </div>;
}
