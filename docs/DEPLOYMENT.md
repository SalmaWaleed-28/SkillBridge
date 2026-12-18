# Deployment

## Production architecture

SkillBridge is deployed on Vercel. Static browser assets are served from `public/`; `api/index.js` forwards API requests to the shared `server.js` implementation. Production data uses Neon PostgreSQL. CV documents use the private Vercel Blob store and are accessed through authenticated server routes.

Production secrets belong in Vercel's project environment settings. Do not put them in source files, `.env.example`, deployment logs, or this document.

## Required Vercel variables

- A Neon PostgreSQL connection string in `DATABASE_URL` or the configured `SKILLBRIDGE_DATABASE_*` variable.
- `SESSION_SECRET`, with at least 32 bytes of random data.
- `BLOB_READ_WRITE_TOKEN` for the private CV store.
- `PUBLIC_ORIGIN`, set to the production HTTPS origin.
- Administrator and advisor bootstrap email/password pairs if the deployment needs to create those accounts. Set both fields in a pair or leave both empty. Use unique production credentials and store passwords as Vercel Secrets.
- SMTP settings if password-reset email is enabled. Keep the SMTP password in a Secret.

## Build and migrations

`vercel.json` runs `npm run migrate:postgres && npm run build` before publishing the `public/` output. The migration command applies schema migrations and seeds the catalog through the configured PostgreSQL connection. Ensure the deployment is linked to the intended project and database before starting a production build.

For a local or isolated PostgreSQL database, create an untracked `.env` file from `.env.example` and set its connection string, then run:

```sh
npm run migrate:postgres
```

Do not point this command at production unless that is the deliberate migration target.

## Local execution and storage

Without a PostgreSQL connection, local development uses SQLite at `DATABASE_PATH` and stores CVs under `UPLOAD_DIR`. These local files may contain account data or private documents and are excluded by `.gitignore`. Vercel functions must use Neon and private Blob storage; their temporary filesystem is not permanent storage.

## Health and verification

- Health endpoint: `GET /api/health`.
- Application integration checks: `npm run test:integration`.
- Vercel route checks: `npm run test:vercel`.
- PostgreSQL adapter checks and optional live integration: `npm run test:postgres`.

The live PostgreSQL tests require a disposable `PG_TEST_DATABASE_URL`. Never use production credentials for tests.

## Container support

The repository has a Dockerfile but does not include a Docker Compose file. A Docker Compose workflow is not supported or verified.
