# SkillBridge

SkillBridge is a career-readiness web application for students, advisors, and administrators. Students compare their current skills with a career role, receive a weighted readiness assessment, and follow a learning roadmap. CV skill matches are suggestions for the student to review and confirm.

**Production:** [skillbridge-eta-eight.vercel.app](https://skillbridge-eta-eight.vercel.app)

## Project objectives

- Help students understand the skills expected for a target career.
- Turn skill gaps into a prioritized, actionable learning plan.
- Let students track progress and export a PDF summary.
- Support advisor access only when a student grants consent.
- Give administrators tools to manage roles, skills, and learning resources.

## Features

- Student registration and sign-in, bcrypt password hashing, idle session expiry, account lockout, and role-based access.
- Student profile, skills catalogue, target role selection, weighted readiness score, and skill-gap details.
- PDF and DOCX CV upload, text extraction, catalogue and synonym matching, and student review of suggested skills.
- Learning roadmap, progress history, activity completion, and conflict-safe undo.
- PDF readiness report.
- Advisor search and reporting limited to students with active sharing consent.
- Administrator tools for users, roles, skills, requirements, and learning resources.
- Password reset with expiring, single-use tokens. Email delivery requires working SMTP configuration.
- Responsive interface with 19 redesigned screens and a clickable screen prototype at `/#prototype`.

## Technology

- **Runtime and API:** Node.js 24+, HTTP server, Vercel Node.js Function entry point.
- **Frontend:** HTML, CSS, vanilla JavaScript, and esbuild for the browser bundle.
- **Authentication:** bcryptjs password hashes, server-side sessions, secure cookies in production, and role checks on protected APIs.
- **Local database:** SQLite using Node's built-in `node:sqlite`.
- **Production database:** Neon PostgreSQL with versioned migrations.
- **Production CV storage:** Vercel Blob using the server-side private store token. CV files are not served from the public static directory.
- **PDF reports and CV extraction:** PDF.js-based PDF reading and built-in DOCX ZIP/XML extraction.

## Architecture

```mermaid
flowchart LR
    Browser[Browser]
    Static[Vercel static frontend]
    Function[Node.js Function<br/>api/index.js → server.js]
    Neon[(Neon PostgreSQL)]
    Blob[(Private Vercel Blob)]

    Browser --> Static
    Browser --> Function
    Function --> Neon
    Function --> Blob
```

For local development, the same API uses SQLite and a local private upload directory when no PostgreSQL connection is configured. Vercel deployments require PostgreSQL, a session secret, and the private Blob token.

## Project structure

```text
api/index.js                   Vercel Function entry point
server.js                      API, authentication, business logic, reports, and file handling
public/index.html              Frontend entry point
public/app.js                  Vanilla JavaScript application
public/app.css                 Responsive styles
src/db/                        SQLite/PostgreSQL adapters and migration helpers
migrations/                    SQLite and PostgreSQL schema migrations
scripts/                       Migration, import, and local backup utilities
tests/                         Integration, Vercel routing, and PostgreSQL checks
docs/                          Implementation, deployment, and requirements notes
```

Generated bundles, local databases, uploaded CVs, secrets, and backups are excluded from Git.

## Database

Local development uses SQLite at `data/skillbridge.sqlite` by default. PostgreSQL is selected when `DATABASE_URL` or a supported `SKILLBRIDGE_DATABASE_*` connection variable is set. Production uses Neon PostgreSQL and applies PostgreSQL migrations during the Vercel build. The schema stores accounts, sessions, profiles, skills, roles, analyses, roadmap progress, consent, CV metadata, and password-reset token hashes.

Do not point tests or local migrations at a production database. The PostgreSQL integration suite accepts a disposable test database through `PG_TEST_DATABASE_URL`.

## Requirements

- Node.js 24 or newer (the repository includes `.nvmrc`).
- npm.
- A supported browser for the frontend.

## Install and run locally

```sh
nvm install
nvm use
npm ci
cp .env.example .env
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Without a database URL, the app creates a local SQLite database. Local CV files are stored under `private_uploads/` by default. Set both bootstrap email and password variables if you need local administrator or advisor accounts; registration itself always creates a student account.

The app uses a development-only session secret when `SESSION_SECRET` is empty. Set a unique random value for any shared or production deployment. Do not commit `.env` files.

## Environment variables

Copy `.env.example` for local development. Values in that file are placeholders or local defaults only.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string; leave empty to use local SQLite. |
| `SKILLBRIDGE_DATABASE_DATABASE_URL` | Optional Vercel Neon connection variable. |
| `DATABASE_PATH` | Local SQLite file path. |
| `UPLOAD_DIR` | Local private CV directory. |
| `SESSION_SECRET` | Random secret of at least 32 bytes in Vercel. |
| `BLOB_READ_WRITE_TOKEN` | Server-side Vercel Blob token for private CV storage. |
| `PUBLIC_ORIGIN` | Public application origin; HTTPS is required in production. |
| `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD` | Optional one-time initial Administrator account. Set both or leave both empty. |
| `BOOTSTRAP_ADVISOR_EMAIL`, `BOOTSTRAP_ADVISOR_PASSWORD` | Optional one-time initial Advisor account. Set both or leave both empty. |
| `PG_POOL_MAX`, `PGSSLMODE` | PostgreSQL pool size and SSL behavior. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_SECURE`, `SMTP_STARTTLS`, `SMTP_FROM` | Optional password-reset mail settings. Keep credentials in the hosting provider's secret settings. |

Never put production credentials, real user data, CVs, or database files in this repository.

## Database migrations

Local SQLite migrations run when the server starts. To apply PostgreSQL migrations to a deliberately selected non-production database, configure its connection locally and run:

```sh
npm run migrate:postgres
```

Vercel's configured build command applies PostgreSQL migrations and builds the frontend. Review the target database and migration plan before running a production deployment.

## Tests

```sh
npm run test:integration
npm run test:vercel
npm run test:postgres
```

The PostgreSQL suite runs its adapter checks locally and skips live database integration unless a disposable `PG_TEST_DATABASE_URL` is provided. Never use production credentials for tests.

## Deployment

The live application is hosted on Vercel, with Neon PostgreSQL and private Vercel Blob storage. Production values are configured in Vercel's environment-variable settings and are not included in this repository. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for the deployment outline.

There is no Docker Compose configuration. The repository includes a Dockerfile, but Docker Compose workflows are not provided or verified.

## Screenshots

No publication-ready screenshots are currently stored in the repository. The app's 19-screen prototype can be opened at `/#prototype`.

## Team

**Team Nexora — Alamein International University**

| Member | Project role |
| --- | --- |
| Salma Waleed Moustafa | Scrum Master and Backend Developer |
| Rahma Ahmed Ibrahim | Frontend Developer |
| Radwa Sabry Saber | Full-stack Developer |
| Khaled Mohamed Ahmed | Product Owner and Frontend Developer |
| Ahmed Hany Hammed | Backend Developer |
| Adham Mohamed Waheed | QA, Documentation and Developer |

The roles above reflect the team's stated responsibilities; this README does not assign additional individual contributions.
