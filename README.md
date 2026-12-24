# Rewind

**An undo button for warehouse stock records.**

Stock records go wrong: a removal is recorded twice, a count disagrees with the shelf, and nobody can tell what happened. Rewind finds the mistake, shows the evidence, previews a safe correction and checks the result. It never rewrites history: a fix is a new entry that compensates for the wrong one.

## Try it

The demo needs no account. It opens on a warehouse with one real problem: 86 steel rack beams removed twice, 12 seconds apart.

1. **Discover** the open incident on the Overview.
2. **Understand** it: the story, the history and the warehouse.
3. **Rewind** it: preview the correction and approve it.
4. **Verify** the result against the records.

All companies, people and stock in the demo are fictional.

## What is inside

| Area | What it does |
|---|---|
| Overview, Investigation | The open incident, what caused it and what it affected |
| Warehouse, Network | 3D and flat views of the facility and the locations |
| History, Time Machine | Every entry, and the stock as it was at any moment |
| Recovery Center | Eligibility checks, preview, approval and verification |
| Simulation Lab | Six failure scenarios in an isolated sandbox |
| Security | Alerts from fixed rules over the records |

## Engineering

- **Frontend:** Next.js, React, TypeScript, three.js. The guest demo runs entirely in the browser.
- **Backend:** Java 21 and Spring Boot on PostgreSQL 17, for signed-in workspaces: an append-only event store, gapless per-organization ordering, idempotent writes, version checks, atomic recovery and an audit log. See [ARCHITECTURE.md](ARCHITECTURE.md).
- **Security:** default-deny API, token verification on the server, role permissions, rate limits, security headers, secret and dependency scanning.
- **Tests:** frontend unit tests, and backend tests that run concurrency and failure cases against real PostgreSQL through Testcontainers. CI runs them on every push.

The public deployment is the guest demo. The backend runs locally or in a container and is not yet hosted.

## Run it

Needs Node 24.

```bash
npm ci
npm run dev
```

Open http://localhost:3001. To run the backend as well, see [backend/README.md](backend/README.md).

## Check it

```bash
npm run typecheck && npm run lint && npm test && npm run build
```

```bash
cd backend && ./mvnw verify
```

`./mvnw verify` needs Docker running; without it the PostgreSQL tests are skipped.

## Credits

Map outlines are from Natural Earth (public domain). Fonts are served through Google Fonts under their open licences.
