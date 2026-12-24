"use client";

import { RewindMark } from "@/components/brand/RewindMark";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, Suspense, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useStudyTheme } from "@/lib/prefs";
import { incidentStatus } from "@/rewind/model/engine";
import { useAppSession } from "@/rewind/session/store";
import { useGuestResolutions } from "@/rewind/security/store";
import { Icon, type IconName } from "@/views/shared/Icon";
import { APP_LINKS, LinksContext } from "@/views/shared/links";
import { SessionContext } from "@/views/shared/session";
import { WORKSPACE_PURPOSE, type WorkspaceKey } from "@/rewind/plain/labels";
import { AccountControl } from "./account/AccountControl";
import { HintLayer } from "./HintLayer";
import { NavProgress } from "./NavProgress";
import { TourBar } from "./TourBar";
import { ViewSwitch } from "./ViewSwitch";
import { signInConfigured } from "./account/AccountControl";
import tokens from "@/views/shared/tokens.module.css";
import styles from "./AppShell.module.css";

interface Workspace {
  key: WorkspaceKey;
  href: string;
  label: string;
  icon: IconName;
  match: (path: string) => boolean;
  hint?: string;
  /** How long the tab stays in the bar as room shrinks. "extra" lives under More at every size. */
  nav: "core" | "history" | "recovery" | "sim" | "extra";
  /** Shorter dock label on phones. */
  short?: string;
}

const WORKSPACES: Workspace[] = [
  { key: "overview", href: "/app", label: WORKSPACE_PURPOSE.overview.name, icon: "grid", match: (p) => p === "/app", hint: "Alt+1", nav: "core" },
  { key: "world", href: "/app/world", label: "Warehouse", icon: "orbit", match: (p) => p.startsWith("/app/world") || p.startsWith("/app/guide"), hint: "Alt+2", nav: "core" },
  { key: "network", href: "/app/network", label: WORKSPACE_PURPOSE.network.name, icon: "plan", match: (p) => p.startsWith("/app/network"), hint: "Alt+3", nav: "extra" },
  { key: "transactions", href: "/app/transactions", label: WORKSPACE_PURPOSE.transactions.name, icon: "ledger", match: (p) => p.startsWith("/app/transactions"), hint: "Alt+4", nav: "core" },
  { key: "timeMachine", href: "/app/time-machine", label: WORKSPACE_PURPOSE.timeMachine.name, icon: "history", match: (p) => p.startsWith("/app/time-machine"), hint: "Alt+5", nav: "history", short: "History" },
  { key: "investigation", href: "/app/investigation", label: WORKSPACE_PURPOSE.investigation.name, icon: "alert", match: (p) => p.startsWith("/app/investigation"), hint: "Alt+6", nav: "extra", short: "Investigate" },
  { key: "recovery", href: "/app/recovery", label: WORKSPACE_PURPOSE.recovery.name, icon: "reset", match: (p) => p.startsWith("/app/recovery"), hint: "Alt+7", nav: "recovery", short: "Recovery" },
  { key: "simulation", href: "/app/simulation", label: WORKSPACE_PURPOSE.simulation.name, icon: "tag", match: (p) => p.startsWith("/app/simulation"), hint: "Alt+8", nav: "sim" },
  { key: "security", href: "/app/security", label: WORKSPACE_PURPOSE.security.name, icon: "shield", match: (p) => p.startsWith("/app/security"), hint: "Alt+9", nav: "sim" },
];

/** The signed-in workspace's own pages: only what the server supports. */
const ACCOUNT_WORKSPACES: Omit<Workspace, "key">[] = [
  { href: "/app/workspace", label: "Overview", icon: "grid", match: (p) => p === "/app/workspace", hint: "Alt+1", nav: "core" },
  { href: "/app/workspace/stock", label: "Stock", icon: "plan", match: (p) => p.startsWith("/app/workspace/stock"), hint: "Alt+2", nav: "core" },
  { href: "/app/workspace/transactions", label: "Transactions", icon: "ledger", match: (p) => p.startsWith("/app/workspace/transactions"), hint: "Alt+3", short: "Entries", nav: "core" },
  { href: "/app/workspace/history", label: "Time Machine", icon: "history", match: (p) => p.startsWith("/app/workspace/history"), hint: "Alt+4", short: "History", nav: "history" },
  { href: "/app/workspace/recovery", label: "Recovery Center", icon: "reset", match: (p) => p.startsWith("/app/workspace/recovery"), hint: "Alt+5", short: "Recovery", nav: "recovery" },
  { href: "/app/workspace/activity", label: "Activity", icon: "tour", match: (p) => p.startsWith("/app/workspace/activity"), hint: "Alt+6", nav: "sim" },
  { href: "/app/workspace/security", label: "Security", icon: "shield", match: (p) => p.startsWith("/app/workspace/security"), hint: "Alt+7", nav: "sim" },
];

type Entry = Omit<Workspace, "key"> & { key?: WorkspaceKey };

/** The views that share one header entry. */
const DEMO_HISTORY = [
  { href: "/app/transactions", label: "Transactions" },
  { href: "/app/time-machine", label: "Time Machine" },
];
const ACCOUNT_HISTORY = [
  { href: "/app/workspace/transactions", label: "Transactions" },
  { href: "/app/workspace/history", label: "Time Machine" },
  { href: "/app/workspace/activity", label: "Activity" },
];
const under = (views: readonly { href: string }[]) => (path: string) => views.some((v) => path.startsWith(v.href));

const page = (href: string): Entry => [...WORKSPACES, ...ACCOUNT_WORKSPACES].find((w) => w.href === href)!;

/** The header: five destinations. Every other page is one step further, under History or More. */
const DEMO_TOP: Entry[] = [
  page("/app"),
  page("/app/world"),
  { href: "/app/transactions", label: "History", icon: "history", match: under(DEMO_HISTORY), nav: "history" },
  { ...page("/app/recovery"), label: "Recovery", short: undefined, match: (p) => p.startsWith("/app/recovery") || p.startsWith("/app/investigation") },
];
const DEMO_MORE: { title: string; pages: Entry[] }[] = [
  { title: "Look closer", pages: [page("/app/investigation"), page("/app/network")] },
  { title: "Test and protect", pages: [page("/app/simulation"), page("/app/security")] },
];
const ACCOUNT_TOP: Entry[] = [
  page("/app/workspace"),
  page("/app/workspace/stock"),
  { href: "/app/workspace/transactions", label: "History", icon: "history", match: under(ACCOUNT_HISTORY), nav: "history" },
  { ...page("/app/workspace/recovery"), label: "Recovery", short: undefined },
  page("/app/workspace/security"),
];

/** Not yet built. Listed so nothing silently disappears; never links. */
const PLANNED = ["Command palette"];

/** Slot a workspace can fill with contextual controls inside the shell bar. */
const ShellSlotContext = createContext<(node: ReactNode) => void>(() => {});
export const useShellSlot = () => useContext(ShellSlotContext);

export function AppShell({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useStudyTheme();
  const session = useAppSession();
  const security = useGuestResolutions();
  const pathname = usePathname();
  const router = useRouter();
  const [slot, setSlot] = useState<ReactNode>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [seenPath, setSeenPath] = useState(pathname);
  if (seenPath !== pathname) {
    setSeenPath(pathname);
    setMoreOpen(false);
  }

  const inWorkspace = pathname.startsWith("/app/workspace");
  // Every page, for the keyboard shortcuts; the header itself shows fewer.
  const tabs: Entry[] = inWorkspace ? ACCOUNT_WORKSPACES : WORKSPACES;
  const top = inWorkspace ? ACCOUNT_TOP : DEMO_TOP;
  const more = inWorkspace ? [] : DEMO_MORE;
  const history = inWorkspace ? ACCOUNT_HISTORY : DEMO_HISTORY;
  const inHistory = under(history)(pathname);
  const inMore = !top.some((w) => w.match(pathname)) && more.some((g) => g.pages.some((w) => w.match(pathname)));

  const open = session.state.incidents.filter((i) => incidentStatus(session.state, i) === "open");
  const isGuide = pathname.startsWith("/app/guide");
  const modes = signInConfigured();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.metaKey || e.ctrlKey) return;
      const n = Number(e.code.replace("Digit", ""));
      // Alt+0 is the tenth page.
      const ws = tabs[n === 0 ? 9 : n - 1];
      if (ws) {
        e.preventDefault();
        router.push(ws.href);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router, tabs]);

  // The More menu closes on Escape or a press outside it.
  const moreRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!moreRef.current?.contains(e.target as Node)) setMoreOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMoreOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [moreOpen]);

  useEffect(() => {
    if (!confirmReset) return;
    const t = window.setTimeout(() => setConfirmReset(false), 6000);
    return () => window.clearTimeout(t);
  }, [confirmReset]);

  return (
    <SessionContext.Provider value={session}>
      <LinksContext.Provider value={APP_LINKS}>
        <ShellSlotContext.Provider value={setSlot}>
          <div className={`${tokens.root} ${styles.shell}`} data-theme={theme}>
            <a href="#workspace" className={styles.skip}>
              Skip to workspace
            </a>

            <Link href="/" className={styles.brand} aria-label="Rewind home">
              <RewindMark className={styles.mark} />
              Rewind
              {modes ? null : <span className={styles.demo}>Demo</span>}
            </Link>

            {modes ? (
              <nav className={styles.modes} aria-label="Demo or your workspace">
                <Link href="/app" aria-current={inWorkspace ? undefined : "true"} data-hint="A fictional company, saved in this browser. No sign-in.">
                  Demo
                </Link>
                <Link href="/app/workspace" data-own="true" aria-current={inWorkspace ? "true" : undefined} data-hint="Your own private workspace. Needs sign-in.">
                  My workspace
                </Link>
              </nav>
            ) : null}

            <nav className={styles.nav} aria-label="Pages">
              <div className={styles.tabs}>
                {top.map((w) => (
                  <Link
                    key={w.href}
                    href={w.href}
                    className={styles.tab}
                    data-nav={w.nav}
                    aria-current={w.match(pathname) ? "page" : undefined}
                    data-hint={w.key ? WORKSPACE_PURPOSE[w.key].purpose : w.label === "History" ? "Every change, and the stock at any past moment." : undefined}
                    data-shortcut={w.hint}
                  >
                    <Icon name={w.icon} size={16} />
                    <span data-long={w.short ? "true" : undefined}>{w.label}</span>
                    {w.short ? <span data-short="true">{w.short}</span> : null}
                  </Link>
                ))}
                {/* The other pages, and whatever does not fit at this width. */}
                <div className={styles.moreWrap} data-own={inWorkspace ? "true" : undefined} ref={moreRef}>
                  <button
                    type="button"
                    className={styles.tab}
                    aria-expanded={moreOpen}
                    aria-haspopup="true"
                    data-current={inMore ? "true" : undefined}
                    onClick={() => setMoreOpen((v) => !v)}
                  >
                    <Icon name="more" size={16} />
                    <span>More</span>
                  </button>
                  {moreOpen ? (
                    <div className={styles.moreMenu}>
                      {top.map((w) => (
                        <Link key={w.href} href={w.href} data-nav={w.nav} aria-current={w.match(pathname) ? "page" : undefined} onClick={() => setMoreOpen(false)}>
                          <Icon name={w.icon} size={16} />
                          {w.label}
                        </Link>
                      ))}
                      {more.map((g) => (
                        <div key={g.title} role="group" aria-label={g.title} className={styles.moreGroup}>
                          <p aria-hidden="true">{g.title}</p>
                          {g.pages.map((w) => (
                            <Link key={w.href} href={w.href} data-nav="extra" aria-current={w.match(pathname) ? "page" : undefined} onClick={() => setMoreOpen(false)}>
                              <Icon name={w.icon} size={16} />
                              {w.key ? WORKSPACE_PURPOSE[w.key].name : w.label}
                            </Link>
                          ))}
                        </div>
                      ))}
                      {inWorkspace ? null : <p>Planned: {PLANNED.join(", ")}.</p>}
                    </div>
                  ) : null}
                </div>
              </div>
            </nav>

            <div className={styles.slot}>
              {slot ??
                (inHistory ? (
                  <Suspense fallback={null}>
                    <ViewSwitch views={history} label="History views" />
                  </Suspense>
                ) : null)}
            </div>

            <div className={styles.tools}>
              {inWorkspace ? null : isGuide ? (
                <span className={styles.status} data-kind="sandbox">Walkthrough sandbox</span>
              ) : open.length > 0 ? (
                <Link
                  href={APP_LINKS.investigate({ incident: open[0]!.id, mode: "investigate" })}
                  className={styles.status}
                  data-kind="open"
                >
                  <Icon name="alert" size={14} />
                  <b>{open.length}</b>
                  <span>open incident{open.length === 1 ? "" : "s"}</span>
                </Link>
              ) : (
                <span className={styles.status} data-kind="clear">
                  <Icon name="check" size={14} />
                  <span>No open incidents</span>
                </span>
              )}
              {!inWorkspace && (session.isModified || security.isModified) && !isGuide ? (
                confirmReset ? (
                  <span className={styles.confirm} role="group" aria-label="Confirm reset">
                    <button
                      type="button"
                      onClick={() => {
                        session.reset();
                        security.reset();
                        setConfirmReset(false);
                      }}
                    >
                      Reset to start
                    </button>
                    <button type="button" onClick={() => setConfirmReset(false)}>
                      Keep
                    </button>
                  </span>
                ) : (
                  <button type="button" className={styles.tool} onClick={() => setConfirmReset(true)} data-hint="Put the demo back to the start.">
                    <Icon name="reset" size={15} />
                    <span>Reset demo</span>
                  </button>
                )
              ) : null}
              <button
                type="button"
                className={styles.tool}
                onClick={() => setTheme(theme === "light" ? "dark" : "light")}
                aria-label={`Switch to ${theme === "light" ? "dark" : "light"} theme`}
              >
                <Icon name={theme === "light" ? "moon" : "sun"} size={16} />
              </button>
              <AccountControl />
            </div>

            <div className={styles.noticeArea}>
              {isGuide ? null : <TourBar />}
              {!inWorkspace && session.error ? (
                <div className={styles.notice} role="status">
                  <span>{session.error}</span>
                  <button type="button" onClick={session.dismissNotice} aria-label="Dismiss">
                    <Icon name="close" size={14} />
                  </button>
                </div>
              ) : null}
            </div>

            <HintLayer />
            <NavProgress />

            {/* Workspaces render their own main landmark where they have one. */}
            <div key={pathname} id="workspace" className={`${styles.stage} ${styles.enter}`} tabIndex={-1}>
              {children}
            </div>
          </div>
        </ShellSlotContext.Provider>
      </LinksContext.Provider>
    </SessionContext.Provider>
  );
}
