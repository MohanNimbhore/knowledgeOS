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
    migrations/             001-008 + run-migrations.js/run-migrations.test.js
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
| M1 Auth & Organizations | Partial | Register/login/refresh/logout/me, org create/list/switch endpoint/members exist. Org switching is not functional for the client; invitations, email verification, password reset, member-management UI, and org settings are not implemented. Live schema lacks `status`/`viewer`, `audit_logs`, and `invitations`. |
| M2 Document Management | Partial/blocked | Document CRUD, presigned upload/download, reprocess, filters, and pagination endpoints exist. Upload registration, S3 PUT/POST compatibility, `/documents/processing` internal auth, and document deletion are currently blocked by defects. The UI has a DTO/field-name mismatch and pagination reset bug. |
| M3 Ingestion/pgvector | Partial | Parser, chunker, embedding, chunk storage, worker, retries, and HNSW index exist. Live end-to-end upload->index was not verified; the processing endpoint is blocked by the internal-auth defect, and the seed data is absent. |
| M4 RAG Chat | Partial | Retrieval, context builder, citation sanitizer, SSE streaming, conversation persistence, and the chat UI/hook exist. Streaming has a CORS defect; partial persistence on stream interruption/disconnect is not implemented. No RAG evaluation/seed E2E is present. Live OpenAI/pgvector chat was not verified. |
| M4.4 Conversation Persistence | Implemented in part | `conversationService.persistTurn` uses a transaction; backend suites include 11 chat-persistence tests using a fake DB. Live PostgreSQL transactional behavior is not proven by those tests. |
| M4.5 Chat UI/Streaming | Implemented in part | `use-chat-thread`, SSE client, conversation sidebar/thread, and pages exist. There is a retry-attempt ID bug and a shared rate-limit false-positive risk; the frontend build passes. |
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

This runs `database/migrations/run-migrations.js`, which loads `backend/.env` and applies `001_initial_schema.sql` through `008_conversations_messages.sql`. Migration `001` is a placeholder that references `database/schema.sql`; the runner does **not** execute `schema.sql`. A database created only by the runner will therefore contain the migration tables but will not include the full `schema.sql` objects: `audit_logs`, `invitations`, `organization_members.status`, the `viewer` role, and the `set_updated_at` triggers. The live local check confirmed PostgreSQL 19.0/pgvector 1.0.0 with 8 migrations applied, no `audit_logs`/`invitations`, no triggers, and `organization_members` limited to owner/admin/member.

For a complete reference schema, apply `database/schema.sql` with `psql` (or reconcile the migrations so a fresh runner produces it). Review migration behavior before using it against any existing or production database. The runner is idempotent by filename and records applied migrations in `schema_migrations`.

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

The root `npm run build` currently fails because the backend package has no `build` script; the backend is plain JavaScript and has no build step. Use `npm run build:frontend` for the frontend.

Backend lint (verified: 0 errors, 28 warnings):

```bash
npm run lint --workspace=backend
```

Frontend lint is problematic: `npm run lint` runs `next lint`, which prompts interactively in this setup and fails non-interactively. A manual flat-config run passes:

```bash
cd frontend
npx eslint src --config eslint.config.js
```

The `next.config.js` also emits an invalid top-level `serverActions` warning; it is not a valid Next 14.2.15 option at that location.

Backend tests (verified: 333 tests, 11 suites, passing):

```bash
npm test --workspace=backend
```

These use a fake in-memory DB for conversations/messages and mocked external services. They do not prove live PostgreSQL/pgvector, Redis, S3, or OpenAI behavior.

Migration runner tests (verified: 7/7, using Node's test runner):

```bash
node --test database/migrations/run-migrations.test.js
```

These cover migration path/list behavior only, not applying migrations or live schema consistency.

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
| Documents | `POST /api/documents`, `GET /api/documents`, `GET/PATCH/DELETE /api/documents/:id`, `GET /api/documents/:id/download-url`, `POST /api/documents/:id/reprocess` | Metadata CRUD/download/reprocess exist. Internal `POST /api/documents/processing`, `/indexed`, `/error` are intended for the worker but are mounted behind the user JWT middleware before the internal-token check. Current upload/ingestion/delete defects apply. |
| Conversations | `POST /api/conversations`, `GET /api/conversations`, `GET/PATCH/DELETE /api/conversations/:id`, `GET /api/conversations/:id/messages` | User/org-scoped; keyset pagination. No `/api/messages` or `/api/messages/:id/sources` routes. |
| Chat | `POST /api/chat/stream` (SSE; `question`, optional `conversationId`, optional `topK` 1-20) | Not `GET /api/v1/rag/chat/stream`; no non-streaming `/messages` route. The controller writes `Access-Control-Allow-Origin: *` with credentials, overriding the CORS middleware and blocking browser streaming. |

Rate limiting: auth 5 requests/15 min per IP (shared by register/login/refresh, counts all requests); chat 30 requests/min per IP. There is no general API limiter. Responses include `X-RateLimit-*` on allowed requests and `Retry-After` on 429.

## Testing

- Backend: `npm test --workspace=backend` -> 333 tests / 11 suites passing. Coverage is concentrated on auth middleware/token payload, conversation/message persistence with a fake DB, chat persistence, and service/route logic with mocks. `test/helpers/fakeDb.js` explicitly states it is a test double, not PostgreSQL.
- Migration runner: `node --test database/migrations/run-migrations.test.js` -> 7/7 passing (path/list only).
- Frontend: `node --test tests/stream-client.test.js tests/merge-conversations.test.js` -> 7 passing (SSE parser and conversation merge; no frontend test script).
- Build: `npm run build:frontend` -> compiled, 9/9 routes. Root `npm run build` fails because the backend has no build script.
- Lint: backend 0 errors/28 warnings; frontend manual flat-config ESLint passes, but `next lint` is interactive and the root lint chain fails.
- Live read-only database check (no writes): PostgreSQL 19.0, pgvector 1.0.0, `vector(1536)`, HNSW index present, 8 migrations recorded, no `audit_logs`/`invitations`, no triggers, `organization_members` lacks `status`/`viewer`, 1 user/1 organization/1 membership, 0 documents/chunks/conversations/messages.
- Not covered: E2E/Playwright, live PostgreSQL/pgvector writes, Redis/BullMQ, S3, OpenAI, document ingestion/retrieval/chat SSE, rate-limit behavior, register cookie path, real middleware import, seed data, and RAG evaluations.

## Known Limitations and Pending Work

### Critical blockers (current build)

1. **Document upload registration fails:** `registerDocumentUpload` inserts the document before generating/persisting the S3 key, but `documents.s3_key`/`s3_bucket` are NOT NULL with no default. The insert cannot succeed; uploads return an error.
2. **S3 upload method mismatch:** the backend signs a presigned PUT (`PutObjectCommand`) but returns `key`/`Content-Type` form fields; the frontend uploads with `XMLHttpRequest` POST and FormData. The methods/fields do not match.
3. **Internal ingestion endpoints are blocked:** `/api/documents/processing`, `/indexed`, and `/error` run under `router.use(authenticate)` before `authenticateInternalService`, so a user JWT is required and an internal-only service token is not sufficient. The frontend calls `/processing` with a user JWT and no internal token, so ingestion cannot start.
4. **Document delete is broken:** the controller imports `removeDocumentWithOwnership`, which is defined but not exported (the service exports `removeDocument` instead), so `DELETE /api/documents/:id` fails.
5. **SSE CORS defect:** the chat controller sets `Access-Control-Allow-Origin: *` together with `Access-Control-Allow-Credentials: true`, overriding the CORS middleware. Browsers reject credentialed `*` responses, so cross-origin streaming can fail.
6. **Organization switching is not functional:** login/refresh always select the first organization; `/api/organizations/:id/switch` does not reissue a token or persist an active org; the org-select page uses `me()` (current org only) and navigates to a nonexistent `/org/[slug]/dashboard`; the root page calls `/api/api/organizations` (double prefix) and falls back; org-create navigates to a nonexistent `/org/[slug]/dashboard`; dashboard quick actions have no handlers.
7. **Migration/schema drift:** the runner does not apply `schema.sql`; a fresh migration DB lacks `audit_logs`, `invitations`, `organization_members.status`/`viewer`, and updated_at triggers. The live local schema confirms this.
8. **Seed script is a placeholder:** `scripts/seed.js` only prints instructions; `npm run db:seed` does not create the Nexora demo data. The live DB happens to contain 1 user/1 organization/1 membership from prior setup, but no documents/chunks/conversations/messages.

### Incomplete features / pending work

- Organization switching/selection UI and active-org token reissue; invitations; email verification; password reset; member role/status management; org settings/deletion; document edit/reprocess UI; audit logs; dashboard stats/recent lists beyond the current minimal cards; Playwright E2E; seed/eval suites; final security/performance review.
- Document list pagination resets/reloads incorrectly due to the `cursor`/`loadDocuments` effect dependency; the UI's `DocumentCard` expects snake_case fields (`file_name`, `file_size`, `chunk_count`) while the API returns camelCase, so metadata displays incorrectly. The "Upload your first document" button has no handler.
- Chat retry after a non-persisted failure overwrites the stored attempt IDs, so retry can leave duplicate messages; stream interruption/disconnect does not persist the user/assistant turn (the design doc calls for partial persistence).
- Rate limiting is shared and counts successful logins/refreshes/registrations; this can block legitimate clients (the current login 429). It is per-process/memory and resets on restart.
- No access-token revocation/denylist; logout only revokes the refresh token. Documents/chat routes do not re-check membership/role, so stale tokens can retain access until expiry. The SSE `*` CORS with credentials is invalid; the internal endpoints are effectively unusable as designed; request IDs are client-supplied if present.
- The frontend `NEXT_PUBLIC_API_URL` consumers disagree about `/api` (see setup); the root `.env.example` says copy to `.env` but the backend loads `backend/.env`; several docs/env vars are unused or undocumented (`JWT_REFRESH_SECRET`, `API_URL`, `NEXT_PUBLIC_APP_NAME`, `RAG_MAX_CONTEXT_TOKENS`).
- `next.config.js` has an invalid top-level `serverActions` key; the frontend `next lint` script is interactive; root `build`/`lint` chains fail or require manual commands; unused dependencies/imports/warnings remain (e.g., backend LangChain/uuid/pgvector/async-handler/Winston/Pino-style packages, frontend React Query/Zustand/Zod/class-variance-authority/tailwind-merge/clsx/lucide imports are not used by the inspected source; stray `frontend/.scmjs.mjs` duplicates SSE logic; `organizationId` is an unused UploadDropzone prop; `me` is imported but unused in the documents page; `removeDocument` vs `removeDocumentWithOwnership` duplication).
- `docs/` are draft/approval-pending and describe planned pnpm/apps/packages/Swagger/LangChain/message_sources/audit/invitations/email-verification/rate-limit policies that differ from the implementation. They need a separate documentation pass.

## Security Notes

- Access tokens are held in browser memory and are not revoked server-side; logout/refresh rotation invalidates the refresh token but an already-issued access token remains valid until expiry.
- The JWT contains org/role claims; sensitive routes should re-check membership/role against the database rather than trusting stale claims. Document/chat routes currently rely on the token's org.
- The auth rate limiter is per-IP, shared across login/register/refresh, counts all requests, and is in-memory (per process). It is not a distributed or account-based lockout.
- Cookies are HttpOnly, SameSite=Strict, and Secure in production; the register cookie path differs from the other auth routes. No CSRF token is used; SameSite=Strict is the primary CSRF mitigation.
- CORS uses `FRONTEND_URL` with credentials for normal routes, but the chat controller overrides it with `*` plus credentials. The internal service token comparison is not constant-time. The app trusts one proxy hop (`trust proxy 1`); ensure a correctly configured reverse proxy and direct exposure restrictions.
- Uploads are limited by MIME/size and server-side validation, but there is no malware scan, content-type sniffing beyond the parser, or encryption-key management documentation. S3 presigned URLs are temporary; download URLs are bearer-like.
- There is no audit logging, account lockout beyond the IP limiter, email verification, or MFA. Backups/DR and secret rotation procedures are not documented.

## Documentation Status

The root README is the primary project document. `docs/architecture.md`, `docs/database-design.md`, `docs/rag-design.md`, `docs/api-design.md`, `docs/development-roadmap.md`, and `docs/decisions.md` are draft/approval-pending and describe planned structures/policies (pnpm/apps/packages, Swagger, LangChain, `message_sources`, audit logs, invitations, email verification, 5/min rate limits) that differ from the current implementation. They should be treated as design history, not current behavior, until reconciled.
