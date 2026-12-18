# Requirements traceability

This matrix maps the 24 PM1 high-level functions to the 19 redesigned routes, server APIs, database entities, and integration coverage. Local development uses SQLite; production uses Neon PostgreSQL. The verification column describes selected automated checks, not exhaustive verification of every low-level requirement. The current suites are `npm run test:integration`, `npm run test:vercel`, and `npm run test:postgres`.

| HL / low-level requirements | Frontend screen | Backend API or service | Database entities | Verification |
| --- | --- | --- | --- | --- |
| 1 Manage Authentication (1.1–1.5) | 1, 2 | `/api/auth/register`, `/login`, `/logout`, `/reset`, `/reset/consume`; generic SMTP delivery with expiring hashed one-time token | users, sessions, password_reset_tokens | Registration, lockout and logout; local SMTP, expiry, enumeration and single-use reset checks |
| 2 Manage Access and Sessions (2.1–2.4) | 1 | `requireUser`, role gates, 30-minute idle expiry | users, sessions | Anonymous/role denied and idle expiry checks |
| 3 Manage User Profile (3.1–3.3) | 3 | `GET/PATCH /api/profile` | profiles, users | Profile persistence check; completeness rendered from saved fields |
| 4 Manage Privacy (4.1–4.3) | 3, 14 | `/api/cv DELETE`, `/api/account DELETE`; owner-scoped lookups | profiles, users and cascading records | Advisor consent isolation checks; account deletion is not covered by the current integration suite |
| 5 Manage User Skills (5.1–5.4) | 4 | `/api/skills`, `/api/skills/:id`, `/api/skills/suggest` | skills, synonyms, user_skills | Analysis uses a saved skill level; CRUD screen/API path present |
| 6 Manage CV Files (6.1–6.4) | 5 | `POST/DELETE /api/cv` | profiles, cv_documents | PDF and DOCX API fixtures, size limit, invalid request, and local backup path are checked; full browser upload/replacement/deletion QA is tracked separately |
| 7 Process CV Content (7.1–7.4) | 5 | `extractPdf`, `docxText`, catalogue/synonym matching | skills, synonyms, profiles, cv_candidates | PDF/DOCX extraction, multi-page PDF, empty/corrupt PDF fallback are checked; extraction NFR is not benchmarked |
| 8 Manage Extracted Skills (8.1–8.3) | 6 | `/api/cv/candidates`, `/api/cv/candidates/:id` | cv_candidates, user_skills | Candidate confirmation with proficiency level is checked |
| 9 Manage Career Exploration (9.1–9.3) | 7, 8 | `/api/roles`, `/api/roles/:id` | roles, role_skills, skills | Role list used during analysis test |
| 10 Select Target Role (10.1–10.3) | 7, 8 | `PUT /api/target` | targets, analyses | Target selection recalculates and persists analysis |
| 11 Analyse Skill Gap (11.1–11.4) | 9, 10 | `roleDetails` / `saveAnalysis` | user_skills, role_skills, analyses | Weighted output and user level asserted |
| 12 Calculate Readiness Score (12.1–12.3) | 9, 13 | `roleDetails` | analyses | Weighted score assertions; performance target is not benchmarked |
| 13 Display Dashboard Charts (13.1–13.3) | 9 | `/api/analysis` | analyses, roles, user_skills | Screen uses API-backed analysis; responsive CSS included |
| 14 View Skill Status Details (14.1–14.3) | 10 | `/api/analysis` | analyses | Status filtering and priority sorting are client-rendered from server result |
| 15 Generate Learning Roadmap (15.1–15.4) | 11 | `/api/roadmap` | role_skills, user_skills, activities, resources | Roadmap skills/resources/activities asserted |
| 16 Recommend Learning Resources (16.1–16.3) | 11, 19 | `/api/roadmap`, `/api/admin/resources`; syntax checks, pinned DNS/HEAD verification and safe redirects | resources, skills | Three resources per seeded skill; loopback, credential-bearing and unsafe-scheme URLs rejected; minimum three links protected |
| 17 Track Learning Progress (17.1–17.4) | 12 | `/api/activities/:id/complete`, `/api/completions/:id/undo` | activities, completions, user_skills, analyses | Completion and safe undo asserted |
| 18 View Progress History (18.1–18.3) | 12 | `GET /api/progress` | analyses, completions | History persistence and activity dates asserted |
| 19 Manage Users (19.1–19.3) | 16 | `/api/admin/users`, `/api/admin/users/:id/active` | users | Student denied admin API; administrator catalogue access checked; list/deactivate UI not individually asserted |
| 20 View Platform Activity (20.1–20.3) | 17 | `/api/admin/stats` | users, analyses, targets, roles | Admin summary route implemented, not individually asserted |
| 21 Manage Career Roles and Skills (21.1–21.4) | 18 | `/api/admin/roles`, `/api/admin/skills`, `/api/admin/role-skills` | roles, skills, synonyms, role_skills | Create role and unsafe access role checks; edit/delete not all asserted |
| 22 Manage Learning Resources (22.1–22.3) | 19 | `/api/admin/resources` | resources | `javascript:` URL rejected; create/edit/delete not all asserted |
| 23 Export PDF Report (23.1–23.3) | 13 | `GET /api/report` | analyses, roles, activities, resources | PDF content type and response checked; visual PDF review not done |
| 24 Manage Advisor Access (24.1–24.3) | 14, 15 | `/api/consent`, `/api/advisor/students`, `/api/advisor/students/:id` | consents, analyses | Grant, search, denial without consent and withdrawal asserted |

## Subsystem mapping

| Subsystem | High-level function IDs |
| --- | --- |
| SS1 Authentication and Access Control | 1–2 |
| SS2 User Profile and Privacy | 3–4 |
| SS3 Skill Profile | 5, 8 |
| SS4 CV Processing | 6–7 |
| SS5 Career Catalogue | 9–10 |
| SS6 Gap Analysis Engine | 11–12 |
| SS7 Dashboard and Visualisation | 13–14 |
| SS8 Roadmap and Recommendation | 15–16 |
| SS9 Progress Tracking | 17–18 |
| SS10 Administration and Monitoring | 19–20 |
| SS11 Content Management | 21–22 |
| SS12 Advisor Reporting | 23–24 |
