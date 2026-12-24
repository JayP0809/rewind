# Deployment

## Guest demo

The public demo is a static-friendly Next.js build that needs no server, database, sign-in provider or environment variable. Import the repository into Vercel (or any Next.js host), keep the detected settings and deploy.

Production builds send a Content-Security-Policy, HSTS, `X-Frame-Options: DENY`, `nosniff`, a referrer policy and a permissions policy.

## With signed-in workspaces

1. Run the backend image (`backend/Dockerfile`) with `SPRING_PROFILES_ACTIVE=hosted` against PostgreSQL 17, using a direct (not pooled) connection with `sslmode=verify-full`. The settings are listed in `backend/.env.example`.
2. Point the health check at `/actuator/health/liveness`.
3. Build the frontend with `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `NEXT_PUBLIC_REWIND_API_URL` (see `.env.example`). The publishable key is public by design; no secret key is used.
