"use client";

import { useMemo, useState } from "react";
import type { FlowTotals, SeriesPoint } from "@/rewind/model/engine";
import { fmtDate, fmtTime, fmtUnits } from "@/rewind/model/format";
import styles from "./ModularOverview.module.css";

/* ---------------- integrity rings ---------------- */

export interface RingDatum {
  key: string;
  label: string;
  value: number;
  total: number;
  detail: string;
}

export function Rings({ rings }: { rings: RingDatum[] }) {
  const radii = [88, 66, 44];
  return (
    <div className={styles.rings}>
      <svg viewBox="0 0 200 200" className={styles.ringSvg} aria-hidden="true">
        {rings.map((r, i) => {
          const radius = radii[i]!;
          const c = 2 * Math.PI * radius;
          const frac = r.total === 0 ? 0 : r.value / r.total;
          return (
            <g key={r.key} data-ring={r.key}>
              <circle cx="100" cy="100" r={radius} className={styles.ringTrack} />
              <circle
                cx="100"
                cy="100"
                r={radius}
                className={styles.ringValue}
                strokeDasharray={c}
                strokeDashoffset={c * (1 - frac)}
                transform="rotate(-90 100 100)"
              />
            </g>
          );
        })}
      </svg>
      <dl className={styles.ringLegend}>
        {rings.map((r) => (
          <div key={r.key} data-ring={r.key} data-hint={`${r.value} of ${r.total} ${r.detail}`} tabIndex={0}>
            <dt>{r.label}</dt>
            <dd>
              <span className={styles.ringNumber}>
                {r.total === 0 ? "n/a" : `${r.value}/${r.total}`}
              </span>
              <span className={styles.srOnly}>{r.detail}</span>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/* ---------------- stock history ---------------- */

export function HistoryChart({
  series,
  previewSeries,
  marker,
  dayScale,
}: {
  series: SeriesPoint[];
  previewSeries: SeriesPoint[] | null;
  marker: { at: string; label: string } | null;
  dayScale: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 1000;
  const H = 260;
  const values = [
    ...series.flatMap((p) => [p.ledger, p.corrected]),
    ...(previewSeries?.map((p) => p.corrected) ?? []),
  ];
  const minV = Math.min(...values);
  const maxV = Math.max(...values);
  const pad = Math.max(10, (maxV - minV) * 0.12);
  const lo = Math.max(0, Math.floor((minV - pad) / 10) * 10);
  const hi = Math.ceil((maxV + pad) / 10) * 10;
  const t0 = Date.parse(series[0]!.at);
  const t1 = Date.parse(series[series.length - 1]!.at);
  const x = (at: string) => ((Date.parse(at) - t0) / (t1 - t0)) * W;
  const y = (v: number) => H - ((v - lo) / (hi - lo)) * H;
  const step = (pts: SeriesPoint[], key: "ledger" | "corrected") =>
    pts.map((p, i) => {
      const px = x(p.at).toFixed(1);
      const py = y(p[key]).toFixed(1);
      if (i === 0) return `M${px},${py}`;
      return `H${px}V${py}`;
    }).join("");
  const differs = series.some((p) => p.corrected !== p.ledger);
  const ticks = useMemo(() => [0, 1, 2, 3].map((i) => lo + ((hi - lo) * i) / 3), [lo, hi]);
  const xTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => new Date(t0 + (t1 - t0) * f).toISOString());
  const hp = hover === null ? null : series[hover]!;
  const pp = hover === null || !previewSeries ? null : previewSeries[hover]!;

  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    setHover(Math.round(f * (series.length - 1)));
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowRight") setHover((h) => Math.min(series.length - 1, (h ?? -1) + 1));
    else if (e.key === "ArrowLeft") setHover((h) => Math.max(0, (h ?? series.length) - 1));
    else if (e.key === "Escape") setHover(null);
    else return;
    e.preventDefault();
  };

  return (
    <div className={styles.chart}>
      <div className={styles.chartGrid}>
        <div
          className={styles.plot}
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
          onKeyDown={onKey}
          onBlur={() => setHover(null)}
          tabIndex={0}
          role="img"
          aria-label={`Stock history from ${fmtUnits(series[0]!.ledger)} to ${fmtUnits(series[series.length - 1]!.ledger)} units. Use arrow keys to read values.`}
        >
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
            {ticks.map((t) => (
              <line key={t} x1="0" x2={W} y1={y(t)} y2={y(t)} className={styles.gridLine} vectorEffect="non-scaling-stroke" />
            ))}
            {marker ? (
              <line x1={x(marker.at)} x2={x(marker.at)} y1="0" y2={H} className={styles.markerLine} vectorEffect="non-scaling-stroke" />
            ) : null}
            {previewSeries ? (
              <path d={step(previewSeries, "corrected")} className={styles.previewLine} vectorEffect="non-scaling-stroke" />
            ) : null}
            {differs ? <path d={step(series, "corrected")} className={styles.correctedLine} vectorEffect="non-scaling-stroke" /> : null}
            <path d={step(series, "ledger")} className={styles.ledgerLine} vectorEffect="non-scaling-stroke" />
            {hp ? <line x1={x(hp.at)} x2={x(hp.at)} y1="0" y2={H} className={styles.crosshair} vectorEffect="non-scaling-stroke" /> : null}
          </svg>
          {marker ? (
            <span
              className={styles.markerLabel}
              style={{ left: `${(x(marker.at) / W) * 100}%` }}
              data-side={x(marker.at) / W > 0.6 ? "left" : "right"}
            >
              {marker.label}
            </span>
          ) : null}
          {hp ? (
            <div
              className={styles.tooltip}
              style={{ left: `${(x(hp.at) / W) * 100}%` }}
              data-side={hover! > series.length / 2 ? "left" : "right"}
            >
              <span className={styles.tooltipTime}>
                {fmtDate(hp.at)} {fmtTime(hp.at)}
              </span>
              <span>
                <i data-key="ledger" /> As recorded <b>{fmtUnits(hp.ledger)}</b>
              </span>
              {differs ? (
                <span>
                  <i data-key="corrected" /> After fixes <b>{fmtUnits(hp.corrected)}</b>
                </span>
              ) : null}
              {pp ? (
                <span>
                  <i data-key="preview" /> If fixed <b>{fmtUnits(pp.corrected)}</b>
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className={styles.yAxis} aria-hidden="true">
          {[...ticks].reverse().map((t) => (
            <span key={t}>{fmtUnits(Math.round(t))}</span>
          ))}
        </div>
      </div>
      <div className={styles.xAxis} aria-hidden="true">
        {xTicks.map((t) => (
          <span key={t}>{dayScale ? fmtDate(t) : fmtTime(t).replace(" UTC", "")}</span>
        ))}
      </div>
      <div className={styles.chartKey}>
        <span>
          <i data-key="ledger" /> What the records say
        </span>
        {differs ? (
          <span>
            <i data-key="corrected" /> After the fix
          </span>
        ) : null}
        {previewSeries ? (
          <span>
            <i data-key="preview" /> If you approve the fix
          </span>
        ) : null}
      </div>
    </div>
  );
}

/* ---------------- transaction flow ---------------- */

export function FlowRibbons({ totals }: { totals: FlowTotals }) {
  const left = [
    { key: "receipts", label: "Deliveries received", value: totals.receipts },
    { key: "transfersIn", label: "Transfers in", value: totals.transfersIn },
  ];
  const right = [
    { key: "sales", label: "Sales", value: totals.sales },
    { key: "transfersOut", label: "Transfers out", value: totals.transfersOut },
  ];
  const inTotal = left.reduce((a, b) => a + b.value, 0);
  const outTotal = right.reduce((a, b) => a + b.value, 0);
  const scale = 150 / Math.max(1, inTotal, outTotal);
  const W = 640;
  const cx = W / 2;
  const top = 25;
  const gap = 10;

  const bands = (items: typeof left, side: "in" | "out") => {
    let edgeY = top;
    let nodeY = top + (150 - (side === "in" ? inTotal : outTotal) * scale) / 2;
    return items.map((item) => {
      const h = Math.max(item.value > 0 ? 2 : 0, item.value * scale);
      const ex = side === "in" ? 150 : W - 150;
      const nx = side === "in" ? cx - 14 : cx + 14;
      const d =
        side === "in"
          ? `M${ex},${edgeY} C${(ex + nx) / 2},${edgeY} ${(ex + nx) / 2},${nodeY} ${nx},${nodeY} V${nodeY + h} C${(ex + nx) / 2},${nodeY + h} ${(ex + nx) / 2},${edgeY + h} ${ex},${edgeY + h} Z`
          : `M${nx},${nodeY} C${(ex + nx) / 2},${nodeY} ${(ex + nx) / 2},${edgeY} ${ex},${edgeY} V${edgeY + h} C${(ex + nx) / 2},${edgeY + h} ${(ex + nx) / 2},${nodeY + h} ${nx},${nodeY + h} Z`;
      const labelY = edgeY + h / 2;
      edgeY += h + gap;
      nodeY += h;
      return { ...item, d, labelY, side };
    });
  };
  // Zero-volume bands are omitted from the drawing; the totals below still list them.
  const all = [...bands(left.filter((b) => b.value > 0), "in"), ...bands(right.filter((b) => b.value > 0), "out")];
  if (all.length === 0) {
    return <p className={styles.flowEmpty}>No inbound or outbound postings in this range.</p>;
  }

  return (
    <div className={styles.flow}>
      <svg viewBox={`0 0 ${W} 210`} className={styles.flowSvg} role="img" aria-label={`Inbound ${fmtUnits(inTotal)} units, outbound ${fmtUnits(outTotal)} units.`}>
        {all.map((b, i) => (
          <path key={b.key} d={b.d} className={styles.ribbon} style={{ opacity: 0.28 + i * 0.1 }} />
        ))}
        <rect x={cx - 14} y={top - 4} width={28} height={158} rx={6} className={styles.flowNode} />
        {all.map((b) => (
          <g key={`${b.key}-label`} className={styles.flowLabel}>
            <text x={b.side === "in" ? 140 : W - 140} y={b.labelY - 3} textAnchor={b.side === "in" ? "end" : "start"} className={styles.flowValue}>
              {fmtUnits(b.value)}
            </text>
            <text x={b.side === "in" ? 140 : W - 140} y={b.labelY + 14} textAnchor={b.side === "in" ? "end" : "start"}>
              {b.label}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}
