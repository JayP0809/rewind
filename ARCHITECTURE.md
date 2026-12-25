# Architecture

Rewind is two programs that share one domain model.

| Part | Role |
|---|---|
| Next.js frontend | The landing page, the guest demo (fictional data held in the browser) and, when sign-in is configured, the screens of a private workspace |
| Java backend | The authority for signed-in workspaces: REST API, rules, PostgreSQL |

The guest demo works with no backend. A signed-in screen never falls back to demo data: if the server cannot be reached, it says so.

A shared contract (a ledger exported from the TypeScript engine, with expected results) keeps the two implementations in agreement.

## Recorded ordering

Three things are kept apart: `occurred_at` (when it happened, as reported), `recorded_at` (when Rewind accepted it) and `sequence` (the order of acceptance, per organization, with no gaps). History is replayed in `sequence` order.

A `BEFORE INSERT` trigger locks the organization's event stream row, assigns the next sequence and sets `recorded_at` from the database clock. The lock is held until commit, so sequences follow commit order and a rolled-back append leaves no gap. A late entry gets a new, higher sequence, so earlier states never change.

## Append-only history

The application connects as a role with no `UPDATE`, `DELETE` or `TRUNCATE` on history, and triggers reject those statements even for the schema owner. This protects against application bugs and a leaked runtime password. It does not protect against a database superuser or whoever owns the infrastructure.

## Concurrency

- Every write takes its organization's stream lock first. Writes of one organization are serialized; different organizations never wait for each other.
- Operations run at `READ COMMITTED` after the lock; reads and previews at `REPEATABLE READ` without one.
- A position's version is the sequence of its latest event. A command with a stale version fails and must be decided again.
- Lock and transaction timeouts turn contention into a retryable error with nothing committed.

## Idempotency

Every change carries a key, unique per organization and operation, stored with a SHA-256 fingerprint of the request and its actor. The same request returns the stored result; the same key with a different request is refused. The record commits in the same transaction as the effect.

## Recovery

Supported: one duplicate posting on one position. The server checks eligibility, issues a preview that expires, re-checks it under the lock at approval, and commits the compensating entry, the recovery record and the audit rows together, verifying the result inside the transaction.

## Physical observations

A count covers every product in a zone. The guest demo derives per-product observations with a seeded rule: each product was observed at its recorded quantity at the time of the count, and the zone's difference belongs to the product of the incident detected there. A later correction changes the records, never an observation. The backend keeps only whole-zone counts and reports per-product evidence as missing.

## Identity and access

Sign-in is off by default. When on, the Next.js server signs the person in (Auth0, Google, authorization code with PKCE) and keeps the session in an encrypted HttpOnly, SameSite cookie. The browser never holds a token. It calls this site, which forwards only the account and workspace routes to the backend with the access token, and refuses requests from other origins, oversized bodies and requests made for a person who is no longer signed in.

The backend verifies each token itself and never trusts the browser or the site: RS256 signature, exact issuer, this API as audience, the application as authorized party, a subject, and at most five minutes of life. Machine tokens are refused. A person is identified by provider issuer and subject, never by email.

Limits: injected script could not read a token but could make requests while a page is open, and a cookie session kept without a database cannot be listed or ended from the server.

| Permission | Viewer | Operator | Recovery approver | Administrator |
|---|---|---|---|---|
| View inventory, history and incidents | yes | yes | yes | yes |
| Record movements and counts | | yes | | yes |
| Preview a recovery | | yes | yes | yes |
| Approve a recovery | | | yes | yes |
| Read audit records | | | yes | yes |
| Manage members and close security alerts | | | | yes |

Every refusal looks the same to the client, whether a workspace is missing or belongs to someone else.
