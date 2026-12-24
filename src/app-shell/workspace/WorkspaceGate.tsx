"use client";

import { RewindMark } from "@/components/brand/RewindMark";
import Link from "next/link";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { readAccountConfig } from "@/rewind/account/config";
import { accountMessage } from "@/rewind/plain/account";
import { createClient, type WorkspaceClient } from "@/rewind/remote/client";
import { recheckAccess, useConnection, type WorkspaceConnection } from "../account/connection";
import rc from "../recovery/RecoveryCenter.module.css";
import ws from "./workspace.module.css";

export interface Workspace {
  client: WorkspaceClient;
  userId: string;
  name: string;
  role: string;
  can: (permission: string) => boolean;
}

const WorkspaceContext = createContext<Workspace | null>(null);

export function useWorkspace(): Workspace {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error("Workspace pages must be rendered inside WorkspaceGate");
  return value;
}

function Stop({ title, children, actions, branded }: { title: string; children: ReactNode; actions?: ReactNode; branded?: boolean }) {
  return (
    <main className={ws.page}>
      <div className={ws.stop} role="status">
        {branded ? <RewindMark className={ws.brandMark} size={56} /> : null}
        <h1>{title}</h1>
        <p>{children}</p>
        <div className={rc.actions}>
          {actions}
          <Link className={rc.ghost} href="/app">
            Explore the fictional demo
          </Link>
        </div>
      </div>
    </main>
  );
}

/**
 * Stands in front of every signed-in workspace page. Until there is a signed-in person with a
 * workspace it explains what is happening; it never shows demo data in the account's place.
 */
export function WorkspaceGate({ children }: { children: ReactNode }) {
  const config = useMemo(
    () => readAccountConfig({ publishableKey: process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY, apiUrl: process.env.NEXT_PUBLIC_REWIND_API_URL }),
    [],
  );
  const connection = useConnection();
  const [slow, setSlow] = useState(false);
  const [wasReady, setWasReady] = useState(false);
  if (connection.status === "ready" && !wasReady) setWasReady(true);

  useEffect(() => {
    if (connection.status !== "loading") return;
    const timer = window.setTimeout(() => setSlow(true), 15_000);
    return () => window.clearTimeout(timer);
  }, [connection.status]);

  if (!config.signInAvailable) {
    return <Stop title="Workspaces are not set up here">This copy of Rewind has no sign-in or server configured, so there is no private workspace to open. The demo works fully without them.</Stop>;
  }

  switch (connection.status) {
    case "loading":
      return (
        <Stop
          title={slow ? "Sign-in is taking longer than expected" : "Opening your workspace"}
          actions={
            slow ? (
              <button type="button" className={rc.primary} onClick={() => window.location.reload()}>
                Reload
              </button>
            ) : null
          }
        >
          {slow ? "The sign-in service has not answered. Check your connection. Nothing from your workspace is shown until it does." : "Checking who is signed in."}
        </Stop>
      );
    case "signed-out":
      return (
        <Stop
          title={wasReady ? "Your sign-in ended" : "Sign in to open your workspace"}
          branded
          actions={
            <button type="button" className={rc.primary} onClick={connection.signIn}>
              Sign in with Google
            </button>
          }
        >
          {wasReady ? "What was on screen has been cleared. Sign in again to continue." : "Your workspace is private and kept on the Rewind server. The demo needs no sign-in."}
        </Stop>
      );
    case "checking":
      return <Stop title="Checking your account">Contacting the Rewind server. The first request can take a minute if the server was asleep.</Stop>;
    case "problem": {
      const message = accountMessage({ status: "failed", person: "", error: connection.error }, config);
      return (
        <Stop
          title={message.headline}
          actions={
            <button type="button" className={rc.primary} onClick={connection.retry}>
              Try again
            </button>
          }
        >
          {message.detail}
        </Stop>
      );
    }
    case "no-access":
      return <Stop title="You no longer have access to a workspace">Nothing from it is shown. Ask whoever manages it if this is unexpected.</Stop>;
    case "no-workspace":
      return (
        <Stop
          title="You do not have a workspace yet"
          actions={
            <button type="button" className={rc.primary} disabled={connection.busy} onClick={connection.createWorkspace}>
              {connection.busy ? "Creating" : "Create my workspace"}
            </button>
          }
        >
          It starts empty, and only you can see it.
        </Stop>
      );
    case "ready":
      // Keyed by person and workspace: changing either discards everything that was loaded.
      return (
        <Open key={`${connection.userId}:${connection.organizationId}`} connection={connection} baseUrl={config.apiBaseUrl!}>
          {children}
        </Open>
      );
  }
}

function Open({ connection, baseUrl, children }: { connection: WorkspaceConnection; baseUrl: string; children: ReactNode }) {
  const [client] = useState(() =>
    createClient({ baseUrl, organizationId: connection.organizationId, getToken: connection.getToken, onAccessRefused: recheckAccess }),
  );
  // A page restored from the browser's back/forward cache may belong to someone who has since signed out.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) window.location.reload();
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);
  const value: Workspace = {
    client,
    userId: connection.userId,
    name: connection.workspaceName,
    role: connection.role,
    can: (permission) => connection.permissions.includes(permission),
  };
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}
