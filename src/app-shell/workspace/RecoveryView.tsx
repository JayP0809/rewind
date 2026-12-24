"use client";

import { plainIncidentTitle } from "@/rewind/plain/labels";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { fmtClock, fmtSigned, fmtStamp, fmtUnits } from "@/rewind/model/format";
import { ELIGIBILITY_PLAIN, checkLabel, failureMessage } from "@/rewind/plain/workspace";
import { attemptFor, type Attempt } from "@/rewind/remote/attempts";
import { outcomeUnknown, type ApiFailure } from "@/rewind/remote/client";
import { PERMISSION, canApprove } from "@/rewind/remote/rules";
import type { Approval, Assessment, Incident, Preview } from "@/rewind/remote/schemas";
import { replaceQuery } from "@/lib/url";
import { Icon } from "@/views/shared/Icon";
import { TechDetails } from "@/views/shared/Plain";
import rc from "../recovery/RecoveryCenter.module.css";
import { Failure, Loading, Units, useCatalog, type Catalog } from "./parts";
import { useRemote } from "./useRemote";
import ws from "./workspace.module.css";
import { useWorkspace } from "./WorkspaceGate";

export function RecoveryView() {
  const { client } = useWorkspace();
  const catalog = useCatalog();
  const params = useSearchParams();
  const [chosen, setChosen] = useState<string | null>(params.get("incident"));
  const incidents = useRemote(useCallback((signal: AbortSignal) => client.incidents({ size: 100 }, signal), [client]));
  const fixes = useRemote(useCallback((signal: AbortSignal) => client.recoveries({ size: 100 }, signal), [client]));

  const choose = (ref: string) => {
    setChosen(ref);
    replaceQuery(new URLSearchParams({ incident: ref }));
  };
  // With nothing chosen, open the first problem still waiting for a fix. It is kept as the choice,
  // so it stays on screen with its result once it has been fixed.
  const list = incidents.state === "ready" ? incidents.value.items : [];
  const firstOpen = list.find((i) => i.status === "OPEN")?.incidentRef;
  if (chosen === null && firstOpen) setChosen(firstOpen);
  const current = chosen ?? firstOpen ?? null;
  const incident = list.find((i) => i.incidentRef === current) ?? null;

  return (
    <div className={rc.root}>
      <aside className={rc.side} aria-label="Problems">
        <div className={rc.sideHead}>
          <h1>Recovery Center</h1>
          <p className={rc.demo}>Approving a fix adds a permanent entry.</p>
        </div>
        <h2 className={rc.sideTitle}>Problems found</h2>
        {incidents.state === "loading" ? <Loading what="incidents" /> : null}
        {incidents.state === "failed" ? <Failure error={incidents.error} onRetry={incidents.reload} /> : null}
        {incidents.state === "ready" && !incidents.value.items.length ? <p className={rc.empty}>No incidents are recorded in this workspace.</p> : null}
        {incidents.state === "ready" ? (
          <ol className={rc.queue}>
            {incidents.value.items.map((i) => (
              <li key={i.incidentRef}>
                <button type="button" aria-current={current === i.incidentRef} onClick={() => choose(i.incidentRef)} data-hint={i.incidentRef}>
                  <span className={rc.qTop}>
                    <span className={rc.srOnly}>{i.incidentRef}</span>
                    <span className={rc.chip} data-e={i.status === "OPEN" ? "eligible" : "applied"}>
                      {i.status === "OPEN" ? "Open" : "Fixed"}
                    </span>
                  </span>
                  <span className={rc.qTitle}>{plainIncidentTitle(i.title)}</span>
                  <span className={rc.qMeta}>
                    {catalog.facilityName(i.position.facility)}, {catalog.areaName(i.position.facility, i.position.zone)}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        ) : null}

        <details className={rc.limits} open={fixes.state === "failed" || undefined}>
        <summary>Fixes approved here{fixes.state === "ready" ? ` (${fixes.value.items.length})` : ""}</summary>
        {fixes.state === "loading" ? <Loading what="approvals" /> : null}
        {fixes.state === "failed" ? <Failure error={fixes.error} onRetry={fixes.reload} /> : null}
        {fixes.state === "ready" && !fixes.value.items.length ? <p className={rc.note}>None yet.</p> : null}
        {fixes.state === "ready" ? (
          <ol className={rc.audit}>
            {fixes.value.items.map((r) => (
              <li key={r.recoveryId}>
                <button type="button" onClick={() => choose(r.incidentRef)}>
                  <span className={rc.qTop}>
                    <b className={rc.mono}>{r.compensationTransactionId}</b>
                    <span className={rc.num}>
                      {fmtUnits(r.beforeQuantity)} to {fmtUnits(r.afterQuantity)}
                    </span>
                  </span>
                  <span className={rc.qMeta}>
                    {r.incidentRef}, approved {fmtStamp(r.approvedAt)}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        ) : null}
        </details>
      </aside>

      <main className={rc.main}>
        {incident ? (
          <Detail
            key={incident.incidentRef}
            incident={incident}
            catalog={catalog}
            onChanged={() => {
              incidents.reload();
              fixes.reload();
            }}
          />
        ) : (
          <div className={rc.placeholder}>
            <h2>{chosen && incidents.state === "ready" ? "That problem is not in this workspace" : "Choose a problem on the left"}</h2>
            <p>A fix adds one correction. Nothing is edited or deleted.</p>
          </div>
        )}
      </main>
    </div>
  );
}

function Detail({ incident, catalog, onChanged }: { incident: Incident; catalog: Catalog; onChanged: () => void }) {
  const { client, can } = useWorkspace();
  const ref = incident.incidentRef;
  const assessment = useRemote(useCallback((signal: AbortSignal) => client.assessment(ref, signal), [client, ref]));
  const [preview, setPreview] = useState<Preview | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<ApiFailure | null>(null);
  const [unanswered, setUnanswered] = useState<ApiFailure | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [outcome, setOutcome] = useState<Approval | null>(null);
  const attempt = useRef<Attempt | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const answer = useRef<HTMLDivElement>(null);

  // The result of an approval or a refusal is written above the plan; bring it into view.
  useEffect(() => {
    if (notice || outcome) answer.current?.scrollIntoView({ block: "nearest" });
  }, [notice, outcome]);

  useEffect(() => {
    if (!preview) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [preview]);

  const makePreview = async () => {
    setBusy(true);
    setNotice(null);
    setOutcome(null);
    const result = await client.createPreview(ref);
    setBusy(false);
    setNow(Date.now());
    if (!result.ok) return setNotice(result.error);
    setAcknowledged(false);
    setPreview(result.value.previewId ? result.value : null);
    if (!result.value.previewId) assessment.reload();
  };

  const gate = preview ? canApprove(preview, now) : null;

  const approve = async () => {
    if (!preview?.previewId || !preview.planDigest) return;
    attempt.current = attemptFor(attempt.current, JSON.stringify([preview.previewId, preview.planDigest, acknowledged]));
    setBusy(true);
    setNotice(null);
    setUnanswered(null);
    const result = await client.approve(
      ref,
      { previewId: preview.previewId, planDigest: preview.planDigest, acknowledgeMissingEvidence: acknowledged },
      attempt.current.idempotencyKey,
    );
    setBusy(false);
    if (result.ok) {
      dialog.current?.close();
      attempt.current = null;
      setPreview(null);
      setOutcome(result.value);
      assessment.reload();
      onChanged();
      return;
    }
    // Unknown: keep the preview and the key, so the identical approval can be sent again.
    if (outcomeUnknown(result.error)) return setUnanswered(result.error);
    dialog.current?.close();
    setNotice(result.error);
    setPreview(null);
    assessment.reload();
    onChanged();
  };

  if (assessment.state === "loading") return <Loading what="the safety checks" />;
  if (assessment.state === "failed") return <Failure error={assessment.error} onRetry={assessment.reload} />;
  const a = assessment.value;
  const status = ELIGIBILITY_PLAIN[a.eligibility]!;
  const applied = a.eligibility === "ALREADY_RECOVERED";

  return (
    <>
      <header className={rc.head}>
        <div className={rc.headTop}>
          <span className={rc.chip} data-e={status.tone}>
            {status.label}
          </span>
          <span className={rc.muted}>{incident.status === "OPEN" ? "Problem open" : "Problem fixed"}</span>
        </div>
        <h2>{plainIncidentTitle(incident.title)}</h2>
        {a.eligibility !== "ELIGIBLE" && !applied ? <p className={rc.reason}>{a.reason}</p> : null}
        <p className={rc.muted}>
          {catalog.productName(incident.position.sku)} in {catalog.facilityName(incident.position.facility)}, {catalog.areaName(incident.position.facility, incident.position.zone)}
        </p>
      </header>

      <div ref={answer} className={ws.answer}>
        {outcome ? (
          <p className={rc.banner} role="status">
            Fix approved. {outcome.compensationTransactionId} was added: recorded stock went from {fmtUnits(outcome.beforeQuantity)} to {fmtUnits(outcome.afterQuantity)}.
            {outcome.replayed ? " The server had already received this approval, so it was applied once." : ""}
          </p>
        ) : null}
        {notice ? <Failure error={notice} write onRetry={notice.kind === "refused" && notice.code === "STALE_PREVIEW" ? () => void makePreview() : undefined} retryLabel="Make a new preview" /> : null}
      </div>

      {applied ? (
        <Verified incidentRef={ref} />
      ) : (
        <section className={rc.block} data-tone={preview ? "preview" : undefined} aria-labelledby="ws-fix">
          <h3 id="ws-fix">{preview ? "Preview, nothing has changed" : "The fix"}</h3>
          <Figures assessment={preview ? preview.assessment : a} />
          {a.eligibility === "ELIGIBLE" && a.evidence && a.evidence.state !== "CORROBORATES" ? <p className={rc.muted}>No shelf count of this product confirms the mistake.</p> : null}
          {preview && gate ? (
            <>
              <p className={rc.muted}>
                {gate.ok ? `This preview can be approved until ${fmtClock(preview.expiresAt!)} UTC.` : "This preview has expired. Make a new one and review it again."}
              </p>
              <div className={rc.actions}>
                {gate.ok && can(PERMISSION.approve) ? (
                  <button type="button" className={rc.primary} disabled={busy} onClick={() => dialog.current?.showModal()}>
                    Approve the fix
                  </button>
                ) : null}
                {!gate.ok ? (
                  <button type="button" className={rc.primary} disabled={busy} onClick={() => void makePreview()}>
                    Make a new preview
                  </button>
                ) : null}
                <button
                  type="button"
                  className={rc.ghost}
                  disabled={busy}
                  onClick={() => {
                    setPreview(null);
                    setUnanswered(null);
                  }}
                >
                  Discard preview
                </button>
                {gate.ok && !can(PERMISSION.approve) ? <span className={rc.muted}>Your role can preview a fix but not approve it.</span> : null}
              </div>
            </>
          ) : (
            <div className={rc.actions}>
              <button type="button" className={rc.primary} disabled={busy || assessment.refreshing || a.eligibility !== "ELIGIBLE" || !can(PERMISSION.preview)} onClick={() => void makePreview()}>
                {busy ? "Preparing" : "Preview the fix"}
              </button>
              {!can(PERMISSION.preview) ? <span className={rc.muted}>Your role cannot preview a fix.</span> : null}
              {a.eligibility !== "ELIGIBLE" ? <span className={rc.muted}>A preview needs a problem that can be safely fixed.</span> : null}
            </div>
          )}
        </section>
      )}

      {applied ? null : (
        <p className={rc.muted} role={a.checks.some((c) => c.outcome === "FAILED") ? "alert" : "status"}>
          <b>
            {a.checks.some((c) => c.outcome === "FAILED")
              ? `Not safe to apply yet: ${a.checks.filter((c) => c.outcome === "FAILED").length} safety check${a.checks.filter((c) => c.outcome === "FAILED").length === 1 ? "" : "s"} failed.`
              : a.checks.some((c) => c.outcome === "NOT_EVALUATED")
                ? "No safety check failed, but some have no evidence either way. You will be asked to acknowledge that."
                : "Safe to apply. Every safety check passed."}
          </b>
        </p>
      )}

      <details
        className={`${rc.block} ${rc.explain}`}
        open={a.evidence?.state === "CONTRADICTS" || (!applied && a.checks.some((c) => c.outcome === "FAILED")) || undefined}
      >
        <summary>Evidence and safety checks</summary>
        <p>
          {a.reason} Found {fmtStamp(incident.detectedAt)}.
        </p>
        {/* The eligibility checks ask whether a fix may be applied; once it has been, the result check answers instead. */}
        {applied ? null : (
        <details className={rc.limits} open={a.checks.some((c) => c.outcome === "FAILED")}>
        <summary>
          Safety checks: {a.checks.filter((c) => c.outcome === "PASSED").length} passed
          {a.checks.some((c) => c.outcome === "NOT_EVALUATED") ? `, ${a.checks.filter((c) => c.outcome === "NOT_EVALUATED").length} without evidence` : ""}
          {a.checks.some((c) => c.outcome === "FAILED") ? `, ${a.checks.filter((c) => c.outcome === "FAILED").length} failed` : ""}
        </summary>
        <ul className={rc.checks}>
          {a.checks.map((c) => (
            <li key={c.code} data-pass={c.outcome === "PASSED" ? true : c.outcome === "FAILED" ? false : undefined}>
              <Icon name={c.outcome === "PASSED" ? "check" : c.outcome === "FAILED" ? "close" : "alert"} size={14} />
              <span>
                {checkLabel(c.code)}
                {c.outcome === "NOT_EVALUATED" ? " (no evidence either way)" : ""}
                {c.detail ? <span className={ws.sub}>{c.detail}</span> : null}
              </span>
            </li>
          ))}
        </ul>
        </details>
        )}
        <Evidence assessment={a} />
        <div className={rc.links}>
          <Link href={`/app/workspace/transactions?txn=${encodeURIComponent(incident.originalTransactionId)}`}>First entry {incident.originalTransactionId}</Link>
          <Link href={`/app/workspace/transactions?txn=${encodeURIComponent(incident.flaggedTransactionId)}`}>Repeated entry {incident.flaggedTransactionId}</Link>
        </div>
        {a.limitations.length ? (
          <details className={rc.limits}>
            <summary>Known limitations</summary>
            <ul>
              {a.limitations.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          </details>
        ) : null}
      </details>

      <dialog ref={dialog} className={rc.dialog} aria-labelledby="ws-approve">
        {preview && gate ? (
          <form method="dialog" onSubmit={(e) => e.preventDefault()}>
            <h2 id="ws-approve">Approve this fix?</h2>
            <Figures assessment={preview.assessment} full />
            <p className={rc.muted}>
              This adds one permanent corrective entry to your workspace under your name. The server refuses it if anything changed since this preview.
            </p>
            {gate.ok && gate.needsAcknowledgement ? (
              <label className={ws.tick}>
                <input type="checkbox" checked={acknowledged} disabled={busy || unanswered !== null} onChange={(e) => setAcknowledged(e.target.checked)} />
                <span>I understand that no shelf count of this product exists to confirm the mistake.</span>
              </label>
            ) : null}
            {unanswered ? (
              <p className={rc.notice} role="alert">
                <b>{failureMessage(unanswered, true).headline}.</b> {failureMessage(unanswered, true).detail}
              </p>
            ) : null}
            <div className={rc.actions}>
              <button type="button" className={rc.primary} disabled={busy || (!unanswered && (!gate.ok || (gate.needsAcknowledgement && !acknowledged)))} onClick={() => void approve()}>
                {busy ? "Approving" : unanswered ? "Send the same approval again" : `Add ${preview.assessment.proposedTransactionId}`}
              </button>
              <button
                type="button"
                className={rc.ghost}
                disabled={busy}
                onClick={() => {
                  dialog.current?.close();
                  if (unanswered) {
                    setPreview(null);
                    setUnanswered(null);
                    assessment.reload();
                    onChanged();
                  }
                }}
              >
                {unanswered ? "Close and check what happened" : "Cancel"}
              </button>
            </div>
          </form>
        ) : null}
      </dialog>
    </>
  );
}

/** The two figures that matter, then what exactly is added and kept. The confirmation shows all of it. */
function Figures({ assessment: a, full }: { assessment: Assessment; full?: boolean }) {
  const changes = (
    <dl className={rc.facts}>
      <div>
        <dt>Corrective entry</dt>
        <dd>
          {a.proposedTransactionId ?? "None"}
          {a.compensationQuantity !== null ? `, ${fmtSigned(a.compensationQuantity)} units` : ""}
        </dd>
      </div>
      {a.preservedTransactionIds.length ? (
        <div>
          <dt>Stays as it is</dt>
          <dd>{a.preservedTransactionIds.join(", ")}, and every other entry</dd>
        </div>
      ) : null}
    </dl>
  );
  return (
    <>
      <div className={rc.compare} role="group" aria-label="Recorded now and after the fix">
        <div>
          <span className={rc.label}>Recorded now</span>
          <b>
            <Units value={a.beforeQuantity} />
          </b>
        </div>
        <Icon name="arrowRight" size={18} />
        <div data-after>
          <span className={rc.label}>After the fix</span>
          <b>
            <Units value={a.afterQuantity} />
          </b>
        </div>
      </div>
      {full ? (
        changes
      ) : (
        <details className={rc.limits}>
          <summary>Exactly what changes</summary>
          {changes}
        </details>
      )}
    </>
  );
}

function Evidence({ assessment: a }: { assessment: Assessment }) {
  const e = a.evidence;
  if (!e) return null;
  return (
    <>
      <h4>Shelf counts</h4>
      <p data-tone={e.state === "CONTRADICTS" ? "conflicts" : undefined}>
        {e.state === "CORROBORATES" ? "A shelf count of this product supports the diagnosis." : e.state === "CONTRADICTS" ? "A shelf count of this product does not support the diagnosis." : "No count of this product on its own was taken after the repeated entry."}
      </p>
      <TechDetails>
        <span>{e.detail}</span>
      </TechDetails>
      {e.zoneCountsAfterFlagged.length ? (
        <p className={rc.muted}>
          Counts of the whole area, shown for context only:{" "}
          {e.zoneCountsAfterFlagged.map((z) => `${fmtStamp(z.observedAt)}: ${fmtUnits(z.counted)} counted${z.zoneLedgerTotal !== null ? `, ${fmtUnits(z.zoneLedgerTotal)} recorded` : ""}`).join("; ")}.
        </p>
      ) : null}
    </>
  );
}

function Verified({ incidentRef }: { incidentRef: string }) {
  const { client } = useWorkspace();
  const result = useRemote(useCallback((signal: AbortSignal) => client.verification(incidentRef, signal), [client, incidentRef]));
  const noRecord = result.state === "failed" && result.error.kind === "refused" && result.error.status === 404;
  const checks = result.state === "ready" ? result.value.checks : [];
  const passed = checks.filter((c) => c.passed).length;
  const failed = passed < checks.length;
  return (
    <section className={rc.block} data-tone="verified" aria-labelledby="ws-ver">
      <h3 id="ws-ver">{result.state !== "ready" ? "Result check" : failed ? "The result check failed" : "Fixed and checked"}</h3>
      {result.state === "loading" ? <Loading what="the result check" /> : null}
      {noRecord ? <p>This was already corrected in the history when it arrived, so there is no approval of yours to check.</p> : null}
      {result.state === "failed" && !noRecord ? <Failure error={result.error} onRetry={result.reload} /> : null}
      {result.state === "ready" ? (
        <>
          <details className={rc.limits} open={failed || undefined}>
            <summary>
              What was checked: {passed} of {checks.length} pass
            </summary>
            <p className={rc.muted}>Checked now by the server against the saved records.</p>
            <ul className={rc.checks}>
              {checks.map((c) => (
                <li key={c.code} data-pass={c.passed}>
                  <Icon name={c.passed ? "check" : "close"} size={14} /> {checkLabel(c.code)}
                </li>
              ))}
            </ul>
          </details>
          <p>
            {result.value.physical.reconciliation === "NOT_AVAILABLE"
              ? "The records are corrected. No shelf count of this product confirms what is really there."
              : `At the last shelf count, records and shelf ${
                  result.value.physical.remainingAtCount === 0 ? "agreed" : result.value.physical.remainingAtCount === null ? "could not be compared" : `differed by ${fmtUnits(Math.abs(result.value.physical.remainingAtCount))} units`
                }. ${result.value.physical.eventsSinceCount ? "Later entries have not been counted." : "Nothing has been entered since."}`}
          </p>
          <TechDetails>
            <span>{result.value.physical.statement}</span>
          </TechDetails>
        </>
      ) : null}
    </section>
  );
}
