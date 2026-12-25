# Deployment

The guest demo is hosted on its own. Signed-in workspaces add Auth0, a PostgreSQL database and the Java service, each on a free plan. Free plans change: read the provider's page before relying on a limit, add no payment card, and stop if one is demanded.

## Guest demo (Vercel Hobby)

Needs no server, database, sign-in provider or environment variable. Import the repository into Vercel, keep the detected settings and deploy.

Production builds send a Content-Security-Policy, HSTS, `X-Frame-Options: DENY`, `nosniff`, a referrer policy and a permissions policy.

## Signed-in workspaces

Secrets are typed into each provider's own pages. None is committed.

### 1. Auth0

| Where | Setting | Value |
|---|---|---|
| API | Signing algorithm; token profile | RS256; Auth0 |
| API | Maximum access token lifetime | 300 seconds (longer is refused) |
| API | Allow Offline Access | On |
| API | Application access | Grant user access to this application only |
| Application | Type | Regular Web Application |
| Application | Allowed Callback URLs | `<site>/auth/callback` |
| Application | Allowed Logout URLs | `<site>/app` |
| Application | Grant types | Authorization Code and Refresh Token |
| Application | Connections | Google with your own client; password databases off |

In production, use no `localhost` address (use a second application for local work) and set Google's consent screen to "In production".

### 2. PostgreSQL 17 (Neon Free)

Create the project with PostgreSQL 17. In the SQL editor, create the two roles with SQL: a role created with Neon's console has administrator rights, which the application's login must not have. Neon keeps editor statements in the project's query history.

```sql
create role rewind_runtime nologin;
create role rewind_app login password '<a long random password>'
  nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
grant rewind_runtime to rewind_app;
```

Use the direct connection (the host without `-pooler`). The first start of the service applies the migrations as the project's owner role.

### 3. Java service (Render Free)

`render.yaml` describes the service: Docker build of `backend/`, free plan, no automatic deploys. Create it from the repository and enter the values it asks for:

| Name | Value |
|---|---|
| `REWIND_DB_URL` | `jdbc:postgresql://<direct host>/<database>?sslmode=verify-full&sslfactory=org.postgresql.ssl.DefaultJavaSSLFactory` |
| `REWIND_DB_USERNAME`, `REWIND_DB_PASSWORD` | the database owner role |
| `REWIND_DB_APP_PASSWORD` | the password of `rewind_app` |
| `REWIND_AUTH_ISSUER` | `https://<tenant>/` |
| `REWIND_AUTH_AUDIENCE` | the API identifier |
| `REWIND_AUTH_AUTHORIZED_PARTIES` | the application's client id |

A free service sleeps after 15 idle minutes. The first signed-in request afterwards can take a couple of minutes. The guest demo is not affected.

### 4. Site

Add the seven values in `.env.example` to the Vercel project for the Production environment only, with `APP_BASE_URL` set to the site's address and `REWIND_API_URL` to the service's `https` address, then redeploy. Removing them turns sign-in off again.
