"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Icon } from "@/views/shared/Icon";
import { fmtSigned, fmtUnits } from "@/rewind/model/format";
import { runSandbox } from "@/rewind/simulation/sandbox";
import {
  EVIDENCE_LABEL,
  SCENARIOS,
  SCENARIO_IDS,
  SUPPORT_LABEL,
  defaultConfig,
  parseConfig,
  sandboxBase,
  type Analysis,
  type Config,
  type ScenarioId,
} from "@/rewind/simulation/scenarios";
import { dispatchSandbox, useSandbox } from "@/rewind/simulation/store";
import { sandboxLinks, useHydrated } from "./SandboxBoundary";
import styles from "./Simulation.module.css";

const STATUS_LABEL = { available: "Available", done: "Done", review: "Requires review", unsupported: "Not supported" } as const;
const cell = (n: number | null) => (n === null ? <span className={styles.na}>Not available</span> : fmtUnits(n));
const diff = (a: number | null, b: number | null) => (a === null || b === null ? <span className={styles.na}>n/a</span> : a === b ? "0" : fmtSigned(b - a));

/**
 * Simulation Lab: choose a scenario, configure it, inject the failure step by
 * step, and see the consequences, the evidence and the recovery options. All
 * state lives in the sandbox store (this tab's sessionStorage); the primary
 * demo session is never read for writing or changed.
 */
export function SimulationLab({ requested }: { requested: ScenarioId | null }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const sandbox = useSandbox();
  const selectedId: ScenarioId = requested ?? sandbox.data?.scenario ?? "duplicate";
  const def = SCENARIOS[selectedId];
  const active = sandbox.data?.scenario === selectedId ? sandbox.data : null;
  const [draft, setDraft] = useState<Config | null>(null);
  const [allColumns, setAllColumns] = useState(false);
  const [pickOpen, setPickOpen] = useState(false);
  // The sandbox's own settings, unless the user is editing them before the first step.
  const config = active && (active.steps.length || !draft) ? active.config : draft ?? defaultConfig(def);
  const parsed = parseConfig(def, config);
  const run = active ? runSandbox(active) : null;
  const done = new Set(active?.steps ?? []);
  const analysis: Analysis = run ? run.analysis : def.analyze(parsed.ok ? parsed.config : defaultConfig(def), new Set(), sandboxBase(), sandboxBase());
  const links = sandboxLinks(selectedId);
  const locked = !!active && active.steps.length > 0;
  // The first step that can be taken now: the obvious next move for a first-time visitor.
  const nextStep = def.steps.find((s) => !done.has(s.id) && s.requires.every((r) => done.has(r)) && !active?.approvals.length) ?? null;

  if (!hydrated) return <p className={styles.loading}>Opening the Simulation Lab</p>;

  const setInput = (key: string, value: string | number) => {
    const next = { ...config, [key]: value };
    setDraft(next);
    if (active && !locked && parseConfig(def, next).ok) dispatchSandbox({ type: "configure", config: next });
  };

  const failed = done.has("inject");
  const take = (step: string) => {
    if (!active) {
      dispatchSandbox({ type: "start", scenario: selectedId, config: parsed.ok ? parsed.config : config });
    }
    dispatchSandbox({ type: "step", step });
  };

  const choose = (id: ScenarioId) => {
    setPickOpen(false);
    router.push(`/app/simulation?scenario=${id}`);
  };

  return (
    <div className={styles.root}>
      <aside className={styles.rail} aria-label="Scenarios">
        <h1>Simulation Lab</h1>
        <p className={styles.badge}>
          <Icon name="tag" size={14} /> Sandbox. Nothing here changes the demo.
        </p>
        <button type="button" className={styles.change} aria-expanded={pickOpen} onClick={() => setPickOpen((v) => !v)}>
          {pickOpen ? "Hide the other scenarios" : "Change scenario"}
        </button>
        <ul className={styles.scenarios} data-open={pickOpen}>
          {SCENARIO_IDS.map((id) => {
            const s = SCENARIOS[id];
            return (
              <li key={id}>
                <button type="button" aria-current={id === selectedId ? "true" : undefined} title={s.summary} onClick={() => choose(id)}>
                  <b>{s.name}</b>
                  {id === selectedId ? (
                    <span className={styles.support} data-level={s.support}>
                      {SUPPORT_LABEL[s.support]}
                    </span>
                  ) : null}
                  {sandbox.data?.scenario === id && sandbox.data.steps.length ? <span className={styles.inProgress}>In progress in this tab</span> : null}
                </button>
              </li>
            );
          })}
        </ul>
        {sandbox.data?.steps.length && sandbox.data.scenario !== selectedId ? <p className={styles.note}>Taking a step here replaces the simulation in progress.</p> : null}
      </aside>

      <main className={styles.main} aria-labelledby="sim-h">
        <header className={styles.head}>
          <h2 id="sim-h">{def.name}</h2>
          <p className={styles.context}>{def.context}</p>
        </header>

        {sandbox.notice ? (
          <p className={styles.notice} role="alert">
            {sandbox.notice}{" "}
            <button type="button" onClick={() => dispatchSandbox({ type: "dismiss" })}>
              Dismiss
            </button>
          </p>
        ) : null}

        <div className={styles.setup}>
          <section className={styles.block} aria-labelledby="sim-steps">
            <h3 id="sim-steps">{!done.size ? "Try it" : nextStep ? "Keep going" : "Steps taken"}</h3>
            <ol className={styles.steps}>
              {def.steps.map((s) => {
                const isDone = done.has(s.id);
                const ready = s.requires.every((r) => done.has(r)) && !(active?.approvals.length);
                return (
                  <li key={s.id} data-done={isDone} data-next={nextStep?.id === s.id || undefined}>
                    <span className={styles.stepTime}>{s.at.slice(11, 16)}</span>
                    <span>
                      <b>{s.label}</b>
                      {nextStep?.id === s.id ? <small>{s.help}</small> : null}
                    </span>
                    {isDone ? (
                      <span className={styles.doneTag}>
                        <Icon name="check" size={14} /> Done
                      </span>
                    ) : ready || nextStep?.id === s.id ? (
                      <button type="button" className={s.id === "inject" ? styles.danger : styles.ghost} disabled={!ready || !parsed.ok} onClick={() => take(s.id)}>
                        {s.id === "inject" ? "Cause the failure" : "Take this step"}
                      </button>
                    ) : (
                      <span />
                    )}
                  </li>
                );
              })}
            </ol>
            <div className={styles.actions}>
              <button type="button" className={styles.ghost} disabled={!active || (!active.steps.length && !active.approvals.length)} onClick={() => dispatchSandbox({ type: "reset" })}>
                <Icon name="reset" size={14} /> Reset simulation
              </button>
              <button
                type="button"
                className={styles.ghost}
                onClick={() => {
                  dispatchSandbox({ type: "exit" });
                  router.push("/app");
                }}
              >
                Exit to the primary workspace
              </button>
            </div>
          </section>
          <details className={styles.block} data-fold>
            <summary><h3 id="sim-config">Change the setup</h3></summary>
            <form className={styles.form} onSubmit={(e) => e.preventDefault()}>
              {def.inputs.map((i) => (
                <label key={i.key} className={styles.field} title={i.help}>
                  <span>{i.label}</span>
                  {i.kind === "number" ? (
                    <input type="number" min={i.min} max={i.max} step={1} value={String(config[i.key] ?? "")} disabled={locked} onChange={(e) => setInput(i.key, e.target.value === "" ? "" : Number(e.target.value))} />
                  ) : (
                    <select value={String(config[i.key])} disabled={locked} onChange={(e) => setInput(i.key, e.target.value)}>
                      {i.options!.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  )}
                </label>
              ))}
            </form>
            {!parsed.ok ? (
              <ul className={styles.errors} role="alert">
                {parsed.errors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            ) : null}
            {locked ? <p className={styles.muted}>The setup is locked once a step is taken. Reset the simulation to change them.</p> : null}
          </details>
        </div>

        {failed ? (
          <>
          <section className={styles.block} aria-labelledby="sim-what">
            <h3 id="sim-what">What went wrong</h3>
            <p className={styles.detection} data-detected={analysis.detection.detected}>
              <Icon name={analysis.detection.detected ? "alert" : "eye"} size={15} /> {analysis.detection.text}
            </p>
            <div className={styles.tableWrap} role="region" aria-label="Inventory comparison, scrollable table" tabIndex={0} data-all={allColumns}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th scope="col">Stock</th>
                    <th scope="col" className={styles.num} data-extra>
                      Before the failure
                    </th>
                    <th scope="col" className={styles.num} data-extra>
                      After the failure
                    </th>
                    <th scope="col" className={styles.num}>
                      Expected if correct
                    </th>
                    <th scope="col" className={styles.num}>
                      Recorded now
                    </th>
                    <th scope="col" className={styles.num}>
                      Now minus expected
                    </th>
                    <th scope="col" className={styles.num}>
                      Counted
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {analysis.locations.map((l) => (
                    <tr key={l.label} data-off={l.afterFailure !== null && l.current !== null && l.expected !== null && l.current !== l.expected}>
                      <th scope="row">
                        {l.label}
                        {l.note ? <small>{l.note}</small> : null}
                      </th>
                      <td className={styles.num} data-extra>{cell(l.before)}</td>
                      <td className={styles.num} data-extra>{l.afterFailure === null ? <span className={styles.na}>Not yet</span> : fmtUnits(l.afterFailure)}</td>
                      <td className={styles.num}>{cell(l.expected)}</td>
                      <td className={styles.num}>{cell(l.current)}</td>
                      <td className={styles.num}>{l.afterFailure === null ? <span className={styles.na}>Not yet</span> : diff(l.expected, l.current)}</td>
                      <td className={styles.num}>{l.physical === null ? <span className={styles.na}>No count</span> : fmtUnits(l.physical)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <button type="button" className={styles.columns} aria-pressed={allColumns} onClick={() => setAllColumns((v) => !v)}>
              {allColumns ? "Fewer columns" : "All columns"}
            </button>
            <details className={styles.more}>
              <summary>What should have happened</summary>
              <p>{analysis.intended}</p>
              <ul className={styles.list}>
                {analysis.occurred.map((o) => (
                  <li key={o}>{o}</li>
                ))}
              </ul>
            </details>
            {analysis.tables.length ? (
              <details className={styles.more}>
                <summary>Detailed records</summary>
                {analysis.tables.map((t) => (
                  <div key={t.title} className={styles.tableWrap} role="region" aria-label={`${t.title}, scrollable table`} tabIndex={0}>
                    <h4>{t.title}</h4>
                    <table className={styles.table}>
                      <thead>
                        <tr>
                          {t.columns.map((c) => (
                            <th key={c} scope="col">
                              {c}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {t.rows.map((r, i) => (
                          <tr key={i}>
                            {r.map((v, j) => (
                              <td key={j}>{v}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {t.note ? <p className={styles.muted}>{t.note}</p> : null}
                  </div>
                ))}
              </details>
            ) : null}
          </section>

            <section className={styles.block} aria-labelledby="sim-rec">
              <h3 id="sim-rec">How it can be fixed</h3>
              <ul className={styles.options}>
                {analysis.options.map((o) => (
                  <li key={o.label} data-status={o.status}>
                    <span className={styles.optHead}>
                      <b>{o.label}</b>
                      <span className={styles.status} data-status={o.status}>
                        {STATUS_LABEL[o.status]}
                      </span>
                    </span>
                    <span>{o.reason}</span>
                    {o.status === "available" && analysis.incidentIds[0] && /Recovery Center/.test(o.label) ? (
                      <Link className={styles.primary} href={links.recovery({ incident: analysis.incidentIds[0] })!}>
                        Open in Recovery Center (sandbox)
                      </Link>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
            <details className={styles.block} data-fold>
              <summary><h3 id="sim-ev">Evidence from the records ({analysis.evidence.length})</h3></summary>
              <ul className={styles.evidence}>
                {analysis.evidence.map((e) => (
                  <li key={e.text} data-kind={e.kind}>
                    <span className={styles.kind}>{EVIDENCE_LABEL[e.kind]}</span>
                    {e.text}
                  </li>
                ))}
              </ul>
            </details>

            <details className={styles.block} data-fold open={analysis.invariants.some((i) => !i.pass)}>
              <summary><h3>Safety checks: {analysis.invariants.filter((i) => i.pass).length} of {analysis.invariants.length} pass</h3></summary>
              <ul className={styles.checks}>
                {analysis.invariants.map((i) => (
                  <li key={i.label} data-pass={i.pass}>
                    <Icon name={i.pass ? "check" : "close"} size={14} /> {i.label}
                  </li>
                ))}
              </ul>
            </details>
          </>
        ) : (
          <details className={styles.block} data-fold>
            <summary><h3>What should happen</h3></summary>
            <p>{analysis.intended}</p>
          </details>
        )}

        {failed && (analysis.txnIds.length || analysis.incidentIds.length) ? (
          <details className={styles.block} data-fold>
            <summary><h3 id="sim-explore">Open this sandbox in other workspaces</h3></summary>
            <p className={styles.muted}>These open the other workspaces on this simulation&apos;s transaction history, marked as a sandbox. Overview, Network, Investigation and the Guide do not show sandboxes.</p>
            <div className={styles.links}>
              {analysis.txnIds[0] ? <Link href={links.transactions({ txn: analysis.txnIds[1] ?? analysis.txnIds[0] })!}>Transactions</Link> : null}
              {analysis.incidentIds[0] ? (
                <Link href={links.timeMachine({ incident: analysis.incidentIds[0] })!}>Time Machine: before and after</Link>
              ) : analysis.txnIds[0] ? (
                <Link href={links.timeMachine({ at: `after:${analysis.txnIds[0]}` })!}>Time Machine</Link>
              ) : null}
              {analysis.incidentIds[0] ? <Link href={links.recovery({ incident: analysis.incidentIds[0] })!}>Recovery Center</Link> : null}
              {analysis.objects.some((o) => o.startsWith("rtm-")) ? (
                <>
                  <Link href={links.world({ view: "command", object: analysis.objects.find((o) => o.includes(":R")) ?? analysis.objects.find((o) => o.startsWith("rtm-")) })}>Operations World</Link>
                  <Link href={links.world({ view: "twin", object: analysis.objects.find((o) => o.includes(":R")) ?? analysis.objects.find((o) => o.startsWith("rtm-")) })}>Detailed 3D view</Link>
                </>
              ) : null}
            </div>
          </details>
        ) : null}

        <details className={styles.block} data-tone="principle" data-fold>
          <summary><h3 id="sim-principle">The engineering idea behind it</h3></summary>
          <p><b>{def.principle.name}</b></p>
          <p>{def.principle.text}</p>
          <h4>How far Rewind goes: {SUPPORT_LABEL[def.support]}</h4>
          <p>{def.supportNote}</p>
          <h4>Limitations</h4>
          <ul className={styles.list}>
            {def.limitations.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </details>
      </main>
    </div>
  );
}
