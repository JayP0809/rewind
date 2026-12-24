import { Suspense } from "react";
import { TransactionsView } from "@/app-shell/workspace/TransactionsView";

export default function Page() {
  return (
    <Suspense>
      <TransactionsView />
    </Suspense>
  );
}
