import { Suspense } from "react";
import { HistoryView } from "@/app-shell/workspace/HistoryView";

export default function Page() {
  return (
    <Suspense>
      <HistoryView />
    </Suspense>
  );
}
