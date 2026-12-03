// A small line of values (v2 "spark"), e.g. the day's revenue by hour under a key figure: a line with a faint area
// under it, in the current text colour, stretched to the width it gets. Decorative; the figure next to it carries the
// number.
export default function Sparkline({ values, className = '' }: { values: readonly number[]; className?: string }) {
  if (values.length < 2) return null;
  const w = 120, h = 28;
  const max = Math.max(...values), min = Math.min(...values);
  const points = values.map((v, i) => [(i / (values.length - 1)) * w, h - 3 - ((v - min) / (max - min || 1)) * (h - 6)]);
  const line = points.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  return <svg className={`sparkline ${className}`.trim()} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
    <path d={`${line} L ${w} ${h} L 0 ${h} Z`} fill="currentColor" opacity=".08" />
    <path d={line} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
  </svg>;
}
