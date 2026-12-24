"use client";

import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import type { Timeline } from "@/rewind/ledger/history";
import { fmtDate, fmtUnits } from "@/rewind/model/format";
import styles from "./TimeMachine.module.css";

const PAD = { l: 52, r: 14, t: 14, b: 26 };

/**
 * The recorded total for the filtered scope over time, as a step line, with
 * the retrospective interpretation dashed where a later compensation changes
 * it, observation and detection markers, and the selected boundary. Clicking
 * picks the nearest listed posting. The range input beside it is the
 * keyboard-accessible control; this drawing is supplementary.
 */
export function TimelineChart({
  tl,
  from,
  to,
  cursorAt,
  onPick,
  label,
}: {
  tl: Timeline;
  from: string;
  to: string;
  cursorAt: string;
  onPick: (k: number) => void;
  label: string;
}) {
  // Drawn at the real pixel width so labels never stretch.
  const ref = useRef<SVGSVGElement>(null);
  const [W, setW] = useState(900);
  const [H, setH] = useState(190);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setW(Math.max(280, Math.round(r.width)));
      setH(Math.max(110, Math.round(r.height)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const t0 = Date.parse(from);
  const t1 = Date.parse(to);
  const x = (iso: string) => PAD.l + ((Date.parse(iso) - t0) / Math.max(1, t1 - t0)) * (W - PAD.l - PAD.r);

  const { recorded, corrected, y, ticks, visible } = useMemo(() => {
    const inRange = tl.points.filter((p) => p.txn.at >= from && p.txn.at <= to);
    const startValue = [...tl.points].reverse().find((p) => p.txn.at < from)?.recorded ?? tl.opening;
    const startCorr = [...tl.points].reverse().find((p) => p.txn.at < from)?.corrected ?? tl.opening;
    const values = [startValue, ...inRange.map((p) => p.recorded), ...inRange.map((p) => p.corrected)];
    const lo = Math.min(...values);
    const hi = Math.max(...values);
    const span = Math.max(1, hi - lo);
    const yy = (v: number) => PAD.t + (1 - (v - lo + span * 0.08) / (span * 1.16)) * (H - PAD.t - PAD.b);
    const path = (key: "recorded" | "corrected", start: number) => {
      let d = `M${PAD.l},${yy(start)}`;
      let last = start;
      for (const p of inRange) {
        const px = x(p.txn.at);
        d += ` H${px} V${yy(p[key])}`;
        last = p[key];
      }
      return `${d} H${W - PAD.r} V${yy(last)}`;
    };
    const differs = inRange.some((p) => p.corrected !== p.recorded) || startCorr !== startValue;
    return {
      recorded: path("recorded", startValue),
      corrected: differs ? path("corrected", startCorr) : null,
      y: yy,
      ticks: [lo, Math.round((lo + hi) / 2), hi],
      visible: inRange,
    };
    // x depends only on from, to and the size, which are listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tl, from, to, W, H]);

  const days = useMemo(() => {
    const out: string[] = [];
    const spanMs = t1 - t0;
    const hourly = spanMs <= 8 * 3_600_000;
    if (hourly) {
      for (let t = Math.ceil(t0 / 3_600_000) * 3_600_000; t <= t1; t += 3_600_000) out.push(new Date(t).toISOString());
    } else for (let t = t0; t <= t1; t += 86_400_000 * (W < 600 ? 10 : 5)) out.push(new Date(t).toISOString());
    return { list: out, oneDay: hourly };
  }, [t0, t1, W]);

  const pick = (e: MouseEvent<SVGSVGElement>) => {
    if (!visible.length) return;
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    let best = visible[0]!;
    for (const p of visible) if (Math.abs(x(p.txn.at) - px) < Math.abs(x(best.txn.at) - px)) best = p;
    onPick(best.k);
  };

  const cx = Math.max(PAD.l, Math.min(W - PAD.r, x(cursorAt)));
  return (
    <svg ref={ref} viewBox={`0 0 ${W} ${H}`} className={styles.chart} onClick={pick} role="img" aria-label={label}>
      {ticks.map((v) => (
        <g key={v} className={styles.grid}>
          <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} vectorEffect="non-scaling-stroke" />
          <text x={PAD.l - 8} y={y(v) + 4} textAnchor="end">
            {fmtUnits(v)}
          </text>
        </g>
      ))}
      {days.list.map((d) => (
        <text key={d} className={styles.axis} x={x(d)} y={H - 6} textAnchor="middle">
          {days.oneDay ? d.slice(11, 16) : fmtDate(d)}
        </text>
      ))}
      {corrected ? <path d={corrected} className={styles.corrected} vectorEffect="non-scaling-stroke" /> : null}
      <path d={recorded} className={styles.recorded} vectorEffect="non-scaling-stroke" />
      {tl.markers
        .filter((m) => m.at >= from && m.at <= to)
        .map((m) => (
          <rect
            key={m.id}
            className={styles.marker}
            data-kind={m.kind}
            data-variance={m.variance !== null && m.variance !== 0}
            x={x(m.at) - 4}
            y={H - PAD.b - 9}
            width={8}
            height={8}
            transform={`rotate(45 ${x(m.at)} ${H - PAD.b - 5})`}
          >
            <title>{m.label}</title>
          </rect>
        ))}
      <line className={styles.cursor} x1={cx} x2={cx} y1={PAD.t - 6} y2={H - PAD.b} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
