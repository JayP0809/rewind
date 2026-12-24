import { Suspense } from "react";
import { RecoveryView } from "@/app-shell/workspace/RecoveryView";

export default function Page() {
  return (
    <Suspense>
      <RecoveryView />
    </Suspense>
  );
}
