# Implementation overview

SkillBridge is a single-page browser application backed by a Node.js API. Its frontend uses HTML, CSS, and vanilla JavaScript. `api/index.js` is the Vercel Node.js Function entry point and forwards requests to `server.js`, which contains the shared API, authentication, application services, PDF reporting, and CV processing.

## Data and storage

- Local development uses SQLite through Node's built-in `node:sqlite` module.
- Production uses PostgreSQL through the `pg` driver, with Neon as the hosted provider.
- Database schemas are versioned under `migrations/` and `migrations/postgres/`.
- Local CV uploads are stored under `UPLOAD_DIR`; production CV files use private Vercel Blob storage.
- Vercel's temporary filesystem is not used as permanent storage.

## Access and privacy

Passwords are hashed with bcryptjs. Sessions use opaque tokens stored as hashes, are carried in HttpOnly cookies, and expire after 30 minutes of inactivity. Login failures trigger account lockout. Registration assigns the Student role; Administrator and Advisor access is assigned through controlled account setup. Protected API routes enforce role checks. Advisor access to student data depends on current student consent.

Password-reset links contain random, expiring, single-use tokens. The database stores token hashes. Email delivery requires SMTP configuration and the sender does not reveal whether a requested account exists.

## Career readiness workflow

Students select a career role and maintain skill proficiency levels. The server compares these values with the role's required skill levels and weights, saves an analysis, and provides the dashboard, gap list, roadmap, progress view, and PDF report from the same application data. Completing a roadmap activity records progress and can update a skill; undo checks for later changes before restoring an earlier level.

## CV workflow

The application accepts PDF and DOCX CVs within a 5 MB limit, validates file signatures and extensions, extracts text, and matches terms to the catalogue and synonyms. Matches remain suggestions until the student reviews them and assigns a proficiency level. CV documents are private and owner-scoped.

## Verification

The repository has integration tests for application APIs, persistence, role gates, password reset using a local SMTP mock, PDF/DOCX extraction, reporting, and Vercel routing. `npm run test:postgres` also checks PostgreSQL adapter behavior; the live database portion runs only when a disposable test connection is configured. See the README for current test commands and environment setup.
