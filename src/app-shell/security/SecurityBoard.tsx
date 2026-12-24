"use client";

// The security screen both modes share: the demo passes fictional alerts, a workspace passes the
// server's. It only displays and asks; it decides nothing.

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { fmtStamp, fmtTime } from "@/rewind/model/format";
import { describe, evidenceRows, moments, RESOLUTION_LABEL, SEVERITY_LABEL, type Names } from "@/rewind/plain/security";
import type { ChosenResolution, ExportFile, ExportFormat, ExportKind, SecurityAlert } from "@/rewind/security/alerts";
import type { Severity } from "@/rewind/security/rules";
import rc from "../recovery/RecoveryCenter.module.css";
import styles from "./Security.module.css";

const SEVERITIES: Severity[] = ["high", "medium", "low"];
const CHOICES: ChosenResolution[] = ["handled", "expected", "false_alarm"];
const KINDS: [ExportKind, string][] = [
  ["alerts", "Alerts"],
  ["audit", "Change history"],
  ["events", "Refused requests"],
];

export function download(file: ExportFile) {
  const url = URL.createObjectURL(new Blob([file.content], { type: file.contentType }));
  const link = document.createElement("a");
  link.href = url;
  link.download = file.filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ExportMenu({ onExport, busy }: { onExport: (kind: ExportKind, format: ExportFormat) => void; busy?: boolean }) {
  return (
    <details className={styles.export}>
      <summary className={rc.ghost}>Export</summary>
      <div className={styles.exportMenu}>
        {KINDS.map(([kind, label]) => (
          <div key={kind} style={{ display: "contents" }}>
            <span>{label}</span>
            {(["csv", "json"] as const).map((format) => (
              <button key={format} type="button" disabled={busy} aria-label={`Export ${label.toLowerCase()} as ${format.toUpperCase()}`} onClick={() => onExport(kind, format)}>
                {format.toUpperCase()}
              </button>
            ))}
          </div>
        ))}
      </div>
    </details>
  );
}

export interface AlertLink {
  href: string;
  label: string;
}

export interface BoardProps {
  open: SecurityAlert[];
  closed: SecurityAlert[];
  names: Names;
  linkFor: (alert: SecurityAlert) => AlertLink | null;
  /** Null when this person may read alerts but not close them. */
  onResolve: ((id: string, choice: ChosenResolution) => void) | null;
  /** True where closing cannot be undone. */
  permanent: boolean;
  busy?: boolean;
  /** Shown between the summary and the list: failures and notes. */
  notice?: ReactNode;
}

export function SecurityBoard({ open, closed, names, linkFor, onResolve, permanent, busy, notice }: BoardProps) {
  const [view, setView] = useState<"open" | "closed">("open");
  const [severity, setSeverity] = useState<Severity | null>(null);
  // Undefined means "not chosen yet": the most urgent alert starts open.
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  const all = view === "open" ? open : closed;
  const shown = severity ? all.filter((a) => a.severity === severity) : all;
  const expanded = chosen === undefined ? (view === "open" ? shown[0]?.id : undefined) : chosen;

  return (
    <>
      <div className={styles.summary} role="group" aria-label="Show alerts">
        {SEVERITIES.map((s) => (
          <button key={s} type="button" aria-pressed={severity === s} onClick={() => setSeverity(severity === s ? null : s)}>
            <span className={styles.mark} data-severity={s} aria-hidden="true" />
            <b>{all.filter((a) => a.severity === s).length}</b>
            {SEVERITY_LABEL[s]}
          </button>
        ))}
        <span className={styles.views}>
          {(["open", "closed"] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={view === v}
              onClick={() => {
                setView(v);
                setChosen(undefined);
              }}
            >
              {v === "open" ? "Open" : "Closed"} ({v === "open" ? open.length : closed.length})
            </button>
          ))}
        </span>
      </div>

      {notice}

      {shown.length === 0 ? (
        <p className={styles.quiet} role="status">
          {severity ? `No ${view} alerts marked ${SEVERITY_LABEL[severity].toLowerCase()}.` : view === "open" ? "Nothing needs a look right now." : "No closed alerts yet."}
        </p>
      ) : (
        <ul className={styles.list}>
          {shown.map((alert) => (
            <Alert
              key={alert.id}
              alert={alert}
              names={names}
              expanded={expanded === alert.id}
              onToggle={() => setChosen(expanded === alert.id ? null : alert.id)}
              link={alert.status === "open" ? linkFor(alert) : null}
              onResolve={alert.status === "open" ? onResolve : null}
              readOnly={alert.status === "open" && !onResolve}
              permanent={permanent}
              busy={busy}
            />
          ))}
        </ul>
      )}
    </>
  );
}

function Alert({
  alert,
  names,
  expanded,
  onToggle,
  link,
  onResolve,
  readOnly,
  permanent,
  busy,
}: {
  alert: SecurityAlert;
  names: Names;
  expanded: boolean;
  onToggle: () => void;
  link: AlertLink | null;
  onResolve: BoardProps["onResolve"];
  readOnly: boolean;
  permanent: boolean;
  busy?: boolean;
}) {
  const told = describe(alert, names);
  const body = `alert-${alert.id}`;
  return (
    <li className={styles.alert} data-open={expanded}>
      <button type="button" className={styles.row} aria-expanded={expanded} aria-controls={body} onClick={onToggle}>
        <span className={styles.mark} data-severity={alert.severity} aria-hidden="true" />
        <span className={styles.title}>{told.title}</span>
        <span className={styles.meta}>
          {alert.status === "resolved" && alert.resolution ? RESOLUTION_LABEL[alert.resolution] : SEVERITY_LABEL[alert.severity]}
          {" · "}
          {fmtStamp(alert.lastActivityAt)}
          {alert.evidence.example === true ? " · Example" : ""}
        </span>
      </button>
      {expanded ? (
        <div className={styles.body} id={body}>
          <p>{told.what}</p>
          <Picture alert={alert} />
          <p className={styles.why}>{told.why}</p>
          {alert.status === "open" && !link ? (
            <p>
              <b>Next:</b> {told.todo}
            </p>
          ) : null}
          {link || onResolve ? (
            <div className={styles.actions}>
              {link ? (
                <Link className={rc.primary} href={link.href}>
                  {link.label}
                </Link>
              ) : null}
              {onResolve && !link
                ? CHOICES.map((choice, i) => (
                    <button key={choice} type="button" className={i === 0 ? rc.primary : rc.ghost} disabled={busy} onClick={() => onResolve(alert.id, choice)}>
                      {RESOLUTION_LABEL[choice]}
                    </button>
                  ))
                : null}
              {onResolve && link ? (
                <details className={styles.closeMenu}>
                  <summary className={rc.ghost} data-hint="Close this alert without fixing anything.">Close this alert</summary>
                  <div className={styles.actions}>
                    {CHOICES.map((choice) => (
                      <button key={choice} type="button" className={rc.ghost} disabled={busy} onClick={() => onResolve(alert.id, choice)}>
                        {RESOLUTION_LABEL[choice]}
                      </button>
                    ))}
                  </div>
                </details>
              ) : null}
            </div>
          ) : null}
          {onResolve && permanent ? <p className={styles.quiet}>Closing an alert is permanent and recorded. It changes no stock.</p> : null}
          {readOnly ? <p className={styles.quiet}>Only an administrator can close alerts.</p> : null}
          <details className={styles.more}>
            <summary>Evidence and how this was found</summary>
            <dl>
              {evidenceRows(alert, names).map(([label, value]) => (
                <div key={label} style={{ display: "contents" }}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
              <div style={{ display: "contents" }}>
                <dt>First and latest</dt>
                <dd>
                  {fmtStamp(alert.firstActivityAt)} to {fmtStamp(alert.lastActivityAt)}
                </dd>
              </div>
            </dl>
            <p>{told.rule} An alert shows that a rule was met. It does not prove anyone did wrong.</p>
          </details>
        </div>
      ) : null}
    </li>
  );
}

/** What happened at a glance, drawn only from the alert's own evidence. */
function Picture({ alert }: { alert: SecurityAlert }) {
  const e = alert.evidence;
  const quantity = typeof e.quantity === "number" ? e.quantity : null;
  const entries = Array.isArray(e.transactions) ? e.transactions.filter((t): t is string => typeof t === "string") : [];
  if (alert.rule === "DUPLICATE_ENTRY" && quantity !== null && entries.length === 2) {
    return (
      <div className={styles.picture}>
        {entries.map((id, i) => (
          <div key={id} style={{ display: "contents" }}>
            {i === 1 && typeof e.secondsApart === "number" ? <span className={styles.gap}>{e.secondsApart} seconds later</span> : null}
            <div className={styles.entry} data-flag={i === 1}>
              <b>
                {quantity > 0 ? "+" : ""}
                {quantity}
              </b>
              <span>{id}</span>
            </div>
          </div>
        ))}
      </div>
    );
  }
  const seen = moments(alert);
  if (seen.length < 2) return null;
  const most = Math.max(...seen.map((m) => m.count));
  return (
    <ol className={styles.bars} aria-label="When it happened">
      {seen.slice(-10).map((m) => (
        <li key={m.at}>
          <span>{m.count}</span>
          <span className={styles.bar} style={{ height: `${Math.max(4, Math.round((m.count / most) * 44))}px` }} aria-hidden="true" />
          <span>{fmtTime(m.at)}</span>
        </li>
      ))}
    </ol>
  );
}
