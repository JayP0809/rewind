"use client";

import { productNameOf as pn } from "@/rewind/plain/labels";
import { plainCheck } from "@/rewind/plain/labels";
import Link from "next/link";
import type { RecoveryPreview } from "@/rewind/model/engine";
import { fmtMoney, fmtSigned, fmtTime, fmtUnits } from "@/rewind/model/format";
import { Icon } from "./Icon";
import styles from "./RecoveryPreviewPanel.module.css";

/** Current versus corrected, the checks that gate it, and an explicit approval. */
export function RecoveryPreviewPanel({
  preview,
  onApply,
  onCancel,
  tone = "neutral",
  continueHref = null,
}: {
  preview: RecoveryPreview;
  onApply: () => void;
  onCancel: () => void;
  tone?: "neutral" | "onSignal";
  /**
   * Inside the app, approval happens in one place (Recovery Center, with confirmation and a fingerprint
   * of the reviewed preview). When given, the approve button becomes a link there.
   */
  continueHref?: string | null;
}) {
  const { duplicate, compensation, before, after, valueImpact, preserved, checks, canApply } = preview;
  const failed = checks.filter((c) => !c.pass);
  return (
    <div className={styles.panel} data-tone={tone}>
      <div className={styles.compare} role="group" aria-label={`${pn(duplicate.sku)} units before and after the fix`}>
        <div className={styles.side}>
          <span className={styles.label}>{pn(duplicate.sku)} now</span>
          <span className={styles.value}>{fmtUnits(before)}</span>
          <span className={styles.note}>includes the repeated entry {duplicate.id}</span>
        </div>
        <Icon name="arrowRight" size={20} />
        <div className={styles.side} data-after>
          <span className={styles.label}>{pn(duplicate.sku)} after</span>
          <span className={styles.value}>{fmtUnits(after)}</span>
          <span className={styles.note}>
            {fmtSigned(compensation.qty)} units, {fmtMoney(valueImpact)}
          </span>
        </div>
      </div>

      <details className={styles.more}>
        <summary>Exactly what is added</summary>
        <dl className={styles.posting}>
          <div>
            <dt>Corrective transaction</dt>
            <dd className={styles.mono}>{compensation.id}</dd>
          </div>
          <div>
            <dt>Cancels out</dt>
            <dd className={styles.mono}>
              {duplicate.id} at {fmtTime(duplicate.at)}
            </dd>
          </div>
          <div>
            <dt>Stays as it is</dt>
            <dd>
              {preserved.length} later transaction{preserved.length === 1 ? "" : "s"}
              {preserved[0] ? <span className={styles.mono}> ({preserved.map((t) => t.id).join(", ")})</span> : null}
            </dd>
          </div>
        </dl>
      </details>

      {/* One plain sentence. A failed check is always listed here; the ones that passed wait behind a disclosure. */}
      <div role={failed.length ? "alert" : "status"}>
        <p className={styles.fine}>
          <b>{failed.length ? `Not safe to apply yet: ${failed.length} safety check${failed.length === 1 ? "" : "s"} failed.` : "Safe to apply. Every safety check passed."}</b>{" "}
          {failed.length ? null : "Nothing is edited or deleted: approving adds one corrective transaction."}
        </p>
        {failed.length ? (
          <ul className={styles.checks} aria-label="Failed safety checks">
            {failed.map((c) => (
              <li key={c.label} data-pass={false}>
                <Icon name="close" size={14} />
                {plainCheck(c.label)}
              </li>
            ))}
          </ul>
        ) : null}
        {checks.length - failed.length > 0 ? (
          <details className={styles.more}>
            <summary>{failed.length ? `${checks.length - failed.length} passed` : `The ${checks.length} checks`}</summary>
            <ul className={styles.checks} aria-label="Safety checks that passed">
              {checks.filter((c) => c.pass).map((c) => (
                <li key={c.label} data-pass>
                  <Icon name="check" size={14} />
                  {plainCheck(c.label)}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>

      <div className={styles.actions}>
        {continueHref ? (
          <Link className={styles.apply} href={continueHref} aria-disabled={!canApply}>
            Review and approve in Recovery Center
          </Link>
        ) : (
          <button type="button" className={styles.apply} onClick={onApply} disabled={!canApply}>
            Approve the fix
          </button>
        )}
        <button type="button" className={styles.cancel} onClick={onCancel}>
          Cancel
        </button>
      </div>
      <p className={styles.fine}>{continueHref ? "This preview has not changed anything." : "Simulated in this browser tab only."}</p>
    </div>
  );
}
