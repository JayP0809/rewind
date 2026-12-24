"use client";

import Link from "next/link";
import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { SessionContext, type DemoSession } from "@/views/shared/session";
import { APP_LINKS, LinksContext, type WorkspaceLinks } from "@/views/shared/links";
import { Icon } from "@/views/shared/Icon";
import type { RecoveryPreview } from "@/rewind/model/engine";
import { runSandbox, sandboxPreview, type SimRun } from "@/rewind/simulation/sandbox";
import { SCENARIOS, type ScenarioId } from "@/rewind/simulation/scenarios";
import { dispatchSandbox, useSandbox } from "@/rewind/simulation/store";
import styles from "./Simulation.module.css";

/** Present inside a simulation sandbox. Recovery Center uses it instead of the primary session. */
export interface SandboxView {
  scenario: ScenarioId;
  name: string;
  run: SimRun;
  preview: RecoveryPreview | null;
  error: string | null;
  startPreview: (incidentId: string) => void;
  cancelPreview: () => void;
  /** Sandbox approval always requires the reviewed preview's fingerprint. */
  approve: (incidentId: string, expected: string) => void;
}

export const SandboxContext = createContext<SandboxView | null>(null);
export const useSandboxView = () => useContext(SandboxContext);

export const labHref = (scenario: ScenarioId | null) => `/app/simulation${scenario ? `?scenario=${scenario}` : ""}`;

/**
 * Links inside a sandbox: the sandbox-aware workspaces keep `sim`; workspaces that cannot show a sandbox
 * (Overview, Network, Investigation, Guide) lead back to the Simulation Lab instead of the primary view.
 */
export function sandboxLinks(sim: ScenarioId): WorkspaceLinks {
  const add = (url: string) => `${url}${url.includes("?") ? "&" : "?"}sim=${sim}`;
  const lab = labHref(sim);
  return {
    embedded: true,
    overview: () => lab,
    network: () => lab,
    guide: () => lab,
    investigate: () => lab,
    world: (o) => add(APP_LINKS.world(o)),
    transactions: (o) => add(APP_LINKS.transactions(o)!),
    timeMachine: (o) => add(APP_LINKS.timeMachine(o)!),
    recovery: (o) => add(APP_LINKS.recovery(o)!),
  };
}

const noop = () => {};
const noSubscribe = () => noop;
/** False during server rendering and hydration, true after: the sandbox lives in this tab's storage only. */
export const useHydrated = () => useSyncExternalStore(noSubscribe, () => true, () => false);

/**
 * Wraps a workspace in the simulation sandbox named by `?sim=`. An invalid or inactive simulation shows an
 * explanation and nothing from the primary demo: it never falls back to the primary, approval-capable view.
 */
export function SandboxBoundary({ scenario, children }: { scenario: ScenarioId | null; children: ReactNode }) {
  const sandbox = useSandbox();
  const active = scenario && sandbox.data?.scenario === scenario ? sandbox.data : null;
  const run = active ? runSandbox(active) : null;
  const preview = active ? sandboxPreview(sandbox) : null;

  const session = useMemo((): DemoSession | null => {
    if (!run) return null;
    return {
      state: run.state,
      preview,
      error: sandbox.notice,
      isModified: false,
      startPreview: (id: string) => dispatchSandbox({ type: "preview", incidentId: id }),
      cancelPreview: () => dispatchSandbox({ type: "cancel" }),
      // Approval in a sandbox happens only in its Recovery Center, with a fingerprint.
      apply: () => dispatchSandbox({ type: "dismiss" }),
      reset: noop,
    };
  }, [run, preview, sandbox.notice]);

  const view = useMemo((): SandboxView | null => {
    if (!run || !scenario) return null;
    return {
      scenario,
      name: SCENARIOS[scenario].name,
      run,
      preview,
      error: sandbox.notice,
      startPreview: (id) => dispatchSandbox({ type: "preview", incidentId: id }),
      cancelPreview: () => dispatchSandbox({ type: "cancel" }),
      approve: (id, expected) => dispatchSandbox({ type: "approve", incidentId: id, expected }),
    };
  }, [run, scenario, preview, sandbox.notice]);
  const links = useMemo(() => (scenario ? sandboxLinks(scenario) : null), [scenario]);
  const hydrated = useHydrated();

  if (!hydrated) return <p className={styles.loading}>Opening the simulation sandbox</p>;
  if (!scenario || !session || !view || !links) {
    return (
      <div className={styles.boundaryError} role="alert">
        <Icon name="alert" size={18} />
        <div>
          <h1>{scenario ? "This simulation is not active in this tab" : "This simulation link is not valid"}</h1>
          <p>
            {scenario
              ? `Simulations live in the tab where they were started. Start "${SCENARIOS[scenario].name}" in the Simulation Lab to explore it here.`
              : "The link names a simulation that does not exist."}{" "}
            Nothing from the primary demo is shown here, and nothing can be approved.
          </p>
          <div className={styles.actions}>
            <Link className={styles.primary} href={labHref(scenario)}>
              Open the Simulation Lab
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <SessionContext.Provider value={session}>
      <LinksContext.Provider value={links}>
        <SandboxContext.Provider value={view}>
          <div className={styles.frame}>
            <div className={styles.sandboxBar} role="status">
              <Icon name="tag" size={15} />
              <p>
                <b>Simulation sandbox: {view.name}.</b> <span className={styles.longNote}>Fictional data in this tab only. Nothing here changes the primary demo.</span>
              </p>
              <Link href={labHref(scenario)}>Back to the Simulation Lab</Link>
            </div>
            <div className={styles.below}>{children}</div>
          </div>
        </SandboxContext.Provider>
      </LinksContext.Provider>
    </SessionContext.Provider>
  );
}
