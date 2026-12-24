"use client";

import { productNameOf as pn, plainIncidentTitle as pit } from "@/rewind/plain/labels";
import { areaName } from "@/rewind/plain/labels";
import Link from "next/link";
import { fmtSigned, fmtTime, fmtUnits } from "@/rewind/model/format";
import type { Zone } from "@/rewind/model/types";
import { rackConfig, bayId, parseBayId, parentOf, spanAt, txnTypeName, type Fact, type Inspection, type WorldObject } from "@/rewind/spatial/objects";
import type { EventClip } from "@/rewind/activity/activity";
import type { WorkspaceLinks } from "./links";
import styles from "./ObjectDetails.module.css";

/** Label and value rows; a missing value reads "Not available" with the reason, never a guess. */
const REDUNDANT = new Set(["Location", "Zone"]);
/** The rows worth drawing: the title and breadcrumb already say where this is, and a value that cannot exist is not a row. */
const shown = (facts: Fact[]) => facts.filter((f) => !REDUNDANT.has(f.label) && f.value !== null);

export function FactList({ facts }: { facts: Fact[] }) {
  const rows = shown(facts);
  if (!rows.length) return null;
  return (
    <dl className={styles.facts}>
      {rows.map((f) => (
        <div key={f.label}>
          <dt>{f.label}</dt>
          <dd data-state={f.tone}>{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** An object with nothing recorded about it: one plain sentence is the whole inspection. */
export function isHollow(i: Inspection): boolean {
  return !i.skus.length && !i.transactions.length && !i.incidents.length && !i.observations.length && !shown(i.facts).length;
}

/**
 * The shared body of an object inspection: stock, physical observations, recent postings and related
 * incidents, all from `inspect()`. The command center and the digital twin both render it, so the same
 * object tells the same story in either view.
 */
export function ObjectSections({
  inspection,
  links,
  followed,
  canReplay,
  onShowWhere,
  onReplay,
  scenarioIncident,
  hideIncidents = false,
  allPostings = null,
  history = null,
}: {
  inspection: Inspection;
  links: WorkspaceLinks;
  followed: string | null;
  canReplay: boolean;
  onShowWhere?: (txnId: string) => void;
  onReplay?: (txnId: string) => void;
  /** Incident whose duplicate posting links straight to its investigation. */
  scenarioIncident?: { id: string; zoneId: string; sku: string } | null;
  hideIncidents?: boolean;
  /** Transaction workspace link listing every posting relevant to this object, when there is one. */
  allPostings?: string | null;
  /** Time Machine link for this location's stock, when it holds any. */
  history?: string | null;
}) {
  const ledgerNow = new Map(inspection.skus.map((k) => [k.sku, k.units]));
  // Rows that all say the same thing about why they are listed say it once.
  const sameRelation = inspection.transactions.length > 1 && inspection.transactions.every((t) => t.relation === inspection.transactions[0]!.relation);
  const differing = inspection.observations.filter((o) => o.variance !== 0).length;
  return (
    <>
      {inspection.skus.length ? (
        <section className={styles.section} aria-label="Stock held here">
          <h3>Stock held here (on record)</h3>
          <ul className={styles.rows}>
            {inspection.skus.map((k) => (
              <li key={k.sku}>
                <span>
                  {pn(k.sku)}
                  <small>{k.where}</small>
                </span>
                <span className={styles.num}>{fmtUnits(k.units)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {inspection.observations.length ? (
        <details className={styles.section}>
          <summary>
            <h3>
              Physical counts{differing ? <span className={styles.differs}> {differing} differ from the records</span> : null}
            </h3>
          </summary>
          <p className={styles.empty}>Counted on the floor, not taken from the records. A later correction changes the records, never what was counted.</p>
          <ul className={styles.rows}>
            {inspection.observations.map((o) => (
              <li key={o.id} data-variance={o.variance !== 0}>
                <span>
                  <b>{pn(o.sku)}</b> counted at {fmtTime(o.at)}
                  <small>
                    Records said {fmtUnits(o.ledgerAtCount)}, difference {fmtSigned(o.variance)}.{ledgerNow.has(o.sku) ? ` Records say now ${fmtUnits(ledgerNow.get(o.sku)!)}.` : ""}
                  </small>
                </span>
                <span className={styles.num}>{fmtUnits(o.quantity)}</span>
              </li>
            ))}
          </ul>
          <p className={styles.empty}>Source: {inspection.observations[0]!.source}.</p>
        </details>
      ) : null}

      {isHollow(inspection) ? <p className={styles.empty}>{inspection.significance}</p> : null}

      {inspection.transactions.length ? (
      <details className={styles.section}>
        <summary>
          <h3>Recent transactions ({inspection.transactions.length})</h3>
        </summary>
          {sameRelation ? <p className={styles.empty}>{inspection.transactions[0]!.relation}.</p> : null}
          <ul className={styles.postings}>
            {inspection.transactions.map(({ txn, hasClip, relation }) => (
              <li key={txn.id} data-followed={txn.id === followed}>
                <div className={styles.postingHead}>
                  <b>{txn.id}</b>
                  <span>{txnTypeName(txn.type)}</span>
                  <span className={styles.num}>{fmtSigned(txn.qty)}</span>
                </div>
                <small>
                  {pn(txn.sku)} · {fmtTime(txn.at)}
                  {sameRelation ? "" : ` · ${relation}`}
                </small>
                <div className={styles.postingActions}>
                  {onShowWhere ? (
                    <button type="button" onClick={() => onShowWhere(txn.id)}>
                      Show where
                    </button>
                  ) : null}
                  {hasClip && canReplay && onReplay ? (
                    <button type="button" onClick={() => onReplay(txn.id)}>
                      Replay movement
                    </button>
                  ) : null}
                  {links.transactions({ txn: txn.id }) ? <Link href={links.transactions({ txn: txn.id })!}>Details</Link> : null}
                  <Link href={links.investigate({ txn: txn.id, incident: scenarioIncident && txn.zoneId === scenarioIncident.zoneId && txn.sku === scenarioIncident.sku ? scenarioIncident.id : undefined, mode: "history" })}>Investigate</Link>
                </div>
              </li>
            ))}
          </ul>
        {allPostings ? (
          <Link className={styles.allLink} href={allPostings}>
            All transactions for this location
          </Link>
        ) : null}
        {history ? (
          <Link className={styles.allLink} href={history}>
            History of this location
          </Link>
        ) : null}
        <p className={styles.empty}>Source: {inspection.source}</p>
      </details>
      ) : null}

      {!hideIncidents && inspection.incidents.length ? (
        <details className={styles.section} open={inspection.incidents.some((i) => i.status === "open")}>
          <summary>
            <h3>Related incidents ({inspection.incidents.length})</h3>
          </summary>
          <ul className={styles.rows}>
            {inspection.incidents.map((i) => (
              <li key={i.id}>
                <span>
                  <b>{i.id}</b> {pit(i.title)}
                  <small>{i.relation}</small>
                </span>
                <span className={styles.num}>
                  {i.status === "open" ? "Open" : "Fixed"}
                  {links.transactions({ txn: i.duplicateTxnId }) ? (
                    <Link className={styles.incTxn} href={links.transactions({ txn: i.duplicateTxnId })!}>
                      {i.duplicateTxnId}
                    </Link>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}

/** Zone, row and bay breadcrumbs: every object can go back to its parent. */
export function ObjectTrail({ zones, clips, objects, activeId, onSelect }: { zones: readonly Zone[]; clips: readonly EventClip[]; objects: readonly WorldObject[]; activeId: string; onSelect: (id: string) => void }) {
  const trail: { id: string; label: string }[] = [];
  for (let id = parentOf(zones, clips, activeId); id; id = parentOf(zones, clips, id)) {
    const o = objects.find((x) => x.id === id);
    trail.unshift({ id, label: o ? (o.kind === "zone" ? `${areaName(o.code)}` : `Shelf row ${o.code}`) : id });
  }
  if (!trail.length) return null;
  return (
    <nav className={styles.trail} aria-label="Back to the parent">
      {trail.map((t, i) => (
        <span key={t.id}>
          {i > 0 ? <span aria-hidden="true"> / </span> : null}
          <button type="button" onClick={() => onSelect(t.id)}>
            {t.label}
          </button>
        </span>
      ))}
    </nav>
  );
}

/** What a zone or rack row contains, as buttons: rack rows, docks, or bays. Keyboard reachable without the 3D view. */
export function LocationChips({
  zones,
  objects,
  active,
  affected,
  onSelect,
}: {
  zones: readonly Zone[];
  objects: readonly WorldObject[];
  active: WorldObject;
  affected: readonly string[];
  onSelect: (id: string) => void;
}) {
  const zone = zones.find((z) => z.id === active.zoneId);
  if (!zone) return null;
  if (active.kind === "zone") {
    const racks = objects.filter((o) => o.kind === "rack" && o.zoneId === zone.id);
    const docks = objects.filter((o) => o.kind === "dock" && o.zoneId === zone.id);
    const list = racks.length ? racks : docks;
    if (!list.length) return null;
    return (
      <section className={styles.section} aria-label={racks.length ? "Shelf rows in this area" : "Docks in this area"}>
        <h3>{racks.length ? "Shelf rows in this area" : "Docks in this area"}</h3>
        <ul className={styles.chips}>
          {list.map((o) => (
            <li key={o.id}>
              <button type="button" data-affected={affected.includes(o.id)} onClick={() => onSelect(o.id)}>
                {o.code}
              </button>
            </li>
          ))}
        </ul>
      </section>
    );
  }
  if (active.kind !== "rack") return null;
  const bays = rackConfig(zone)?.bays ?? 0;
  return (
    <section className={styles.section} aria-label="Bays in this row">
      <h3>Bays in this shelf row</h3>
      <ul className={styles.chips}>
        {Array.from({ length: bays }, (_, i) => i + 1).map((n) => {
          const id = bayId(active.id, n);
          const span = spanAt(zones, parseBayId(id)!);
          return (
            <li key={id}>
              <button type="button" data-unassigned={!span} data-affected={!!span && affected.includes(span.id)} aria-label={`Bay ${n}, ${span ? pn(span.sku) : "no product assigned"}`} onClick={() => onSelect(id)}>
                B{n}
              </button>
            </li>
          );
        })}
      </ul>
      <p className={styles.empty}>Bays share the recorded total of their product; no quantity is recorded per bay.</p>
    </section>
  );
}
