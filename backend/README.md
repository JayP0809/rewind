# Rewind backend

Java 21, Spring Boot, PostgreSQL 17, Flyway. The design is in [ARCHITECTURE.md](../ARCHITECTURE.md).

## Run locally

Needs JDK 21 and Docker. From `backend/`:

```bash
cp .env.example .env               # set REWIND_DB_PASSWORD to any local value
docker compose up -d db
./scripts/dev-db-roles.sh          # once: creates the least-privilege runtime login
set -a; source .env; set +a
SPRING_PROFILES_ACTIVE=local ./mvnw spring-boot:run
```

Add the `dev-seed` profile to load the fictional demo data. Or run both as containers with `docker compose --profile app up -d --build`.

- Health: http://localhost:8080/actuator/health
- API reference (`local` profile): http://localhost:8080/swagger-ui.html

## Test

```bash
./mvnw verify
```

Database tests use real PostgreSQL through Testcontainers and are skipped when Docker is not running.

## Layout

| Package | Responsibility |
|---|---|
| `api` | REST controllers, strict request and response types |
| `access` | Accounts, membership, roles and permissions |
| `organization`, `catalog` | Workspaces, facilities, zones, products |
| `ledger`, `history` | Append-only events, current stock, reconstruction |
| `inventory`, `recovery` | Version-checked changes, duplicate recovery |
| `operation` | Trusted actors, idempotency, audit, typed failures |
| `evidence`, `incident`, `monitoring` | Counts, incidents, security alerts |
| `platform` | Security, limits, errors, configuration |

## Sign-in

Off by default. To turn it on, set the `REWIND_AUTH_*` values in `.env.example` from an Auth0 API and application: the issuer (ending in `/`), the API identifier and the application's client id. An incomplete or unsafe set stops the application from starting. The required Auth0 settings are in [DEPLOYMENT.md](../DEPLOYMENT.md).
