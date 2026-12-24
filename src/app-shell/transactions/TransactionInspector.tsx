"use client";

import { plainIncidentTitle as pit } from "@/rewind/plain/labels";
import Link from "next/link";
import { forwardRef } from "react";
import type { TxnDetail } from "@/rewind/ledger/explorer";
import { INTEGRITY_HELP, INTEGRITY_LABEL, TYPE_LABEL } from "@/rewind/ledger/explorer";
import type { RecoveryPreview } from "@/rewind/model/engine";
import { fmtClock, fmtDate, fmtLocalTime, fmtMoney, fmtSigned, fmtStamp, fmtUnits } from "@/rewind/model/format";
import { areaName, areaWithCode } from "@/rewind/plain/labels";
import { FactList } from "@/views/shared/ObjectDetails";
import { Icon } from "@/views/shared/Icon";
import { RecoveryPreviewPanel } from "@/views/shared/RecoveryPreviewPanel";
import type { WorkspaceLinks } from "@/views/shared/links";
import styles from "./TransactionExplorer.module.css";

/**
 * Read-only view of one posting. The only action that can change the ledger
 * is the existing recovery preview and explicit approval, which this panel
 * hands to the shared session; it adds no recovery logic of its own.
 */
export const TransactionInspector = forwardRef<
  HTMLHeadingElement,
  {
    d: TxnDetail;
    now: string;
    links: WorkspaceLinks;
    objectLabel: (id: string) => string;
    position: { index: number; total: number } | null;
    onStep: (delta: -1 | 1) => void;
    onSelect: (txnId: string) => void;
    onClose: () => void;
    preview: RecoveryPreview | null;
    onPreview: (incidentId: string) => void;
    onApply: (incidentId: string) => void;
    onCancelPreview: () => void;
  }
>(function TransactionInspector({ d, now, links, objectLabel, position, onStep, onSelect, onClose, preview, onPreview, onApply, onCancelPreview }, headingRef) {
  const t = d.txn;
  const b = d.balance;
  const inc = d.incident;
  const comp = d.compensation;
  const showPreview = preview && inc && preview.incident.id === inc.incident.id;
  const obs = d.observations;

  return (
    <>
      <header className={styles.inspHead}>
        <div className={styles.inspBadges}>
          <span className={styles.type} data-type={t.type}>{d.typeLabel}</span>
          {d.integrity.status !== "none" && d.integrity.status !== "compensation" ? (
            <span className={styles.integrity} data-status={d.integrity.status}>{INTEGRITY_LABEL[d.integrity.status]}</span>
          ) : null}
        </div>
        <div className={styles.inspNav}>
          {position ? (
            <>
              <button type="button" className={styles.iconBtn} onClick={() => onStep(-1)} disabled={position.index === 0} aria-label="Previous transaction in the list">
                <Icon name="prev" size={15} />
              </button>
              <span className={`${styles.muted} ${styles.position}`}>
                {position.index + 1} of {fmtUnits(position.total)}
              </span>
              <button type="button" className={styles.iconBtn} onClick={() => onStep(1)} disabled={position.index === position.total - 1} aria-label="Next transaction in the list">
                <Icon name="next" size={15} />
              </button>
            </>
          ) : (
            <span className={`${styles.muted} ${styles.position}`}>Not in the filtered list</span>
          )}
          <button type="button" className={styles.iconBtn} onClick={onClose} aria-label="Close the inspector">
            <Icon name="close" size={15} />
          </button>
        </div>
      </header>

      <h2 ref={headingRef} tabIndex={-1} className={styles.inspTitle}>
        {d.product?.name ?? "Unknown product"}
      </h2>
      <p className={styles.inspSub}>
        {d.zone ? areaName(d.zone.code) : t.zoneId}, {d.facilityName}
        <br />
        <span className={styles.mono}>{t.id}</span> · {fmtStamp(t.at)}
      </p>

      <div className={styles.effect} aria-label="Effect on stock">
        <div>
          <span className={styles.effectLabel}>Change in stock</span>
          <span className={styles.effectValue} data-sign={t.qty < 0 ? "neg" : "pos"}>{fmtSigned(t.qty)}</span>
          <span className={styles.muted}>units</span>
        </div>
        {b.reconstructable ? (
          <div className={styles.beforeAfter}>
            <span className={styles.effectLabel}>Before and after</span>
            <span className={styles.flow}>
              <b>{fmtUnits(b.before)}</b>
              <Icon name="arrowRight" size={14} />
              <b>{fmtUnits(b.after)}</b>
            </span>
          </div>
        ) : (
          <div className={styles.beforeAfter}>
            <span className={styles.effectLabel}>Before and after</span>
            <span className={styles.unavailable}>Not available</span>
            <span className={styles.muted}>{b.reason}</span>
          </div>
        )}
      </div>

      {inc ? (
        <section className={styles.block} data-tone={inc.status === "open" && inc.role === "duplicate" ? "alert" : undefined} aria-label="Incident and fix">
          <h3>
            {inc.status === "open" ? "Open incident" : "Fixed incident"} {inc.incident.id}
          </h3>
          <p className={styles.blockLead}>{pit(inc.incident.title)}</p>
          <details className={styles.why}>
            <summary>What this entry has to do with it</summary>
            <p>{inc.relation}</p>
            <p className={styles.muted}>{INTEGRITY_HELP[d.integrity.status]}</p>
          </details>
          {comp.kind === "open" ? (
            showPreview ? (
              <RecoveryPreviewPanel preview={preview} onApply={() => onApply(inc.incident.id)} onCancel={onCancelPreview} continueHref={links.recovery({ incident: inc.incident.id })} />
            ) : (
              <p className={styles.proposal}>
                Proposed fix: <span className={styles.mono}>{comp.proposed.id}</span> {fmtSigned(comp.proposed.qty)} units
                {comp.after !== null ? `, leaving ${fmtUnits(comp.after)}` : ""}. Not recorded until you approve it.
              </p>
            )
          ) : null}
          {comp.kind === "neutralized" ? (
            <p className={styles.applied}>
              <Icon name="check" size={14} /> Cancelled out by corrective transaction{" "}
              <button type="button" className={styles.linkBtn} onClick={() => onSelect(comp.by.id)}>
                {comp.by.id}
              </button>{" "}
              ({fmtSigned(comp.by.qty)} units, {comp.by.actor}, {fmtStamp(comp.by.at)}). This transaction stays in the history.
            </p>
          ) : null}
          {comp.kind === "is-compensation" && comp.of ? (
            <p className={styles.applied}>
              <Icon name="check" size={14} /> Cancels out{" "}
              <button type="button" className={styles.linkBtn} onClick={() => onSelect(comp.of!.id)}>
                {comp.of.id}
              </button>{" "}
              ({fmtSigned(comp.of.qty)} units on {fmtStamp(comp.of.at)}), which stays in history.
            </p>
          ) : null}
          <div className={styles.actions}>
            {comp.kind === "open" && !showPreview ? (
              <button type="button" className={styles.primary} onClick={() => onPreview(inc.incident.id)}>
                Preview the fix
              </button>
            ) : null}
            {inc.role !== "duplicate" ? (
              <button type="button" className={styles.secondary} onClick={() => onSelect(inc.incident.duplicateTxnId)}>
                See the repeated entry {inc.incident.duplicateTxnId}
              </button>
            ) : null}
            <Link className={styles.secondary} href={links.investigate({ incident: inc.incident.id, mode: "investigate", txn: t.id })}>
              Find out why
            </Link>
            {links.recovery({ incident: inc.incident.id, compensation: comp.kind === "neutralized" ? comp.by.id : comp.kind === "is-compensation" ? t.id : undefined }) ? (
              <Link className={styles.secondary} href={links.recovery({ incident: inc.incident.id, compensation: comp.kind === "neutralized" ? comp.by.id : comp.kind === "is-compensation" ? t.id : undefined })!}>
                Recovery Center
              </Link>
            ) : null}
          </div>
        </section>
      ) : null}

      <details className={styles.block} aria-label="Stock numbers">
        <summary><h3>Stock numbers and counts</h3></summary>
        <dl className={styles.ledgerRows}>
          <div>
            <dt>
              Recorded after this transaction<small>The transaction history as it stood at {fmtClock(t.at)} UTC</small>
            </dt>
            <dd>{b.reconstructable ? fmtUnits(b.after) : <span className={styles.unavailable}>Not available</span>}</dd>
          </div>
          {b.reconstructable && b.correctedAfter !== b.after ? (
            <div data-kind="corrected">
              <dt>
                Corrected for that moment<small>Includes corrective transactions added since; the history itself is unchanged</small>
              </dt>
              <dd>{fmtUnits(b.correctedAfter)}</dd>
            </div>
          ) : null}
          <div>
            <dt>
              Recorded now<small>Transaction history at the demo clock, {fmtStamp(now)}</small>
            </dt>
            <dd>{b.reconstructable ? fmtUnits(b.now) : <span className={styles.unavailable}>Not available</span>}</dd>
          </div>
          {comp.kind === "open" ? (
            <div data-kind="proposed">
              <dt>
                After the proposed fix<small>{comp.proposed.id} is a preview only</small>
              </dt>
              <dd>{comp.after !== null ? fmtUnits(comp.after) : <span className={styles.unavailable}>Not available</span>}</dd>
            </div>
          ) : null}
          {obs.available ? (
            [obs.before, obs.after]
              .filter((o): o is NonNullable<typeof o> => !!o)
              .map((o) => (
                <div key={o.id} data-kind="observed" data-variance={o.variance !== 0}>
                  <dt>
                    Physically counted {o.at > t.at ? "after" : "before"} this transaction
                    <small>
                      {fmtStamp(o.at)}. Records then showed {fmtUnits(o.ledgerAtCount)}; the count differed by {fmtSigned(o.variance)}. A count is kept apart from the transaction history.
                    </small>
                  </dt>
                  <dd>{fmtUnits(o.quantity)}</dd>
                </div>
              ))
          ) : null}
        </dl>
      </details>

      {links.timeMachine() ? (
        <div className={styles.actions} role="group" aria-label="See the past">
          <Link className={styles.secondary} href={links.timeMachine({ at: `before:${t.id}`, facility: t.facilityId, zone: d.zone?.holdsStock ? d.zone.code : undefined, sku: t.sku })!} data-hint="All stock just before this transaction, in the Time Machine. Read-only.">
            <Icon name="history" size={15} /> Stock just before
          </Link>
          <Link className={styles.secondary} href={links.timeMachine({ at: `after:${t.id}`, facility: t.facilityId, zone: d.zone?.holdsStock ? d.zone.code : undefined, sku: t.sku })!} data-hint="All stock just after this transaction, in the Time Machine. Read-only.">
            Stock just after
          </Link>
        </div>
      ) : null}

      <details className={styles.block} aria-label="Chronological context">
        <summary>
          <h3>What happened around it</h3>
        </summary>
        <div className={styles.chronoHead} aria-hidden="true">
          <span>Time (UTC)</span>
          <span>Transaction</span>
          <span>Effect</span>
          <span>After</span>
        </div>
        <ol className={styles.chrono}>
          {d.chronology.map((c) => (
            <li key={`${c.kind}-${c.id}`} data-kind={c.kind} data-current={c.current}>
              <span className={`${styles.mono} ${styles.cTime}`}>
                {fmtDate(c.at)} {fmtClock(c.at)}
              </span>
              <span className={styles.cId}>
                {c.txnId && !c.current ? (
                  <button type="button" className={styles.linkBtn} onClick={() => onSelect(c.txnId!)}>
                    {c.id}
                  </button>
                ) : c.kind === "posting" ? (
                  <span className={styles.mono}>{c.id}</span>
                ) : null}
              </span>
              <span className={`${styles.num} ${styles.cQty}`}>{c.qty !== null ? fmtSigned(c.qty) : ""}</span>
              <span className={`${styles.num} ${styles.cBal}`}>{c.balanceAfter !== null ? fmtUnits(c.balanceAfter) : ""}</span>
              <span className={styles.cLabel}>{c.label}</span>
            </li>
          ))}
        </ol>
        <p className={styles.muted}>Order only. Neighbouring transactions did not cause one another unless an incident record says so.</p>
      </details>

      <details className={styles.block} aria-label="Details and where this record came from">
        <summary><h3>Details and source</h3></summary>
        <FactList
          facts={[
            { label: "Type", value: TYPE_LABEL[t.type] },
            { label: "Product ID", value: t.sku },
            { label: "Value of the change", value: d.value !== null ? fmtMoney(d.value) : null, note: "No cost is recorded for this product." },
            { label: "Facility", value: d.facilityName },
            { label: "Local time there", value: d.timeZone ? fmtLocalTime(t.at, d.timeZone) : null, note: "No time zone is recorded for this facility." },
            { label: "Stock location", value: d.zone ? areaWithCode(d.zone) : t.zoneId },
            { label: "Handled at", value: d.station ? areaWithCode(d.station) : null, note: "No handling area is recorded on this transaction." },
            { label: "Source document", value: t.sourceRef },
            { label: "Recorded by", value: t.actor },
            { label: "Counterparty", value: d.provenance.counterparty, note: "Not named on this document in the demo data." },
          ]}
        />
        <p className={styles.muted}>{d.provenance.statement}</p>
      </details>

      <details className={styles.block} aria-label="Where it happened">
        <summary><h3>Where it happened</h3></summary>
        {d.locate ? (
          <>
            <div className={styles.actions}>
              <Link className={styles.secondary} href={links.world({ view: "command", object: d.locate })}>
                <Icon name="orbit" size={15} /> Show in Operations World
              </Link>
              <Link className={styles.secondary} href={links.world({ view: "twin", object: d.locate })}>
                Detailed 3D view
              </Link>
            </div>
            <ul className={styles.objects} aria-label="Places and equipment this transaction touches">
              {d.objects.map((id) => (
                <li key={id}>
                  <Link href={links.world({ view: "command", object: id.startsWith("vehicle:") ? undefined : id, zone: id.startsWith("vehicle:") ? d.txn.zoneId : undefined })}>{objectLabel(id)}</Link>
                </li>
              ))}
            </ul>
            {t.type === "compensation" ? <p className={styles.muted}>A corrective transaction fixes the records; nothing moved physically.</p> : null}
          </>
        ) : null}
        <div className={styles.actions}>
          <Link className={styles.tertiary} href={links.network(t.facilityId)}>
            {d.facilityName} on the network map
          </Link>
        </div>
      </details>
    </>
  );
});
