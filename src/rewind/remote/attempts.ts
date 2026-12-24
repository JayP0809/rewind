// One intended change, however many times it has to be sent. The same request keeps the same
// idempotency key and transaction id, so the server applies it at most once; a different
// request gets new ones.

export interface Attempt {
  /** What the person asked for, including the version of the stock they saw. */
  readonly intent: string;
  readonly idempotencyKey: string;
  readonly transactionId: string;
}

const hex = (random: () => string) => random().replace(/-/g, "").slice(0, 12).toUpperCase();

export function attemptFor(previous: Attempt | null, intent: string, random: () => string = () => crypto.randomUUID()): Attempt {
  if (previous && previous.intent === intent) return previous;
  return { intent, idempotencyKey: `web-${random()}`, transactionId: `TX-W-${hex(random)}` };
}
