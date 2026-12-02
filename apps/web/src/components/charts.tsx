import { useId, useState, type ReactNode } from 'react';

/**
 * Small, dependency-free charts for organizer reports.
 *
 * Conventions (from the data-viz guidelines this app follows):
 * - one series per chart, in the accent colour; the title names it (no legend)
 * - columns at most 24px wide, 4px rounded top, square at the baseline
 * - hairline, solid, recessive gridlines; text never wears the data colour
 * - every value is reachable without hovering: "Show as table"
 * - hover and keyboard focus show the same tooltip
 */

export function StatTile({
  label,
  value,
  detail,
  hero = false,
}: {
  label: string;
  value: ReactNode;
  detail?: ReactNode;
  /** The one number the view leads with. Use once per view. */
  hero?: boolean;
}) {
  return (
    <div className={`stat-tile${hero ? ' stat-tile--hero' : ''}`}>
      <p className="stat-label">{label}</p>
      <p className="stat-value">{value}</p>
      {detail && <p className="stat-detail">{detail}</p>}
    </div>
  );
}

/** Part of a whole: e.g. 312 of 450 sold. The track is a lighter step of the fill's hue. */
export function Meter({
  label,
  value,
  max,
  detail,
}: {
  label: string;
  value: number;
  max: number;
  detail?: string;
}) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return (
    <div className="meter">
      <div className="meter-head">
        <span>{label}</span>
        <span className="meter-figure">
          {value.toLocaleString()} / {max.toLocaleString()}
          <span className="muted"> · {Math.round(pct)}%</span>
        </span>
      </div>
      <div
        className="meter-track"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={`${value} of ${max}${detail ? `, ${detail}` : ''}`}
      >
        <span style={{ width: `${pct}%` }} />
      </div>
      {detail && <p className="muted small meter-detail">{detail}</p>}
    </div>
  );
}

export interface Column {
  key: string;
  /** Short x-axis label, e.g. "3 Dec". */
  label: string;
  /** Tooltip heading, e.g. "Wed, 3 Dec 2026". */
  title: string;
  value: number;
}

/** Round numbers for the axis: 0, 5, 10, 15… with at most ~4 steps. */
export function niceTicks(max: number): number[] {
  if (max <= 0) return [0, 1];
  const rough = max / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step =
    [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s >= rough) ?? 10 * magnitude;
  const ticks = [];
  for (let t = 0; t < max + step; t += step) ticks.push(Math.round(t * 100) / 100);
  return ticks;
}

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const tickLabel = (v: number) => (v >= 10_000 ? compact.format(v) : v.toLocaleString());

/** Single-series column chart with per-column hover/focus tooltips and a table view. */
export function ColumnChart({
  title,
  data,
  format = (v) => v.toLocaleString(),
  valueName,
  emptyText = 'Nothing yet.',
}: {
  title: string;
  data: Column[];
  format?: (value: number) => string;
  /** Column header for the table view, e.g. "Tickets". */
  valueName: string;
  emptyText?: string;
}) {
  const headingId = useId();
  const [active, setActive] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);

  const H = 200;
  const top = 12;
  const bottom = 24;
  const left = 44;
  const slot = 28;
  const W = Math.max(320, left + data.length * slot + 8);
  const plotH = H - top - bottom;
  const ticks = niceTicks(Math.max(0, ...data.map((d) => d.value)));
  const yMax = ticks.at(-1)!;
  const y = (v: number) => top + plotH - (v / yMax) * plotH;
  const barW = Math.min(24, slot * 0.6);
  const labelEvery = Math.max(1, Math.ceil(data.length / 8));

  /** A column: square at the baseline, 4px rounded top (radius shrinks for short columns). */
  const columnPath = (x: number, v: number) => {
    const h = (v / yMax) * plotH;
    if (h <= 0) return '';
    const r = Math.min(4, h, barW / 2);
    const base = top + plotH;
    const t = base - h;
    return `M${x},${base} V${t + r} Q${x},${t} ${x + r},${t} H${x + barW - r} Q${x + barW},${t} ${x + barW},${t + r} V${base} Z`;
  };

  return (
    <figure className="chart" aria-labelledby={headingId}>
      <figcaption className="chart-head">
        <h3 id={headingId}>{title}</h3>
        {data.length > 0 && (
          <button type="button" className="link-button small" onClick={() => setAsTable((t) => !t)}>
            {asTable ? 'Show as chart' : 'Show as table'}
          </button>
        )}
      </figcaption>

      {data.length === 0 ? (
        <p className="muted">{emptyText}</p>
      ) : asTable ? (
        <table className="table chart-table">
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col" className="num">
                {valueName}
              </th>
            </tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.key}>
                <td>{d.title}</td>
                <td className="num">{format(d.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="chart-plot" onMouseLeave={() => setActive(null)}>
          <svg viewBox={`0 0 ${W} ${H}`} role="presentation" preserveAspectRatio="xMinYMin meet">
            {ticks.map((t) => (
              <g key={t}>
                <line className="chart-grid" x1={left} x2={W} y1={y(t)} y2={y(t)} />
                <text
                  className="chart-tick"
                  x={left - 6}
                  y={y(t)}
                  textAnchor="end"
                  dominantBaseline="middle"
                >
                  {tickLabel(t)}
                </text>
              </g>
            ))}
            {data.map((d, i) => {
              const x = left + i * slot + (slot - barW) / 2;
              return (
                <g key={d.key}>
                  <path
                    className={`chart-col${active === i ? ' is-active' : ''}`}
                    d={columnPath(x, d.value)}
                  />
                  {i % labelEvery === 0 && (
                    <text className="chart-tick" x={x + barW / 2} y={H - 6} textAnchor="middle">
                      {d.label}
                    </text>
                  )}
                  {/* The hit target is the whole slot, not just the painted column. */}
                  <rect
                    className="chart-hit"
                    x={left + i * slot}
                    y={top}
                    width={slot}
                    height={plotH}
                    tabIndex={0}
                    role="img"
                    aria-label={`${d.title}: ${format(d.value)}`}
                    onMouseEnter={() => setActive(i)}
                    onFocus={() => setActive(i)}
                    onBlur={() => setActive(null)}
                  />
                </g>
              );
            })}
          </svg>
          {active !== null && data[active] && (
            <div
              className="chart-tooltip"
              role="presentation"
              style={{ left: `${((left + active * slot + slot / 2) / W) * 100}%` }}
            >
              <strong>{format(data[active].value)}</strong>
              <span>{data[active].title}</span>
            </div>
          )}
        </div>
      )}
    </figure>
  );
}
