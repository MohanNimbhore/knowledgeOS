# KnowledgeOS Architectural Decisions

**Document:** Decisions Log  
**Status:** Draft — Pending Approval  
**Owner:** Principal Software Architect  
**Date:** 2026-12-17

---

## Format

Each decision record follows:

- **ID** — Unique identifier (ADR-001, etc.)
- **Title** — Short name
- **Status** — Proposed / Accepted / Deprecated / Superseded
- **Context** — Problem or constraint
- **Decision** — What was decided
- **Consequences** — Positive and negative outcomes
- **Alternatives considered** — Other options and why rejected

---

## ADR-001: Monorepo with pnpm Workspaces

**Status:** Proposed

**Context:** Frontend (Next.js) and backend (Express.js) share types, Zod schemas, and UI components. A monorepo reduces contract drift and simplifies shared dependency management.

**Decision:** Use a pnpm workspaces monorepo. `apps/web` (Next.js) and `apps/api` (Express.js) are separate deployable apps; `packages/ui`, `packages/config`, `packages/db`, `packages/types`, `packages/utils` are shared.

**Consequences:**
- (+) Single source of truth for Zod schemas.
- (+) Atomic changes across frontend/backend in one PR.
- (−) Slightly more complex CI configuration; careful build ordering needed.

**Alternatives considered:**
- Two separate repos: rejected due to contract drift risk and duplicated types.

---

## ADR-002: Express.js Backend (Locked)

**Status:** Proposed (locked by master system prompt)

**Context:** Need a Node.js backend with REST APIs. The stack is locked to Express.js.

**Decision:** Use Express.js as the dedicated backend. Business logic lives in services, controllers are thin. Backend logic is never placed in Next.js API routes.

**Consequences:**
- (+) Compliant with locked technology stack.
- (+) Lightweight, flexible, easy to operate.
- (−) Less built-in structure than NestJS; requires disciplined folder conventions.

**Alternatives considered:** None — Express.js is locked.

---

## ADR-003: PostgreSQL + pgvector as Primary Datastore

**Status:** Proposed

**Context:** Need relational data (users, orgs, documents, conversations) and vector embeddings for RAG in one transactionally consistent store.

**Decision:** PostgreSQL 16 with pgvector. `document_chunks.embedding` is `vector(1536)` matching OpenAI `text-embedding-3-small`.

**Consequences:**
- (+) ACID transactions span metadata and vector data.
- (+) Single database to operate, back up, secure.
- (+) Organization-scoped retrieval via standard SQL JOIN.
- (−) pgvector operational expertise required (HNSW tuning, vacuuming).

**Alternatives considered:**
- PostgreSQL + separate vector DB: rejected due to dual-write complexity and eventual consistency.
- MongoDB + vector search: rejected; relational model fits multi-tenant SaaS better.

---

## ADR-004: JWT Access Token + HttpOnly Refresh Token

**Status:** Proposed

**Context:** Need secure, stateless authentication with revocable sessions.

**Decision:** Short-lived JWT access tokens (15 min) in memory; long-lived refresh tokens (7 days) in `HttpOnly; Secure; SameSite=Strict` cookies, with JTI in Redis for revocation and rotation.

**Consequences:**
- (+) Access tokens stateless and fast; refresh tokens XSS-resistant and revocable.
- (−) Redis is a session dependency (acceptable; Redis already used for BullMQ).
- (−) CSRF mitigated by SameSite=Strict and short access TTL.

**Alternatives considered:**
- JWT in localStorage: rejected; vulnerable to XSS.
- Server-side sessions: rejected; doesn't scale statelessly.

---

## ADR-005: Organization-Scoped RBAC (owner/admin/member/viewer)

**Status:** Proposed

**Context:** Multi-tenant SaaS where data must be isolated per organization.

**Decision:** Membership model linking users to organizations with four roles. Every query filtered by `organization_id` via Express middleware. Application-layer enforcement, not RLS.

**Consequences:**
- (+) Simple to implement and test; consistent enforcement.
- (−) Application-layer bugs could bypass isolation; mitigated by integration tests.

**Alternatives considered:**
- PostgreSQL RLS: rejected; operational complexity, doesn't integrate cleanly with Express middleware.

---

## ADR-006: AWS S3 with Presigned URLs

**Status:** Proposed

**Context:** Documents up to 25 MB; API should not proxy file bytes.

**Decision:** Single bucket `knowledgeos-{env}` with keys `uploads/{organizationId}/{documentId}/{fileName}`. API issues presigned POST/GET URLs; client transfers directly to/from S3.

**Consequences:**
- (+) API never handles large file payloads; S3 durability/encryption.
- (−) Frontend handles presigned URL flow; S3 event delays mitigated by re-process endpoint.

**Alternatives considered:**
- API proxies uploads: rejected; memory pressure and timeout risk on large files.

---

## ADR-007: BullMQ + Redis for Background Processing

**Status:** Proposed

**Context:** Document ingestion is slow and must not block HTTP requests.

**Decision:** BullMQ backed by Redis. Queue: `document-ingestion`. Express API enqueues on S3 upload completion; BullMQ workers consume.

**Consequences:**
- (+) Async processing keeps API responsive; built-in retry/backoff/dead-letter.
- (−) Additional Redis infrastructure to operate.

**Alternatives considered:**
- In-process threads: rejected; doesn't scale horizontally, loses jobs on restart.

---

## ADR-008: OpenAI Embeddings (`text-embedding-3-small`, 1536 dims) — Direct SDK

**Status:** Accepted (direct OpenAI SDK retained; LangChain not used)

**Context:** Need high-quality embeddings for semantic search. The original draft proposed LangChain.js `OpenAIEmbeddings`.

**Decision:** Use the official OpenAI SDK directly via `embeddingService.generateBatchEmbeddings` (batch embeddings, retry with backoff) rather than LangChain.js `OpenAIEmbeddings`. pgvector column is `vector(1536)` matching `text-embedding-3-small`.

**Consequences:**
- (+) Smaller dependency surface; no unnecessary LangChain transitive dependencies.
- (+) Direct control over batching, retries, and error handling; simpler to test.
- (−) Must handle embedding retries/dimension validation in application code (already implemented).

**Alternatives considered:**
- LangChain.js `OpenAIEmbeddings`: rejected — adds dependency weight without behavioral benefit for simple batch embedding; the direct SDK already supports batch calls.

---

## ADR-009: RAG Orchestration — Direct OpenAI SDK (No LangChain)

**Status:** Accepted (direct OpenAI SDK retained; LangChain not used)

**Context:** RAG needs query embedding, pgvector retrieval, context assembly, chat streaming, and document ingestion orchestration. The original draft proposed LangChain.js for embeddings, text splitting, and chat.

**Decision:** Retain the direct OpenAI SDK architecture:
- Embeddings: `embeddingService.generateBatchEmbeddings` (OpenAI SDK batch)
- Retrieval: `retrievalService.searchChunks` (direct pgvector SQL with cosine distance)
- Chat: `chatService.executeRAG` (OpenAI chat completions streaming)
- Ingestion: custom `documentParser` + `textChunker` (gpt-3-encoder) + `documentChunkStorage`, not LangChain loaders/splitters
- The `langchain` npm package is installed in `backend/package.json` but is NOT imported anywhere; it is an unused dependency.

**Consequences:**
- (+) Full control over SQL (HNSW, org filtering), chunking (800/120), and streaming; easier to test with mocks.
- (+) No LangChain version churn or heavyweight transitive deps.
- (−) More custom code to maintain than a framework would provide.
- (−) The unused `langchain` dependency should be removed in a dependency cleanup (does not affect runtime).

**Alternatives considered:**
- LangChain.js orchestration: rejected for this milestone — draft documents mentioned it, but it is not an approved requirement and provides no measurable benefit over the direct SDK for current use cases; migrating would risk streaming/retrieval regressions.

---

## ADR-015: SSE Streaming Contract — POST `/api/chat/stream`

**Status:** Accepted

**Context:** RAG answers take seconds; users need incremental feedback. The draft design specified `GET /api/v1/rag/chat/stream` with query params and `{ type: ... }` SSE payloads.

**Decision:** Retain the working `POST /api/chat/stream` with a JSON request body (`question`, optional `conversationId`, `topK`) and SSE response frames using `event:`/`data:` with `token`, `sources`, `done`, and `error` events. The GET/query-param variant in draft docs is not adopted to avoid breaking the existing frontend/backend contract.

**Consequences:**
- (+) Frontend and backend agree exactly; no breaking change.
- (+) JSON body supports larger/structured prompts and `topK` tuning cleanly.
- (−) Differs from the draft `GET /api/v1/rag/chat/stream` design; design docs must be reconciled.

**Alternatives considered:**
- `GET /api/v1/rag/chat/stream` with query params: rejected — would break the existing frontend stream client and is not an approved breaking change.

---

## ADR-016: Relational `message_sources` Persistence (Companion to JSONB)

**Status:** Accepted

**Context:** The draft design specified a relational `message_sources` table for citation integrity. The current implementation stores sources as JSONB on `messages.sources` for API/frontend compatibility.

**Decision:** Add migration `012_add_message_sources.sql` creating a relational `message_sources` table (message_id, document_id, document_chunk_id, relevance_score, created_at) with a unique constraint on (message_id, document_chunk_id). Persist relational rows transactionally alongside the existing JSONB sources in `conversationService.persistTurn`. The JSONB `messages.sources` column and response shape are preserved for frontend/API compatibility. Existing JSONB sources are backfilled into `message_sources` where reliable document_id/chunk_id identifiers exist.

**Consequences:**
- (+) Authoritative relational citation integrity, referential integrity, and dedup; JSONB remains for compatibility.
- (+) Backfill recovers historical sources where identifiers are present.
- (−) Dual storage (JSONB + relational) until a future migration can drop JSONB; requires keeping both in sync in `persistTurn`.

**Alternatives considered:**
- Drop JSONB and use only relational: rejected — would break the existing frontend/API response shape (`messages[].sources`) without a coordinated frontend change.

---

## ADR-010: RAG Chunking — 800 Tokens / 120 Overlap / Top 5

**Status:** Proposed (locked initial settings)

**Context:** Need deterministic chunking and retrieval configuration for RAG evaluation.

**Decision:** Chunk size 800 tokens, overlap 120 tokens, Top-K 5 retrieved chunks. These are initial evaluation settings.

**Consequences:**
- (+) Compliant with locked RAG requirements; easy to tune via env vars.
- (−) Not necessarily optimal for all document types; revisit after evaluation.

**Alternatives considered:** None — these are the specified initial settings.

---

## ADR-011: SSE Streaming for RAG Responses

**Status:** Superseded by ADR-015 (POST `/api/v1/chat/stream`)

**Context:** LLM answers take seconds; users need incremental feedback.

**Original decision:** Server-Sent Events over `GET /api/v1/rag/chat/stream`.

**Superseded by ADR-015:** The draft `GET` contract (query params, `{ type: ... }` payloads) was rejected because it would break the existing frontend stream client and was not an approved breaking change. The implemented and accepted contract is `POST /api/v1/chat/stream` with a JSON body `{ question, topK?, conversationId? }`, emitting `sources` → `token` → `done` (or `error`). See ADR-015.

**Consequences:**
- (+) Low perceived latency; simple over HTTP; works through proxies.
- (−) Unidirectional; connection timeouts on very long generations (mitigated by model choice).

**Alternatives considered:**
- WebSockets: rejected; more infrastructure than needed.
- Polling: rejected; poor UX, higher request volume.

---

## ADR-012: Soft Deletes (`deleted_at`)

**Status:** Proposed

**Context:** Need to preserve audit history and avoid accidental data loss.

**Decision:** All user-facing tables include `deleted_at`; queries filter `deleted_at IS NULL`. `audit_logs` is append-only.

**Consequences:**
- (+) Recoverable deletions; valid audit trails after removal.
- (−) Queries must consistently filter soft-deleted rows (enforced via repository layer).

---

## ADR-013: Shared Zod Contracts via `packages/types` (Future Milestone)

**Status:** Future Plan (Not Implemented)

**Context:** Frontend and backend must agree on request/response shapes. Currently, Zod schemas are defined inline in each workspace.

**Decision:** Extract shared Zod schemas to `packages/types`, imported by both apps. TypeScript interfaces are not used (JavaScript-only architecture).

**Consequences:**
- (+) Single source of truth for Zod schemas; eliminates contract drift at runtime.
- (−) No TypeScript compile-time type safety (JavaScript-only).
- (−) No machine-readable OpenAPI doc generated from Zod (Swagger spec maintained separately).

**Alternatives considered:**
- OpenAPI codegen: rejected; adds build complexity not needed at MVP.
- TypeScript shared types: rejected; project is JavaScript-only.

---

## ADR-014: Dark Enterprise SaaS Design System

**Status:** Proposed (locked by master system prompt)

**Context:** Need a consistent, premium visual identity across all pages.

**Decision:** Dark theme: background `#0B1020`, surface `#111827`, primary `#6366F1`, accent `#22D3EE`, text `#F9FAFB`/`#9CA3AF`, Inter/Geist Sans. Fixed collapsible left sidebar, top nav, main content workspace. Framer Motion for transitions and animations. shadcn/ui components.

**Consequences:**
- (+) Compliant with locked design system; consistent UX.
- (−) No alternate themes; no redesign freedom.

**Alternatives considered:** None — design system is locked.

---

## Approval Status

| ADR | Title | Status |
|---|---|---|
| ADR-001 | Monorepo (pnpm workspaces) | Proposed |
| ADR-002 | Express.js backend | Proposed (locked) |
| ADR-003 | PostgreSQL + pgvector | Proposed |
| ADR-004 | JWT access + HttpOnly refresh | Proposed |
| ADR-005 | Organization-scoped RBAC | Proposed |
| ADR-006 | S3 presigned URLs | Proposed |
| ADR-007 | BullMQ + Redis | Proposed |
| ADR-008 | OpenAI text-embedding-3-small (direct SDK) | Accepted (direct SDK retained) |
| ADR-009 | RAG orchestration (direct SDK, no LangChain) | Accepted (direct SDK retained) |
| ADR-010 | Chunking 800/120/Top-5 | Proposed (locked settings) |
| ADR-011 | SSE streaming (POST /api/chat/stream) | Accepted |
| ADR-012 | Soft deletes | Proposed |
| ADR-013 | Shared `packages/types` (Zod only) | Future Plan |
| ADR-014 | Dark enterprise design system | Proposed (locked) |
| ADR-015 | SSE contract POST /api/chat/stream | Accepted |
| ADR-016 | Relational message_sources + JSONB companion | Accepted |

All decisions remain **Proposed** pending stakeholder approval, except ADR-002, ADR-008, ADR-009, ADR-011, and ADR-015/016 which are **Accepted** by the M4.3 execution (direct OpenAI SDK retained, SSE POST contract retained, relational message_sources added). Once approved, decisions become binding constraints for implementation.

**Next step:** Review all decisions, approve or request changes, then proceed to implementation per `docs/development-roadmap.md`.