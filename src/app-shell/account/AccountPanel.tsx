"use client";

import { RewindMark } from "@/components/brand/RewindMark";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "@/views/shared/Icon";
import type { AccountConfig } from "@/rewind/account/config";
import type { AccountState } from "@/rewind/account/state";
import { SIGN_IN_FAILED, accountMessage, roleName } from "@/rewind/plain/account";
import styles from "./AccountPanel.module.css";

export interface AccountPanelProps {
  state: AccountState;
  config: Pick<AccountConfig, "signInAvailable">;
  /** The signed-in person's display name, when the identity provider has one. */
  displayName?: string | null;
  /** The person's own email address and picture, shown only back to them. */
  email?: string | null;
  imageUrl?: string | null;
  busy?: boolean;
  /** False while the identity provider is still loading or could not load. The demo never waits for it. */
  signInReady?: boolean;
  /** True when the person has just come back from a sign-in that did not finish. */
  signInFailed?: boolean;
  /** True on the signed-in workspace pages, so the panel offers the way back to the demo. */
  inWorkspace?: boolean;
  onSignIn?: () => void;
  onSignOut?: () => void;
  onRetry?: () => void;
  onCreateWorkspace?: () => void;
  onSelectOrganization?: (organizationId: string) => void;
}

/**
 * The account control in the shell bar. The guest demo is the default and stays fully usable;
 * signing in is optional and described in plain language. Presentational only: the identity
 * provider and the server calls live in the container that renders it.
 */
export function AccountPanel({ state, config, displayName, email, imageUrl, busy, signInReady = true, signInFailed = false, inWorkspace = false, onSignIn, onSignOut, onRetry, onCreateWorkspace, onSelectOrganization }: AccountPanelProps) {
  const [open, setOpen] = useState(signInFailed);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const message = signInFailed && state.status === "guest" ? SIGN_IN_FAILED : accountMessage(state, config);
  const signedIn = state.status !== "guest";

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Closing removes whatever had focus inside the panel, so hand focus back to the control.
      if (wrap.current?.contains(document.activeElement)) trigger.current?.focus();
      setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const label = signedIn ? (displayName?.split(" ")[0] ?? "Account") : "Sign in";
  const ready = state.status === "ready" ? state : null;
  const workspaces = ready?.me.accountExists ? ready.me.memberships : [];
  const settled = ready?.me.accountExists === true;

  return (
    <div className={styles.wrap} ref={wrap}>
      <button
        ref={trigger}
        type="button"
        className={styles.trigger}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={signedIn ? `${label}, your account` : config.signInAvailable ? "Sign in, optional" : "About this demo"}
        data-signed-in={signedIn ? "true" : undefined}
        data-tone={message.tone}
        onClick={() => setOpen((v) => !v)}
        title={signedIn ? "Your account" : "Sign in is optional. The demo works without it."}
      >
        <Icon name="people" size={16} />
        <span>{label}</span>
      </button>

      {open ? (
        <section id={panelId} className={styles.panel} aria-label="Account">
          {signedIn && (displayName || email) ? (
            <div className={styles.identity}>
              {imageUrl ? (
                // A small remote avatar from the identity provider; no image optimisation needed.
                // eslint-disable-next-line @next/next/no-img-element
                <img className={styles.avatar} src={imageUrl} alt="" width={36} height={36} referrerPolicy="no-referrer" />
              ) : null}
              <div>
                {displayName ? <p className={styles.name}>{displayName}</p> : null}
                {email ? <p className={styles.email}>{email}</p> : null}
              </div>
            </div>
          ) : null}

          {/* Once a workspace exists, the name and workspace say "signed in"; no headline needed. */}
          {settled ? null : (
            <>
              {signedIn ? null : <RewindMark className={styles.brandMark} size={36} />}
              <h2 className={styles.headline} data-tone={message.tone}>
                {message.headline}
              </h2>
              <p className={styles.detail}>{message.detail}</p>
            </>
          )}

          {state.status === "guest" && config.signInAvailable ? (
            <div className={styles.actions}>
              <button type="button" className={styles.secondary} onClick={onSignIn} disabled={!signInReady}>
                Sign in with Google
              </button>
              {signInReady ? null : <span className={styles.note}>Sign-in is still loading, or could not load. The demo does not need it.</span>}
            </div>
          ) : null}

          {ready && !ready.me.accountExists ? (
            <div className={styles.actions}>
              <button type="button" className={styles.primary} disabled={busy} onClick={onCreateWorkspace}>
                {busy ? "Creating" : "Create my workspace"}
              </button>
            </div>
          ) : null}

          {settled ? (
            <div className={styles.workspaces}>
              <h3>{workspaces.length > 1 ? "Your workspaces" : "Your workspace"}</h3>
              <ul>
                {workspaces.map((m) => {
                  const text = (
                    <span>
                      <b>{m.displayName}</b>
                      <em>{roleName(m.role)}</em>
                    </span>
                  );
                  return (
                    <li key={m.organizationId}>
                      {workspaces.length > 1 ? (
                        <label>
                          <input type="radio" name="workspace" checked={m.organizationId === ready?.selectedOrganizationId} onChange={() => onSelectOrganization?.(m.organizationId)} />
                          {text}
                        </label>
                      ) : (
                        text
                      )}
                    </li>
                  );
                })}
              </ul>
              <p className={styles.note}>{workspaces.length ? message.detail : "You no longer have access to a workspace."}</p>
              <Link className={styles.primary} href={inWorkspace ? "/app" : "/app/workspace"} onClick={() => setOpen(false)}>
                {inWorkspace ? "Back to the demo" : "Open my workspace"}
              </Link>
            </div>
          ) : null}

          {state.status === "failed" ? (
            <div className={styles.actions}>
              <button type="button" className={styles.secondary} onClick={onRetry}>
                Try again
              </button>
            </div>
          ) : null}

          {signedIn ? (
            <div className={styles.actions}>
              <button type="button" className={styles.link} onClick={onSignOut}>
                Sign out
              </button>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
