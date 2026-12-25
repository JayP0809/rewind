"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { createAccount, fetchMe } from "@/rewind/account/api";
import type { AccountConfig } from "@/rewind/account/config";
import { SIGN_OUT_PATH, fetchSignedIn, signInPath, type SignedInView } from "@/rewind/account/identity";
import { INITIAL_ACCOUNT, accountReducer, recheckAction } from "@/rewind/account/state";
import { spaced } from "@/rewind/account/throttle";
import { AccountPanel } from "./AccountPanel";
import { publishConnection } from "./connection";

/**
 * The signed-in side of the account control. It never reads or writes the guest demo session
 * and never holds a token: it asks this site who is signed in, asks the Rewind server what
 * they may see, and shows the answer. A failed request is shown as a failure, never as demo data.
 */
export default function SessionAccount({ config }: { config: AccountConfig }) {
  const [identity, setIdentity] = useState<SignedInView | null>(null);
  const [state, dispatch] = useReducer(accountReducer, INITIAL_ACCOUNT);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Loaded only in the browser, so the address can be read straight away.
  const [signInFailed] = useState(() => new URLSearchParams(window.location.search).get("signin") === "failed");
  useEffect(() => {
    if (signInFailed) window.history.replaceState(null, "", window.location.pathname);
  }, [signInFailed]);

  const signedIn = identity?.signedIn ? identity : null;
  const person = signedIn?.person ?? null;
  // Read at the moment of each request, so nothing is asked for a person who has left.
  const current = useRef<string | null>(null);
  useEffect(() => {
    current.current = person;
  }, [person]);
  const deps = useCallback((who: string) => ({ baseUrl: window.location.origin, person: () => (current.current === who ? who : null) }), []);

  const identify = useCallback(
    () =>
      fetchSignedIn().then((next) => {
        // The same person again keeps what is on screen.
        if (next) setIdentity((known) => (JSON.stringify(known) === JSON.stringify(next) ? known : next));
        return next;
      }),
    [],
  );
  useEffect(() => {
    void identify();
  }, [identify, attempt]);

  // Who is signed in drives everything: a different person or a sign-out discards what was known.
  const known = identity !== null;
  useEffect(() => {
    if (!known) return;
    if (!person) {
      dispatch({ type: "signed-out" });
      return;
    }
    dispatch({ type: "signed-in", person });
    current.current = person;
    let cancelled = false;
    void fetchMe(deps(person)).then((result) => {
      if (cancelled) return;
      dispatch(result.ok ? { type: "loaded", person, me: result.value } : { type: "failed", person, error: result.error });
    });
    return () => {
      cancelled = true;
    };
  }, [known, person, deps, attempt]);

  // Access can change while the app is open (suspension, a new role, an ended session, another
  // tab). Ask again when the tab is looked at and whenever the server refuses a request.
  const [check, setCheck] = useState(0);
  const recheck = useMemo(() => spaced(() => setCheck((n) => n + 1), 3_000), []);
  useEffect(() => {
    if (!check) return;
    void identify().then((next) => {
      // A different person, or nobody, is handled by the effect above.
      if (!next?.signedIn || next.person !== person || !person) return;
      void fetchMe(deps(person)).then((result) => {
        const action = recheckAction(person, result);
        if (action) dispatch(action); // an answer for someone who has since left is discarded
      });
    });
  }, [check, person, identify, deps]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") recheck();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [recheck]);

  const signIn = useCallback(() => window.location.assign(signInPath(window.location.pathname)), []);
  const signOut = () => {
    current.current = null;
    publishConnection({ status: "loading" });
    window.location.assign(SIGN_OUT_PATH);
  };

  const createRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (!identity) return publishConnection({ status: "loading" });
    if (!identity.signedIn) return publishConnection({ status: "signed-out", signIn });
    if (state.status === "failed") return publishConnection({ status: "problem", error: state.error, retry: () => setAttempt((n) => n + 1) });
    // Until the server has answered about this exact person, nothing is shown.
    if (state.status !== "ready" || state.person !== identity.person) return publishConnection({ status: "checking" });
    const membership = state.me.accountExists ? state.me.memberships.find((m) => m.organizationId === state.selectedOrganizationId) : undefined;
    if (state.me.accountExists && !membership) return publishConnection({ status: "no-access" });
    if (!membership || !state.me.accountExists) return publishConnection({ status: "no-workspace", busy, createWorkspace: () => createRef.current() });
    publishConnection({
      status: "ready",
      userId: state.me.userId!,
      organizationId: membership.organizationId,
      workspaceName: membership.displayName,
      role: membership.role,
      permissions: membership.permissions,
      person: deps(identity.person).person,
      recheck,
    });
  }, [identity, state, busy, signIn, deps, recheck]);
  useEffect(() => () => publishConnection({ status: "loading" }), []);

  const createWorkspace = async () => {
    if (!person) return;
    setBusy(true);
    const result = await createAccount(deps(person));
    setBusy(false);
    dispatch(result.ok ? { type: "loaded", person, me: result.value } : { type: "failed", person, error: result.error });
  };
  useEffect(() => {
    createRef.current = () => void createWorkspace();
  });

  const inWorkspace = usePathname().startsWith("/app/workspace");

  return (
    <AccountPanel
      state={state}
      config={config}
      displayName={signedIn?.name ?? null}
      email={signedIn?.email ?? null}
      imageUrl={signedIn?.picture ?? null}
      busy={busy}
      signInReady={known}
      signInFailed={signInFailed}
      inWorkspace={inWorkspace}
      onSignIn={signIn}
      onSignOut={signOut}
      onRetry={() => setAttempt((n) => n + 1)}
      onCreateWorkspace={() => void createWorkspace()}
      onSelectOrganization={(organizationId) => dispatch({ type: "select-organization", organizationId })}
    />
  );
}
