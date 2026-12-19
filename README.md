# KnowledgeOS

KnowledgeOS is an enterprise AI knowledge management platform. Users upload documents, the backend parses/chunks/embeds them into PostgreSQL with pgvector, and users ask natural-language questions over the indexed corpus. Answers are streamed over SSE with citations, and conversation history is persisted.

> **Status: active development (M4.5), not production-ready.**
>
> The core authentication, organization, document, ingestion, RAG, and chat code exists, but the current build has critical blockers in the document upload/ingestion/delete flow, SSE CORS, organization switching, migrations, and seeding. See [Current Milestone Status](#current-milestone-status) and [Known Limitations and Pending Work](#known-limitations-and-pending-work). Do not deploy this as-is.

## What It Does

- Register/login/logout with a short-lived JWT access token and an opaque, rotating refresh token stored server-side and sent as an HttpOnly cookie.
- Create/list organizations and memberships with owner/admin/member roles (the full schema also defines `viewer` and membership `status`, but the migration path and application do not use them).
- Upload documents directly to S3 via a presigned URL, track processing status, list/filter/paginate documents, and retrieve presigned download URLs.
- Parse PDF/TXT/MD/DOCX/HTML, chunk text, generate embeddings, store vectors, and mark documents indexed/errored through a BullMQ worker.
- Retrieve top-k chunks with pgvector cosine similarity, build a context window, generate a cited answer with OpenAI, stream it over SSE, and persist the conversation/messages/sources.
- List/create/rename/delete conversations and page through messages.

## Technology Stack (Verified)

| Layer | Actual stack |
|---|---|
| Frontend | Next.js 14.2.15 App Router, React 18.3.1, JavaScript/JSX (no TypeScript), Tailwind CSS 3.4, custom shadcn-style UI components (not shadcn CLI/registry), Framer Motion, Axios |
| Backend | Node.js 20+ (CommonJS), Express 4.19, `pg`/PostgreSQL, pgvector, OpenAI SDK, AWS SDK v3 (S3 presigned URLs), BullMQ + ioredis/Redis, pdf-parse, mammoth, cheerio, bcryptjs, jsonwebtoken, Zod |
| Database | PostgreSQL 16+ with pgvector. The local live check used PostgreSQL 19.0 and pgvector 1.0.0 |
| Jobs | BullMQ `document-ingestion` queue backed by Redis |
| Tooling | npm workspaces (root), Jest 30, Node's built-in test runner for migration tests, ESLint 8, Next lint. No TypeScript, pnpm, Turborepo, Swagger/OpenAPI, or Playwright |

The root `package.json` defines npm workspaces for `frontend` and `backend`. There is no `apps/`, `packages/`, `pnpm-workspace.yaml`, `turbo.json`, or `swagger.js`; the `docs/` folder describes a planned pnpm/apps/packages structure that is not the current layout.

## Architecture

```text
Browser/Next.js (port 3000)
  |  fetch/JSON (Authorization Bearer access token)
  |  SSE (POST /api/chat/stream)
  v
Express API (port 4000, /api)
  |-- auth, organizations, documents, conversations, chat routes
  |-- services: auth, token/password, documents, ingestion, embeddings,
  |            retrieval, context, chat, conversations
  |-- models: PostgreSQL queries
  |-- middleware: JWT auth, internal service token, validation, rate limit, errors
  |-- jobs: BullMQ ingestion producer/worker
  |
  +--> PostgreSQL + pgvector (metadata, documents, chunks, conversations, messages, refresh tokens)
  +--> AWS S3 (document bytes; presigned PUT/GET URLs)
  +--> Redis (BullMQ)
  +--> OpenAI (embeddings + chat completion/streaming)
```

- **Access token:** JWT signed with `JWT_ACCESS_SECRET`, default 15 minutes, held in frontend memory (`window.knowledgeosToken`), never localStorage. It contains `sub`, `email`, `orgId`, `role`, `orgName`, `orgSlug`.
- **Refresh token:** 64-byte random opaque string stored in `refresh_tokens` with expiry; sent as an HttpOnly cookie (`refreshToken`, `SameSite=Strict`, Secure in production). `/auth/refresh` rotates it and issues a new access token. Logout revokes the current refresh token. There is no access-token denylist or jti revocation.
- **Organizations:** the JWT carries one active `orgId`; login/refresh select the user's first organization (`orgs[0]`). There is no server-side active-org session, and the switch endpoint does not reissue a token, so the frontend cannot actually switch organizations.
- **Authorization:** `authenticate` verifies the JWT and attaches the token's org/role. `requireRole`/`requireMembership` exist for some organization routes, but document and chat routes rely on the token's org without a fresh membership check. A stale token can therefore retain access until expiry after a membership/role change.
- **Rate limiting:** in-memory, per-process, per-IP. Auth routes (`/auth/register`, `/auth/login`, `/auth/refresh`) share one limiter: 5 requests per 15 minutes, counting every request (successes, failures, refreshes, registrations, invalid payloads). Chat streaming has a separate 30 requests/minute per-IP limiter. There is no general API limiter. Restarting the API clears all counters.
- **Document pipeline:** upload metadata row -> presigned S3 PUT -> `/documents/processing` -> BullMQ job -> worker downloads/parses/chunks/embeds/stores chunks -> `indexed` or `error`. The worker retries transient failures with exponential backoff and marks permanent failures as `error`.
- **RAG:** embed the question, query `document_chunks` with cosine distance filtered to the user's organization and `status='indexed'` non-deleted documents, take top-k (default 5), assemble a context window (default max 4,000 tokens), generate a streamed answer, sanitize/validate citations, and persist the user/assistant messages plus a `sources` JSON array on the assistant message (there is no `message_sources` table).
- **Conversations:** user/org-scoped lists with keyset pagination, create/get/rename/delete, and message pagination by `(created_at, id)`.

## Repository Layout

```text
knowledgeOS/
  frontend/                 Next.js App Router app
    src/app/                pages: /, /login, /register, /dashboard, /org-select, /org-create, /org/[orgSlug]/chat, /org/[orgSlug]/documents
    src/components/ui/      button, input, card, badge, document-card, upload-dropzone
    src/components/chat/    conversation-sidebar, chat-thread
    src/lib/                api, auth, chat-api, stream-client, merge-conversations, utils
    src/hooks/              use-chat-thread
    src/middleware.js       cookie-based route protection (matcher gap)
    tests/                  stream-client and merge-conversations tests
    package.json, next.config.js, tailwind.config.js, eslint.config.js, jsconfig.json
  backend/
    src/server.js, app.js   Express entrypoint
    src/routes/             auth, organizations, documents, chat, conversations, health
    src/controllers/        auth, organization, document, chat, conversation
    src/services/           auth, token, password, document, documentParser, textChunker,
                           embeddingService, retrievalService, contextBuilder, chatService,
                           conversationService, documentChunkStorage, openaiClient
    src/models/             user, organization, document, conversation, refreshToken
    src/middleware/         auth, rbac, validation, errorHandler, rateLimiter,
                           internalServiceAuth, requestId
    src/jobs/               documentIngestionProducer, documentIngestionWorker
    src/config/             env, db, redis
    src/lib/                logger, queue, redis
    test/                   Jest suites and fakeDb helper
    .env (gitignored)       local backend configuration
  database/
    schema.sql              full reference schema (includes audit_logs, invitations,
                            organization_members.status/viewer, triggers)
    migrations/             001-009 + run-migrations.js/run-migrations.test.js/run-migrations.integration.test.js
  docs/                     design/roadmap docs (draft/outdated relative to code)
  scripts/seed.js           placeholder only (does not seed data)
  .env.example              environment template (backend/.env and frontend env)
  package.json              npm workspaces/scripts
```

`frontend/node_modules`, `backend/node_modules`, `node_modules`, `frontend/.next`, and `.env` files are local/ignored. The backend `.env` is gitignored; the root `.env.example` is the template.

## Current Milestone Status

| Milestone | Status | Notes |
|---|---|---|
| M0 Foundation | Partial | Repo/config/ESLint/build exist. No CI, Turborepo, shared packages, Swagger, or real seed script. |
| M1 Auth & Organizations | Partial | Register/login/refresh/logout/me, org create/list/switch endpoint/members exist. Org switching is not functional for the client; invitations, email verification, password reset, member-management UI, and org settings are not implemented. `schema.sql` includes `status`/`viewer`, `audit_logs`, and `invitations`, but the local `knowledgeos` DB still needs `009`. |
| M2 Document Management | Partial | Document CRUD, presigned upload/download, reprocess, filters, and pagination endpoints exist. C-01 presign-before-insert/persisted S3 key, C-02 SSE PUT compatibility, and C-04 transactional ownership-scoped delete are implemented and tested; live upload/processing/delete E2E is not exercised. The UI has a DTO/field-name mismatch and pagination reset bug. |
| M3 Ingestion/pgvector | Partial | Parser, chunker, embedding, chunk storage, worker, retries, and HNSW index exist. C-03 internal ingestion routes/owner triggers and frontend trigger helper are implemented and tested; live end-to-end upload->index and worker/Redis behavior are not verified. Seed data is absent. |
| M4 RAG Chat | Partial | Retrieval, context builder, citation sanitizer, SSE streaming, conversation persistence, and the chat UI/hook exist. C-05 removes the wildcard/credential SSE CORS override and fixes completed-stream disconnect handling; live OpenAI/pgvector chat and stream interruption behavior are not verified. No RAG evaluation/seed E2E is present. |
| M4.4 Conversation Persistence | Implemented in part | `conversationService.persistTurn` uses a transaction; backend suites include 11 chat-persistence tests using a fake DB. Live PostgreSQL transactional behavior is not proven by those tests. |
| M4.5 Chat UI/Streaming | Implemented in part | `use-chat-thread`, SSE client, conversation sidebar/thread, and pages exist. There is a retry-attempt ID bug and a shared rate-limit false-positive risk; the frontend build passes. |
| M4.5 Audit Remediation | In progress | C-01–C-05 fixes implemented and verified with focused/full suites. C-06 adds `009_reconcile_schema.sql`, schema parity with `schema.sql`, and migration integration tests. Existing databases still need `009`; M4.5 remains not production-ready. |
| M5 Dashboard/Audit/Polish | Not started | Dashboard is minimal with non-functional quick actions. No audit-log writes/endpoints, no Playwright/E2E, no seed/eval, no final polish/security review. |

## Setup

### Prerequisites

- Node.js 20+ (the local check used Node 26.15.0; the package engines say `>=20`).
- PostgreSQL 16+ with the `vector` extension (local check: PostgreSQL 19.0, pgvector 1.0.0).
- Redis reachable by BullMQ (default `redis://localhost:6379`).
- An AWS S3 bucket and credentials for document storage.
- An OpenAI API key for embeddings/chat.

### Install

From the repository root:

```bash
npm install
```

This uses npm workspaces (`frontend`, `backend`) and hoists dependencies to the root `node_modules`.

### Configuration

Copy `.env.example` to `backend/.env` (the backend and migration runner load `backend/.env`) and fill in values. Do not commit real secrets; `.env` is gitignored. The frontend reads `NEXT_PUBLIC_*` variables from `frontend/.env*` or the process environment; the root `.env.example` is not automatically loaded by Next.js.

Important backend variables: `NODE_ENV`, `PORT`, `DATABASE_URL`, `REDIS_URL`, `JWT_ACCESS_SECRET`, `JWT_ACCESS_TTL`, `JWT_REFRESH_TTL`, `BCRYPT_SALT_ROUNDS`, `OPENAI_API_KEY`, `OPENAI_CHAT_MODEL`, `OPENAI_EMBEDDING_MODEL`, `EMBEDDING_DIMENSIONS`, `CHUNK_SIZE_TOKENS`, `CHUNK_OVERLAP_TOKENS`, `RAG_TOP_K`, AWS region/credentials/bucket, presigned URL expiry values, `FRONTEND_URL`, `INTERNAL_SERVICE_TOKEN`, and optional BullMQ concurrency/attempts. `JWT_REFRESH_SECRET`, `API_URL`, and `NEXT_PUBLIC_APP_NAME` are present in the template but are not used by the current code; `RAG_MAX_CONTEXT_TOKENS` is read directly with a default of 4,000 but is not in `env.js` or the template.

**Frontend API base URL caveat:** `frontend/src/lib/api.js` uses `NEXT_PUBLIC_API_URL` directly as the axios baseURL and defaults to `http://localhost:4000/api`. `frontend/src/lib/stream-client.js` treats `NEXT_PUBLIC_API_URL` as an origin and appends `/api`, defaulting to `http://localhost:4000`. The template value `http://localhost:4000` is correct for `stream-client` but makes `api.js` calls miss `/api`. Leave `NEXT_PUBLIC_API_URL` unset (both defaults then work), or set it to `http://localhost:4000/api` and change `stream-client` to use it directly. This inconsistency is a known pending fix.

### Database and Migrations

Create the database and ensure the `vector` extension is available. `backend/src/config/db.js` runs `CREATE EXTENSION IF NOT EXISTS vector` on new connections, which requires sufficient privileges.

From the repository root:

```bash
npm run db:migrate
```

This runs `database/migrations/run-migrations.js`, which loads `backend/.env` and applies `001_initial_schema.sql` through `009_reconcile_schema.sql`. Migration `001` is a placeholder that references `database/schema.sql`; the runner does **not** execute `schema.sql`. Migration `009` reconciles the migration-created schema with the reference: it adds `organization_members.status`/`joined_at`, allows the `viewer` role, creates `invitations` and `audit_logs` with indexes, adds organization role/status indexes, and recreates the `set_updated_at()` triggers. A fresh runner database now matches `schema.sql` catalog-for-catalog (verified in isolated databases, excluding `schema_migrations`). The local `knowledgeos` database still has only `001`–`008` and needs `009`; migration tests used isolated databases and did not modify it.

### Run

Terminal 1 (API):

```bash
npm run dev:backend
# or: npm run start --workspace=backend
```

Terminal 2 (ingestion worker; requires Redis):

```bash
npm run start:worker --workspace=backend
```

Terminal 3 (frontend):

```bash
npm run dev:frontend
```

- Frontend: http://localhost:3000
- API: http://localhost:4000
- Health: http://localhost:4000/api/health or http://localhost:4000/health (the root `/` returns 404)
- API base used by the frontend: `http://localhost:4000/api` (subject to the `NEXT_PUBLIC_API_URL` caveat above)

### Build, Lint, and Test

Frontend build (verified: 9/9 routes):

```bash
npm run build:frontend
```

The root `npm run build` runs the frontend build only; the backend is plain JavaScript with no compilation/build step. `npm run verify` runs the frontend build, frontend + backend lint, and the backend test suite as full project validation.

Backend lint (verified: 0 errors, 24 warnings):

```bash
npm run lint --workspace=backend
```

Frontend lint uses the supported ESLint CLI and the existing flat config:

```bash
npm run lint --workspace=frontend
# equivalent: cd frontend && npx eslint src test tests --config eslint.config.js
```

The root `npm run lint` runs frontend and backend lint. Backend warnings remain visible; there are 0 errors. `next lint` is not used because it prompts interactively under the installed Next.js 14.2.15/ESLint 8.57.1 setup.

The `next.config.js` also emits an invalid top-level `serverActions` warning; it is not a valid Next 14.2.15 option at that location. It does not fail the build.

Backend tests (verified: 390 tests, 17 suites, passing):

```bash
npm test --workspace=backend
```

These use a fake in-memory DB for conversations/messages and mocked external services. They do not prove live PostgreSQL/pgvector, Redis, S3, or OpenAI behavior.

Migration runner tests (verified: 7/7 unit and 5/5 integration, using Node's test runner):

```bash
node --test database/migrations/run-migrations.test.js
node --test database/migrations/run-migrations.integration.test.js
```

The unit tests cover path/list behavior. The integration tests apply migrations to isolated databases and cover fresh `001`–`009`, rerun/no-reapply, pre-`009` data preservation/default status, `009` idempotence, constraints/triggers, and catalog parity with `schema.sql`. Integration requires `DATABASE_URL` and a PostgreSQL user that can create databases; it skips otherwise.

Frontend tests (verified: 7 tests, passing; there is no `test` script in `frontend/package.json`):

```bash
cd frontend
node --test tests/stream-client.test.js tests/merge-conversations.test.js
```

No Playwright/E2E, live integration, document ingestion, retrieval/chat SSE, rate-limit, or seed/eval suites are configured.

## API Overview

Base path: `/api` (the frontend). The same router is also mounted at `/api/v1`, so both prefixes work, but the frontend and most documentation/tests use `/api`. The root `/` returns 404; `/api/health` and `/health` are available. There is no Swagger/OpenAPI UI.

Success envelopes are `{ "data": ..., "meta": { "requestId": ... } }`; collections include `meta.pagination.cursor` and `meta.pagination.hasMore`; errors are `{ "error": { "code", "message", "details"? } }`.

| Area | Endpoints | Notes |
|---|---|---|
| Auth | `POST /api/auth/register`, `/login`, `/refresh`, `/logout`; `GET /api/auth/me` | Refresh cookie is HttpOnly; registration sets the cookie path `/api/auth/refresh` while login/refresh/logout use `/`. Rate limited 5/15 min per IP, shared across all three. |
| Organizations | `POST /api/organizations`, `GET /api/organizations`, `GET /api/organizations/:id/switch`, `GET /api/organizations/:id/members` | Any authenticated user can create/list. Switch does not reissue a token or persist an active org. No update/delete organization, invitation, role-change, or member-removal endpoints are implemented. |
| Documents | `POST /api/documents`, `GET /api/documents`, `GET/PATCH/DELETE /api/documents/:id`, `GET /api/documents/:id/download-url`, `POST /api/documents/:id/reprocess` | Metadata CRUD/download/reprocess exist. Internal `POST /api/documents/processing`, `/indexed`, `/error` are mounted before global auth and use the internal service token (C-03); upload presign/SSE and transactional delete are fixed (C-01/C-02/C-04). |
| Conversations | `POST /api/conversations`, `GET /api/conversations`, `GET/PATCH/DELETE /api/conversations/:id`, `GET /api/conversations/:id/messages` | User/org-scoped; keyset pagination. No `/api/messages` or `/api/messages/:id/sources` routes. |
| Chat | `POST /api/chat/stream` (SSE; `question`, optional `conversationId`, optional `topK` 1-20) | Not `GET /api/v1/rag/chat/stream`; no non-streaming `/messages` route. The controller no longer overrides CORS with wildcard+credentials; the exact-origin CORS middleware applies (C-05). |

Rate limiting: auth 5 requests/15 min per IP (shared by register/login/refresh, counts all requests); chat 30 requests/min per IP. There is no general API limiter. Responses include `X-RateLimit-*` on allowed requests and `Retry-After` on 429.

## Testing

- Backend: `npm test --workspace=backend` -> 390 tests / 17 suites passing. Coverage is concentrated on auth middleware/token payload, conversation/message persistence with a fake DB, chat persistence, and service/route logic with mocks. `test/helpers/fakeDb.js` explicitly states it is a test double, not PostgreSQL.
- Migration runner: `node --test database/migrations/run-migrations.test.js` -> 7/7 passing (path/list). `node --test database/migrations/run-migrations.integration.test.js` -> 5/5 passing when `DATABASE_URL` is available and the PostgreSQL user can create databases; it uses isolated databases and skips otherwise. Coverage includes fresh `001`–`009`, rerun/no-reapply, pre-`009` data preservation with default `status='active'`, `009` idempotence, membership constraints/triggers, and catalog parity with `schema.sql`. An additional check applied `009` to an isolated clone of the local `001`–`008` database and confirmed the existing membership remained with `status='active'`; the clone was dropped.
- Frontend: `node --test tests/stream-client.test.js tests/merge-conversations.test.js` -> 7 passing (SSE parser and conversation merge; no frontend test script).
- Build: `npm run build` -> frontend build, 9/9 routes. `npm run verify` -> build + frontend/backend lint + backend tests (390/17 passing). The backend has no compilation/build step, so root build is frontend-only and `verify` includes backend validation/tests.
- Lint: root `npm run lint` -> frontend ESLint CLI (`eslint src test tests --config eslint.config.js`) + backend `eslint src`; exit 0 with 0 errors and 24 visible backend warnings. `next lint` is no longer used.
- Live read-only database check (no writes): PostgreSQL 19.0, pgvector 1.0.0, `vector(1536)`, HNSW index present, 8 migrations recorded, no `audit_logs`/`invitations`, no triggers, `organization_members` lacks `status`/`viewer`, 1 user/1 organization/1 membership, 0 documents/chunks/conversations/messages. `009` is ready but was not applied to this database; migration tests used isolated databases.
- Not covered: E2E/Playwright, live PostgreSQL/pgvector writes, Redis/BullMQ, S3, OpenAI, document ingestion/retrieval/chat SSE, rate-limit behavior, register cookie path, real middleware import, seed data, and RAG evaluations.

## Known Limitations and Pending Work

### Critical blockers and recent fixes

1. **Document upload registration is fixed (C-01):** `registerDocumentUpload` now presigns S3 before inserting the document and persists `s3_key`/`s3_bucket`; optional `data.id` is supported. Uploads no longer fail on the previous insert-order/NOT NULL defect.
2. **S3 upload method mismatch is fixed (C-02):** the backend signs a `PutObject` presigned URL with `AES256`; the frontend `upload-to-s3.mjs` performs an XHR PUT with the requested `Content-Type` and SSE header.
3. **Internal ingestion routes are fixed (C-03):** internal `/processing`, `/indexed`, and `/error` routes are mounted before global user auth and use `authenticateInternalService`; owner/admin/member ingestion triggers and the frontend helper exist.
4. **Document delete is fixed (C-04):** `deleteDocument` is transactional, ownership-scoped, soft-deletes the document, deletes chunks, and commits before best-effort S3 deletion; the route uses the exported ownership service and returns 403 for viewers/non-members.
5. **SSE CORS is fixed (C-05):** the chat controller no longer sets wildcard `Access-Control-Allow-Origin` with credentials; the exact-origin CORS callback applies and completed streams are not misclassified as disconnected.
6. **Organization switching is not functional:** login/refresh always select the first organization; `/api/organizations/:id/switch` does not reissue a token or persist an active org; the org-select page uses `me()` (current org only) and navigates to a nonexistent `/org/[slug]/dashboard`; the root page calls `/api/api/organizations` (double prefix) and falls back; org-create navigates to a nonexistent `/org/[slug]/dashboard`; dashboard quick actions have no handlers.
7. **Migration/schema drift is remediated for fresh databases (C-06):** `009_reconcile_schema.sql` adds `organization_members.status`/`joined_at`, `viewer`, `invitations`, `audit_logs`, indexes, and updated_at triggers; a fresh `001`–`009` database matches `schema.sql` catalog-for-catalog, and pre-`009` data survives with default `status='active'`. The local `knowledgeos` database still has only `001`–`008` and must be migrated with `009`; migration tests used isolated databases.
8. **Seed script is a placeholder:** `scripts/seed.js` only prints instructions; `npm run db:seed` does not create the Nexora demo data. The live DB happens to contain 1 user/1 organization/1 membership from prior setup, but no documents/chunks/conversations/messages.

### Incomplete features / pending work

- Organization switching/selection UI and active-org token reissue; invitations; email verification; password reset; member role/status management; org settings/deletion; document edit/reprocess UI; audit logs; dashboard stats/recent lists beyond the current minimal cards; Playwright E2E; seed/eval suites; final security/performance review.
- Document list pagination resets/reloads incorrectly due to the `cursor`/`loadDocuments` effect dependency; the UI's `DocumentCard` expects snake_case fields (`file_name`, `file_size`, `chunk_count`) while the API returns camelCase, so metadata displays incorrectly. The "Upload your first document" button has no handler.
- Chat retry after a non-persisted failure overwrites the stored attempt IDs, so retry can leave duplicate messages; stream interruption/disconnect does not persist the user/assistant turn (the design doc calls for partial persistence).
- Rate limiting is shared and counts successful logins/refreshes/registrations; this can block legitimate clients (the current login 429). It is per-process/memory and resets on restart.
- No access-token revocation/denylist; logout only revokes the refresh token. Documents/chat routes do not re-check membership/role, so stale tokens can retain access until expiry. The SSE wildcard CORS is fixed (C-05), and internal ingestion routes are mounted before global auth (C-03), but request IDs remain client-supplied if present.
- The frontend `NEXT_PUBLIC_API_URL` consumers disagree about `/api` (see setup); the root `.env.example` says copy to `.env` but the backend loads `backend/.env`; several docs/env vars are unused or undocumented (`JWT_REFRESH_SECRET`, `API_URL`, `NEXT_PUBLIC_APP_NAME`, `RAG_MAX_CONTEXT_TOKENS`).
- `next.config.js` has an invalid top-level `serverActions` key; it emits a non-failing Next.js warning. C-07 moved root build/lint to the frontend build and the supported ESLint CLI, so root `npm run build`, `npm run lint`, and `npm run verify` pass. Unused dependencies/imports/warnings remain (e.g., backend LangChain/uuid/pgvector/async-handler/Winston/Pino-style packages, frontend React Query/Zustand/Zod/class-variance-authority/tailwind-merge/clsx/lucide imports are not used by the inspected source; stray `frontend/.scmjs.mjs` duplicates SSE logic; `organizationId` is an unused UploadDropzone prop; `me` is imported but unused in the documents page; `removeDocument` vs `removeDocumentWithOwnership` duplication).
- `docs/` are draft/approval-pending and describe planned pnpm/apps/packages/Swagger/LangChain/message_sources/audit/invitations/email-verification/rate-limit policies that differ from the implementation. They need a separate documentation pass.

## Security Notes

- Access tokens are held in browser memory and are not revoked server-side; logout/refresh rotation invalidates the refresh token but an already-issued access token remains valid until expiry.
- The JWT contains org/role claims; sensitive routes should re-check membership/role against the database rather than trusting stale claims. Document/chat routes currently rely on the token's org.
- The auth rate limiter is per-IP, shared across login/register/refresh, counts all requests, and is in-memory (per process). It is not a distributed or account-based lockout.
- Cookies are HttpOnly, SameSite=Strict, and Secure in production; the register cookie path differs from the other auth routes. No CSRF token is used; SameSite=Strict is the primary CSRF mitigation.
- CORS uses `FRONTEND_URL` with credentials for normal routes; the chat stream now uses the same exact-origin middleware instead of wildcard+credentials (C-05). The internal service token comparison is not constant-time. The app trusts one proxy hop (`trust proxy 1`); ensure a correctly configured reverse proxy and direct exposure restrictions.
- Uploads are limited by MIME/size and server-side validation, but there is no malware scan, content-type sniffing beyond the parser, or encryption-key management documentation. S3 presigned URLs are temporary; download URLs are bearer-like.
- The application does not write audit-log entries (the `audit_logs` table exists in `schema.sql` and migration `009`); there is also no account lockout beyond the IP limiter, email verification, or MFA. Backups/DR and secret rotation procedures are not documented.

## Documentation Status

The root README is the primary project document. `docs/architecture.md`, `docs/database-design.md`, `docs/rag-design.md`, `docs/api-design.md`, `docs/development-roadmap.md`, and `docs/decisions.md` are draft/approval-pending and describe planned structures/policies (pnpm/apps/packages, Swagger, LangChain, `message_sources`, audit logs, invitations, email verification, 5/min rate limits) that differ from the current implementation. They should be treated as design history, not current behavior, until reconciled.
