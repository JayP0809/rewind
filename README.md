<div align="center">

<p align="center">
<picture>
<source media="(min-width: 641px) and (prefers-color-scheme: dark)" srcset="docs/readme/hero-dark.svg">
<source media="(prefers-color-scheme: dark)" srcset="docs/readme/hero-dark-small.svg">
<source media="(max-width: 640px)" srcset="docs/readme/hero-light-small.svg">
<img src="docs/readme/hero-light.svg" alt="Rewind. Find the mistake. Rewind it.">
</picture>
</p>

**Rewind is the undo button for warehouse stock records.**<br>
It finds the wrong entry and fixes it without losing anything that happened since.

<a href="https://tryrewind.vercel.app"><img src="docs/readme/try-demo.svg" alt="Try the live demo" height="54"></a>

</div>

## 441 beams on the shelf. 355 in the system. What happened?

A scanner sent the same removal of 86 damaged beams twice, 12 seconds apart. Minutes later, 40 beams were sold to a customer. So the system is missing 86 beams that are still sitting on the shelf.

<p align="center">
<a href="https://tryrewind.vercel.app/app/investigation?incident=INC-4471&mode=investigate"><picture>
<source media="(min-width: 641px) and (prefers-color-scheme: dark)" srcset="docs/readme/incident-dark.svg">
<source media="(prefers-color-scheme: dark)" srcset="docs/readme/incident-dark-small.svg">
<source media="(max-width: 640px)" srcset="docs/readme/incident-light-small.svg">
<img src="docs/readme/incident-light.svg" alt="Stock falls from 567 to 481 when 86 damaged beams are removed. The same removal is recorded again, so the system drops to 395, then to 355 after a sale of 40, while the shelf holds 441. One correcting entry of plus 86 brings the system back to 441.">
</picture></a>
</p>

Going back to before the mistake would erase the sale too. **Rewind adds one correcting entry instead.** The stock is right again, and the mistake, the sale and the fix all stay on record.

## 👉 Fix it yourself

The demo opens on this mistake. Your changes stay in your browser, so try anything.

1. **Discover** the mismatch on the [Overview](https://tryrewind.vercel.app/app).
2. **Understand** [what happened](https://tryrewind.vercel.app/app/investigation?incident=INC-4471&mode=investigate), as a short story or a map of everything the mistake touched.
3. **Rewind** it: [preview the fix](https://tryrewind.vercel.app/app/recovery?incident=INC-4471), then approve it.
4. **Verify** that the stock matches the shelf, with every entry still in the [history](https://tryrewind.vercel.app/app/transactions?incident=INC-4471).

## ✨ What you can explore

<table>
<tr><td>🏗️&nbsp;<b><a href="https://tryrewind.vercel.app/app/world">3D&nbsp;warehouse</a></b></td><td>Circle the building, stand between the racks, and select one to see its stock.</td></tr>
<tr><td>🕰️&nbsp;<b><a href="https://tryrewind.vercel.app/app/time-machine">Time&nbsp;Machine</a></b></td><td>See the stock as it was at any moment and compare it with today.</td></tr>
<tr><td>🗺️&nbsp;<b><a href="https://tryrewind.vercel.app/app/network">Network</a></b></td><td>Follow goods moving between four warehouses.</td></tr>
<tr><td>🧪&nbsp;<b><a href="https://tryrewind.vercel.app/app/simulation">Simulation&nbsp;Lab</a></b></td><td>Cause six kinds of failure in a safe sandbox and watch what happens.</td></tr>
<tr><td>🔐&nbsp;<b>Private&nbsp;workspace</b></td><td>Sign in with Google to record stock, count shelves and fix mistakes in records that are saved for you.</td></tr>
</table>

Everything except the private workspace works without an account. The first visit to a workspace can take a minute or two while the server starts.

## ⚙️ Engineering highlights

- **[Append-only history](backend/src/main/resources/db/migration/V3__inventory_event_store.sql).** Entries are never edited or deleted. Database permissions and triggers both enforce it.
- **[All-or-nothing recovery](backend/src/main/java/dev/rewind/recovery/RecoveryService.java).** A fix is a new entry that exactly cancels the mistake. It is saved with its audit record, or not at all.
- **[Idempotent requests](backend/src/main/java/dev/rewind/operation/IdempotencyStore.java).** If a connection drops and a request is sent again, it still counts once.
- **[Safe concurrency](backend/src/test/java/dev/rewind/concurrency/ConcurrentOperationsTest.java).** Two people can approve the same fix at the same moment, and only one correction is made.
- **[Workspace isolation](backend/src/main/java/dev/rewind/access/MembershipGuard.java).** The Java service checks identity and membership on every workspace request. The browser never holds an access token.
- **[Two engines, one answer](backend/src/test/java/dev/rewind/contract/LedgerContractTest.java).** The demo runs in TypeScript and the service in Java. A contract test makes sure they agree on the same history.

## 🧭 How it fits together

<p align="center">
<a href="ARCHITECTURE.md"><picture>
<source media="(min-width: 641px) and (prefers-color-scheme: dark)" srcset="docs/readme/architecture-dark.svg">
<source media="(prefers-color-scheme: dark)" srcset="docs/readme/architecture-dark-small.svg">
<source media="(max-width: 640px)" srcset="docs/readme/architecture-light-small.svg">
<img src="docs/readme/architecture-light.svg" alt="The guest demo runs entirely in the browser on fictional data. A private workspace goes from the browser to the Next.js website, then the Java service, then PostgreSQL. Auth0 handles Google sign-in for the website, and the Java service verifies it.">
</picture></a>
</p>

<table>
<tr><td><b>Frontend</b></td><td>Next.js, React, TypeScript, Three.js</td></tr>
<tr><td><b>Backend</b></td><td>Java 21, Spring Boot</td></tr>
<tr><td><b>Database</b></td><td>PostgreSQL 17, Flyway</td></tr>
<tr><td><b>Sign-in</b></td><td>Auth0 with Google</td></tr>
<tr><td><b>Testing</b></td><td>JUnit, Testcontainers, GitHub Actions</td></tr>
<tr><td><b>Hosting</b></td><td>Vercel, Render, Neon</td></tr>
</table>

More detail: [architecture](ARCHITECTURE.md) · [deployment](DEPLOYMENT.md)

## 💻 Run it locally

The demo needs only [Node.js 24](https://nodejs.org).

```bash
git clone https://github.com/JayP0809/rewind.git
cd rewind
npm ci
npm run dev
```

Then open <http://localhost:3001>.

<details>
<summary><b>Run the private workspace</b></summary>

<br>

You need Java 21, Docker, and an Auth0 application with Google sign-in.

1. Start the database and the Java service with the [backend guide](backend/README.md).
2. Copy `.env.example` to `.env.local` and fill in its seven values.
3. Restart `npm run dev`.

</details>

<details>
<summary><b>Run the tests</b></summary>

<br>

```bash
npm run typecheck && npm run lint && npm test && npm run build
```

The backend tests need Docker running.

```bash
cd backend && ./mvnw verify
```

Both also run in [CI](https://github.com/JayP0809/rewind/actions/workflows/ci.yml).

</details>

<br>

<div align="center">
<sub>Demo data is fictional. Map outlines from <a href="https://www.naturalearthdata.com">Natural Earth</a>, typefaces from Google Fonts.</sub>
</div>
