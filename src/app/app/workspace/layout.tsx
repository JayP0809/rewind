import { WorkspaceGate } from "@/app-shell/workspace/WorkspaceGate";

// Signed-in workspace pages. Everything below the gate reads the Rewind server, never the demo.
export default function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  return <WorkspaceGate>{children}</WorkspaceGate>;
}
