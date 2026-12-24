"use client";

import { ProductLabel } from "@/views/shared/Plain";
import { productNameOf as pn, plainIncidentTitle as pit } from "@/rewind/plain/labels";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStudyTheme } from "@/lib/prefs";
import {
  facilitySummary,
  incidentStatus,
  onHand,
  transactionsBetween,
  transferLinks,
} from "@/rewind/model/engine";
import { fmtDate, fmtLocalTime, fmtMoney, fmtSigned, fmtTime, fmtUnits } from "@/rewind/model/format";
import { HUB_NAME, networkSites } from "@/rewind/model/fixtures";
import type { FacilityId } from "@/rewind/model/types";
import { Icon } from "@/views/shared/Icon";
import { Popover } from "@/views/shared/Popover";
import { usePrefersReducedMotion } from "@/views/shared/hooks";
import { useSession } from "@/views/shared/session";
import { useLinks } from "@/views/shared/links";
import tokens from "@/views/shared/tokens.module.css";
import { COUNTRIES } from "./geo-data";
import styles from "./GeoNetwork.module.css";

const COS = Math.cos((42 * Math.PI) / 180);
const project = (lon: number, lat: number) => ({ x: (lon + 130) * COS * 10, y: (70 - lat) * 10 });
// Frames the contiguous United States, with room below for the facility tray.
const HOME = { x: 10, y: 200, w: 480, h: 300 };
const FOCUS_W = 250;
// On a narrow map only names fit, each on the side with room for it. Units stay in the tray below.
const NARROW_LABEL: Record<string, "above" | "below"> = { den: "below", col: "above", aus: "below", rtm: "below", sjc: "above", nyc: "above" };
const RANGES = {
  week: { label: "7 days", since: "2026-11-24T00:00:00.000Z" },
  month: { label: "30 days", since: "2026-11-01T00:00:00.000Z" },
} as const;
type RangeKey = keyof typeof RANGES;
type View = typeof HOME;
/** View that frames one facility in the upper third, clear of the dossier tray. */
function viewFor(lon: number, lat: number) {
  const p = project(lon, lat);
  const h = FOCUS_W * (HOME.h / HOME.w);
  return { x: p.x - FOCUS_W * 0.5, y: p.y - h * 0.24, w: FOCUS_W, h };
}

export function GeoNetwork({ initialFacility = null }: { initialFacility?: FacilityId | null } = {}) {
  // Read-only network view of whichever session is active (shared in /app).
  const { state: STATE } = useSession();
  const nav = useLinks();
  const [theme, setTheme] = useStudyTheme();
  const reducedMotion = usePrefersReducedMotion();
  const [range, setRange] = useState<RangeKey>("month");
  const [sku, setSku] = useState<string>("all");
  const [selected, setSelected] = useState<FacilityId | null>(initialFacility);
  const [layers, setLayers] = useState({ routes: true, labels: true });
  const [view, setView] = useState<View>(() => {
    const f = initialFacility ? STATE.facilities.find((x) => x.id === initialFacility) : undefined;
    return f ? viewFor(f.lon, f.lat) : HOME;
  });
  const [pxPerUnit, setPxPerUnit] = useState(1);
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ x: number; y: number; view: View } | null>(null);
  const anim = useRef<number>(0);

  const since = RANGES[range].since;
  const links = useMemo(() => transferLinks(STATE, since).filter((l) => sku === "all" || l.sku === sku), [STATE, since, sku]);
  const facilities = useMemo(
    () =>
      STATE.facilities.map((f) => ({
        f,
        p: project(f.lon, f.lat),
        units: onHand(STATE, { facilityId: f.id, sku: sku === "all" ? undefined : sku }),
        summary: facilitySummary(STATE, f.id, since),
      })),
    [STATE, since, sku],
  );
  const maxUnits = Math.max(...facilities.map((x) => x.units));
  const sel = facilities.find((x) => x.f.id === selected) ?? null;
  const selPostings = useMemo(
    () => (selected ? transactionsBetween(STATE, since, { facilityId: selected, sku: sku === "all" ? undefined : sku }) : []),
    [STATE, selected, since, sku],
  );
  const selIncidents = selected ? STATE.incidents.filter((i) => i.facilityId === selected && i.detectedAt >= since) : [];

  // Keep marker sizes constant on screen while the map zooms.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const ro = new ResizeObserver(() => {
      const r = svg.getBoundingClientRect();
      setPxPerUnit(Math.min(r.width / view.w, r.height / view.h));
    });
    ro.observe(svg);
    const r = svg.getBoundingClientRect();
    setPxPerUnit(Math.min(r.width / view.w, r.height / view.h));
    return () => ro.disconnect();
  }, [view.w, view.h]);
  const s = 1 / pxPerUnit; // svg units per screen pixel
  const narrow = pxPerUnit < 1.2;

  const animateTo = useCallback(
    (target: View) => {
      cancelAnimationFrame(anim.current);
      if (reducedMotion) {
        setView(target);
        return;
      }
      const from = { ...view };
      const start = performance.now();
      const step = () => {
        const k = Math.min(1, (performance.now() - start) / 650);
        const e = k >= 1 ? 1 : 1 - Math.pow(2, -10 * k);
        setView({
          x: from.x + (target.x - from.x) * e,
          y: from.y + (target.y - from.y) * e,
          w: from.w + (target.w - from.w) * e,
          h: from.h + (target.h - from.h) * e,
        });
        if (k < 1) anim.current = requestAnimationFrame(step);
      };
      anim.current = requestAnimationFrame(step);
    },
    [reducedMotion, view],
  );

  const zoomAt = (cx: number, cy: number, factor: number) => {
    setView((v) => {
      const w = Math.min(1800, Math.max(90, v.w * factor));
      const f = w / v.w;
      const h = v.h * f;
      return { x: cx - (cx - v.x) * f, y: cy - (cy - v.y) * f, w, h };
    });
  };

  const toSvg = (clientX: number, clientY: number) => {
    const svg = svgRef.current!;
    const pt = new DOMPoint(clientX, clientY).matrixTransform(svg.getScreenCTM()!.inverse());
    return { x: pt.x, y: pt.y };
  };

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = toSvg(e.clientX, e.clientY);
      zoomAt(p.x, p.y, Math.exp(e.deltaY * 0.0015));
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, []);

  const focusFacility = (id: FacilityId | null) => {
    setSelected(id);
    const target = facilities.find((x) => x.f.id === id);
    if (target) animateTo(viewFor(target.f.lon, target.f.lat));
  };

  const onKeyMap = (e: React.KeyboardEvent) => {
    const step = view.w * 0.1;
    const map: Record<string, () => void> = {
      ArrowLeft: () => setView((v) => ({ ...v, x: v.x - step })),
      ArrowRight: () => setView((v) => ({ ...v, x: v.x + step })),
      ArrowUp: () => setView((v) => ({ ...v, y: v.y - step })),
      ArrowDown: () => setView((v) => ({ ...v, y: v.y + step })),
      "+": () => zoomAt(view.x + view.w / 2, view.y + view.h / 2, 0.8),
      "=": () => zoomAt(view.x + view.w / 2, view.y + view.h / 2, 0.8),
      "-": () => zoomAt(view.x + view.w / 2, view.y + view.h / 2, 1.25),
      "0": () => animateTo(HOME),
    };
    const fn = map[e.key];
    if (fn) {
      e.preventDefault();
      fn();
    }
  };

  const graticule = useMemo(() => {
    const lines: string[] = [];
    for (let lon = -170; lon <= 60; lon += 10) {
      const a = project(lon, 84);
      const b = project(lon, 5);
      lines.push(`M${a.x},${a.y}V${b.y}`);
    }
    for (let lat = 10; lat <= 80; lat += 10) {
      const a = project(-170, lat);
      const b = project(60, lat);
      lines.push(`M${a.x},${a.y}H${b.x}`);
    }
    return lines.join("");
  }, []);

  const maxLink = Math.max(1, ...links.map((l) => l.qty));

  return (
    <div className={`${tokens.root} ${styles.root}`} data-theme={theme}>
      <h1 className={styles.srOnly}>Acme Logistics facility network</h1>

      <svg
        ref={svgRef}
        className={styles.map}
        viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
        role="application"
        aria-label="Map of the facility network. Arrow keys pan, plus and minus zoom, 0 resets. Facilities are listed below the map as buttons."
        tabIndex={0}
        onKeyDown={onKeyMap}
        onPointerDown={(e) => {
          if ((e.target as Element).closest("[data-facility]")) return;
          (e.currentTarget as SVGSVGElement).setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY, view };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          setView({ ...d.view, x: d.view.x - (e.clientX - d.x) * s, y: d.view.y - (e.clientY - d.y) * s });
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
      >
        <path d={graticule} className={styles.graticule} vectorEffect="non-scaling-stroke" />
        <g className={styles.land}>
          {COUNTRIES.map((c) => (
            <path
              key={c.iso + c.name}
              d={c.d}
              data-home={c.iso === "USA"}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </g>

        {layers.routes ? (
          <g className={styles.routes}>
            {links.map((l, i) => {
              const a = facilities.find((x) => x.f.id === l.from)!.p;
              const b = facilities.find((x) => x.f.id === l.to)!.p;
              // Fan out routes that share the same pair of facilities so none hide another.
              const pair = [l.from, l.to].sort().join("-");
              const nth = links.slice(0, i).filter((o) => [o.from, o.to].sort().join("-") === pair).length;
              const mx = (a.x + b.x) / 2;
              const my = Math.min(a.y, b.y) - Math.abs(a.x - b.x) * (0.18 + nth * 0.12) - nth * 18;
              const active = !selected || l.from === selected || l.to === selected;
              const labelled = (selected !== null && active) || view.w < HOME.w * 0.52;
              return (
                <g key={l.ref} data-active={active}>
                  <path
                    d={`M${a.x},${a.y} Q${mx},${my} ${b.x},${b.y}`}
                    strokeWidth={1.5 + (l.qty / maxLink) * 4}
                    vectorEffect="non-scaling-stroke"
                  />
                  {labelled ? (
                    <text x={mx} y={(a.y + 2 * my + b.y) / 4 - 6 * s} fontSize={11 * s} textAnchor="middle">
                      {l.ref} · {fmtUnits(l.qty)} {pn(l.sku)} · {fmtDate(l.at)}
                    </text>
                  ) : null}
                </g>
              );
            })}
          </g>
        ) : null}

        <g>
          {networkSites.map((site) => {
            const p = project(site.lon, site.lat);
            // San Jose sits just above Los Angeles, so its label goes above the marker.
            const above = site.id === "sjc";
            return (
              <g key={site.id} className={styles.site} transform={`translate(${p.x} ${p.y})`} data-hint={`${site.city}. ${site.role}. No stock is recorded here.`}>
                <rect x={-5 * s} y={-5 * s} width={10 * s} height={10 * s} rx={2 * s} vectorEffect="non-scaling-stroke" />
                {layers.labels ? (
                  <g className={styles.markerLabel} fontSize={12 * s}>
                    {narrow ? (
                      <text y={NARROW_LABEL[site.id] === "above" ? -11 * s : 20 * s} textAnchor="middle" className={styles.markerName}>
                        {site.city}
                      </text>
                    ) : (
                      <>
                        <text x={(above ? -8 : 15) * s} y={(above ? -27 : -2) * s} className={styles.markerName}>
                          {site.city}
                        </text>
                        <text x={(above ? -8 : 15) * s} y={(above ? -12 : 13) * s}>
                          {site.id === "sjc" ? "Headquarters" : "No stock here"}
                        </text>
                      </>
                    )}
                  </g>
                ) : null}
              </g>
            );
          })}
          {facilities.map(({ f, p, units, summary }) => {
            const r = (narrow ? 4 + Math.sqrt(units / Math.max(1, maxUnits)) * 6 : 7 + Math.sqrt(units / Math.max(1, maxUnits)) * 14) * s;
            const alert = summary.openIncidents > 0;
            return (
              <g
                key={f.id}
                data-facility={f.id}
                className={styles.marker}
                data-selected={selected === f.id}
                data-alert={alert}
                transform={`translate(${p.x} ${p.y})`}
                onClick={() => focusFacility(selected === f.id ? null : f.id)}
              >
                <circle r={r + 5 * s} className={styles.markerHalo} />
                <circle r={r} className={styles.markerDot} />
                {alert ? <circle r={r + 10 * s} className={styles.markerAlert} vectorEffect="non-scaling-stroke" /> : null}
                {layers.labels ? (
                  <g className={styles.markerLabel} fontSize={12 * s}>
                    {narrow ? (
                      <text y={NARROW_LABEL[f.id] === "above" ? -r - 9 * s : r + 18 * s} textAnchor="middle" className={styles.markerName}>
                        {f.city}
                      </text>
                    ) : (
                      <>
                        <text x={r + 10 * s} y={-2 * s} className={styles.markerName}>
                          {f.city}
                        </text>
                        <text x={r + 10 * s} y={13 * s}>
                          {fmtUnits(units)} units{alert ? " · 1 open incident" : ""}
                        </text>
                      </>
                    )}
                  </g>
                ) : null}
              </g>
            );
          })}
        </g>
      </svg>

      <header className={styles.bar}>
        {!nav.embedded ? (
          <>
            <span className={styles.wordmark}>Rewind</span>
            <span className={styles.barTitle}>Network</span>
            <span className={styles.demo}>Demo workspace</span>
          </>
        ) : null}
        <div className={styles.seg} role="group" aria-label="Range">
          {(Object.keys(RANGES) as RangeKey[]).map((k) => (
            <button key={k} type="button" aria-pressed={range === k} onClick={() => setRange(k)}>
              {RANGES[k].label}
            </button>
          ))}
        </div>
        <label className={styles.select}>
          <span className={styles.srOnly}>Product shown</span>
          <select value={sku} onChange={(e) => setSku(e.target.value)}>
            <option value="all">All products</option>
            {STATE.products.map((p) => (
              <option key={p.sku} value={p.sku}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        {!nav.embedded ? (
          <>
            <button type="button" className={styles.icon} onClick={() => setTheme(theme === "light" ? "dark" : "light")} aria-label={`Switch to ${theme === "light" ? "dark" : "light"} theme`}>
              <Icon name={theme === "light" ? "moon" : "sun"} size={16} />
            </button>
          </>
        ) : null}
      </header>

      <div className={styles.mapTools} role="group" aria-label="Map controls">
        <button type="button" onClick={() => zoomAt(view.x + view.w / 2, view.y + view.h / 2, 0.75)} aria-label="Zoom in">+</button>
        <button type="button" onClick={() => zoomAt(view.x + view.w / 2, view.y + view.h / 2, 1.33)} aria-label="Zoom out">−</button>
        <button type="button" onClick={() => animateTo(HOME)}>Fit</button>
        <Popover label="Map layers" icon="grid" iconOnly className={styles.layersButton}>
          <button type="button" className={styles.layerChoice} aria-pressed={layers.routes} onClick={() => setLayers((l) => ({ ...l, routes: !l.routes }))}>Stock routes</button>
          <button type="button" className={styles.layerChoice} aria-pressed={layers.labels} onClick={() => setLayers((l) => ({ ...l, labels: !l.labels }))}>Labels</button>
        </Popover>
      </div>

      <section className={styles.dock} aria-label="Facilities">
        <ul className={styles.strip}>
          {facilities.map(({ f, units, summary }) => {
            const mismatch = summary.reconciledZones !== summary.countedZones;
            const issue =
              summary.openIncidents > 0 ? "1 open incident" : mismatch ? `${summary.reconciledZones} of ${summary.countedZones} counts match` : null;
            return (
              <li key={f.id}>
                <button
                  type="button"
                  aria-pressed={selected === f.id}
                  onClick={() => focusFacility(selected === f.id ? null : f.id)}
                  data-alert={summary.openIncidents > 0}
                  data-hint={`${f.name}. ${fmtUnits(units)} units. ${issue ?? "All counts match"}.`}
                >
                  <span className={styles.stripCity}>{f.city}</span>
                  <span className={styles.stripUnits}>{fmtUnits(units)}</span>
                  {issue ? <span className={styles.stripMeta}>{issue}</span> : null}
                </button>
              </li>
            );
          })}
        </ul>

        {sel ? (
          <div className={styles.detail}>
            <div className={styles.detailHead}>
              <div>
                <h2>{sel.f.name}</h2>
                <p>
                  {sel.f.city}, {sel.f.state} · {sel.f.role} · {fmtLocalTime(STATE.now, sel.f.timeZone)} local
                </p>
              </div>
              <button type="button" className={styles.icon} onClick={() => focusFacility(null)} aria-label="Close facility details">
                <Icon name="close" size={16} />
              </button>
            </div>
            <div className={styles.detailGrid}>
              <dl className={styles.facts}>
                <div><dt>Units on record</dt><dd>{fmtUnits(sel.summary.units)}</dd></div>
                <div><dt>Stock value</dt><dd>{fmtMoney(sel.summary.value)}</dd></div>
                <div><dt>Transactions, {RANGES[range].label}</dt><dd>{fmtUnits(sel.summary.postings)}</dd></div>
                <div><dt>Areas that match their count</dt><dd>{sel.summary.reconciledZones}/{sel.summary.countedZones}</dd></div>
              </dl>
              <div className={styles.share}>
                <h3>Share of {sku === "all" ? "all units in the network" : pn(sku)}</h3>
                {facilities.map((x) => (
                  <div key={x.f.id} data-me={x.f.id === sel.f.id}>
                    <span>{x.f.city}</span>
                    <i style={{ width: `${(x.units / Math.max(1, maxUnits)) * 100}%` }} />
                    <b>{fmtUnits(x.units)}</b>
                  </div>
                ))}
              </div>
              <div className={styles.recent}>
                <h3>
                  Latest transactions
                  {nav.transactions({ facility: sel.f.id }) ? (
                    <>
                      {" "}
                      <Link className={styles.allPostings} href={nav.transactions({ facility: sel.f.id })!}>
                        All transactions
                      </Link>
                      {nav.timeMachine({ facility: sel.f.id }) ? (
                        <Link className={styles.allPostings} href={nav.timeMachine({ facility: sel.f.id })!}>
                          History
                        </Link>
                      ) : null}
                    </>
                  ) : null}
                </h3>
                <ul>
                  {selPostings.slice(0, 5).map((t) => (
                    <li key={t.id} data-flagged={STATE.incidents.some((i) => i.duplicateTxnId === t.id && incidentStatus(STATE, i) === "open")}>
                      <span>{fmtDate(t.at)} {fmtTime(t.at).replace(" UTC", "")}</span>
                      <span>{t.type.replace("_", " ")}</span>
                      <ProductLabel sku={t.sku} />
                      <b>{fmtSigned(t.qty)}</b>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
            {selIncidents.length > 0 ? (
              <div className={styles.incidents}>
                {selIncidents.map((i) => (
                  <p key={i.id} data-open={incidentStatus(STATE, i) === "open"}>
                    <Icon name={incidentStatus(STATE, i) === "open" ? "alert" : "check"} size={15} />
                    <span>
                      <b>{i.id}</b> {pit(i.title)}, {incidentStatus(STATE, i) === "open" ? "open" : "recovered"}.
                    </span>
                    <Link href={nav.investigate({ incident: i.id, mode: "investigate" })}>Find out why</Link>
                    {nav.transactions({ txn: i.duplicateTxnId }) ? <Link href={nav.transactions({ txn: i.duplicateTxnId })!}>{i.duplicateTxnId}</Link> : null}
                    {nav.timeMachine({ incident: i.id }) ? <Link href={nav.timeMachine({ incident: i.id })!}>Before and after</Link> : null}
                    {nav.recovery({ incident: i.id }) ? <Link href={nav.recovery({ incident: i.id })!}>Recovery Center</Link> : null}
                  </p>
                ))}
              </div>
            ) : null}
            <p className={styles.next}>
              {sel.f.id === "rtm" ? (
                <>
                  Go inside: <Link href={nav.world({ view: "command" })}>3D command center</Link> or{" "}
                  <Link href={nav.world({ view: "twin" })}>digital twin</Link>.
                </>
              ) : (
                `No 3D model exists for this facility yet; only ${HUB_NAME} is modeled. Its numbers above come from the same transaction history.`
              )}
            </p>
          </div>
        ) : null}
      </section>

      <details className={styles.footnote}>
        <summary>
          <span><i data-key="site" /> Facility</span>
          {narrow ? (
            <span><i data-key="office" /> No stock</span>
          ) : null}
          <span><i data-key="alert" /> Open incident</span>
          <span><i data-key="route" /> Stock sent (thicker is more)</span>
          <u>About this map</u>
        </summary>
        <p>
          {networkSites.map((site) => `${site.city} (${site.role.toLowerCase()})`).join(" and ")} hold no stock records in this demo. Positions use
          real city coordinates, but the company, its facilities and volumes are simulated: transfers are matched document pairs from the demo
          transaction history, not shipment or GPS tracking. Map data: Natural Earth (public domain).
        </p>
      </details>
    </div>
  );
}
