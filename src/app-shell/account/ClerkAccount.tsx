"use client";

import { ClerkProvider, useAuth, useClerk, useUser } from "@clerk/react";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { createAccount, fetchMe } from "@/rewind/account/api";
import { AFTER_SIGN_OUT_PATH, type AccountConfig } from "@/rewind/account/config";
import { INITIAL_ACCOUNT, accountReducer, recheckAction } from "@/rewind/account/state";
import { spaced } from "@/rewind/account/throttle";
import { AccountPanel } from "./AccountPanel";
import { publishConnection } from "./connection";

/**
 * The only module that imports the identity provider, loaded only when sign-in is configured.
 * It never reads or writes the guest demo session: it signs the person in, asks the server who
 * they are, and shows the answer. A failed request is shown as a failure, never as demo data.
 */
// The sign-in window is drawn by the provider, so it gets the mark as a file. The document declares a
// dark colour scheme, so that window is dark in both themes and the file is Soft Sage.
const SIGN_IN_BRAND = { options: { logoImageUrl: "/brand/rewind-mark.svg" }, layout: { logoImageUrl: "/brand/rewind-mark.svg" } };

export default function ClerkAccount({ config }: { config: AccountConfig }) {
  return (
    <ClerkProvider publishableKey={config.publishableKey!} afterSignOutUrl={AFTER_SIGN_OUT_PATH} telemetry={false} appearance={SIGN_IN_BRAND}>
      <Inner config={config} />
    </ClerkProvider>
  );
}

function Inner({ config }: { config: AccountConfig }) {
  const { isLoaded, isSignedIn, userId, getToken } = useAuth();
  const { user } = useUser();
  const clerk = useClerk();
  const [state, dispatch] = useReducer(accountReducer, INITIAL_ACCOUNT);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const deps = useCallback(() => ({ baseUrl: config.apiBaseUrl, getToken: () => getToken() }), [config.apiBaseUrl, getToken]);

  // Who is signed in drives everything: a different person or a sign-out discards what was known.
  useEffect(() => {
    if (!isLoaded) return;
    if (!isSignedIn || !userId) {
      dispatch({ type: "signed-out" });
      return;
    }
    dispatch({ type: "signed-in", person: userId });
    let cancelled = false;
    void fetchMe(deps()).then((result) => {
      if (cancelled) return;
      dispatch(result.ok ? { type: "loaded", person: userId, me: result.value } : { type: "failed", person: userId, error: result.error });
    });
    return () => {
      cancelled = true;
    };
  }, [isLoaded, isSignedIn, userId, deps, attempt]);

  // Access can change while the app is open (suspension, a new role, an ended session). Ask again
  // when the tab is looked at and whenever the server refuses a request.
  const recheck = useMemo(
    () =>
      spaced(() => {
        if (!userId) return;
        void fetchMe(deps()).then((result) => {
          const action = recheckAction(userId, result);
          if (action) dispatch(action); // an answer for someone who has since left is discarded
        });
      }, 3_000),
    [userId, deps],
  );
  useEffect(() => {
    if (!isSignedIn) return;
    const onVisible = () => {
      if (document.visibilityState === "visible") recheck();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [isSignedIn, recheck]);

  // The token is read at the moment of each request, and only for the person the data belongs to.
  const tokenSource = useRef(getToken);
  useEffect(() => {
    tokenSource.current = getToken;
  }, [getToken]);

  const createRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (!isLoaded) return publishConnection({ status: "loading" });
    if (!isSignedIn) return publishConnection({ status: "signed-out", signIn: () => void clerk.openSignIn({}) });
    if (state.status === "failed") return publishConnection({ status: "problem", error: state.error, retry: () => setAttempt((n) => n + 1) });
    // Until the server has answered about this exact person, nothing is shown.
    if (state.status !== "ready" || state.person !== userId) return publishConnection({ status: "checking" });
    const membership = state.me.accountExists ? state.me.memberships.find((m) => m.organizationId === state.selectedOrganizationId) : undefined;
    if (state.me.accountExists && !membership) return publishConnection({ status: "no-access" });
    if (!membership || !state.me.accountExists) return publishConnection({ status: "no-workspace", busy, createWorkspace: () => createRef.current() });
    const person = userId;
    publishConnection({
      status: "ready",
      userId: state.me.userId!,
      organizationId: membership.organizationId,
      workspaceName: membership.displayName,
      role: membership.role,
      permissions: membership.permissions,
      getToken: async (options) => (clerk.user?.id === person ? tokenSource.current({ skipCache: options?.fresh }) : null),
      recheck,
    });
  }, [isLoaded, isSignedIn, userId, state, busy, clerk, recheck]);
  useEffect(() => () => publishConnection({ status: "loading" }), []);

  const createWorkspace = async () => {
    if (!userId) return;
    setBusy(true);
    const result = await createAccount(deps());
    setBusy(false);
    dispatch(result.ok ? { type: "loaded", person: userId, me: result.value } : { type: "failed", person: userId, error: result.error });
  };
  useEffect(() => {
    createRef.current = () => void createWorkspace();
  });

  const inWorkspace = usePathname().startsWith("/app/workspace");

  return (
    <AccountPanel
      state={state}
      config={config}
      displayName={user?.fullName ?? user?.username ?? null}
      email={user?.primaryEmailAddress?.emailAddress ?? null}
      imageUrl={user?.imageUrl ?? null}
      busy={busy}
      signInReady={isLoaded}
      inWorkspace={inWorkspace}
      onSignIn={() => clerk.openSignIn({})}
      onSignOut={() => void clerk.signOut({ redirectUrl: AFTER_SIGN_OUT_PATH })}
      onRetry={() => setAttempt((n) => n + 1)}
      onCreateWorkspace={() => void createWorkspace()}
      onSelectOrganization={(organizationId) => dispatch({ type: "select-organization", organizationId })}
    />
  );
}
