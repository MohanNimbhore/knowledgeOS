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

## ADR-008: OpenAI Embeddings (`text-embedding-3-small`, 1536 dims)

**Status:** Proposed

**Context:** Need high-quality embeddings for semantic search.

**Decision:** `text-embedding-3-small` (1536 dims) via LangChain.js `OpenAIEmbeddings`. pgvector column is `vector(1536)`.

**Consequences:**
- (+) Strong quality, low cost, LangChain-native.
- (−) Vendor dependency on OpenAI; dimension change requires migration.

**Alternatives considered:**
- `text-embedding-3-large` (3072 dims): rejected; higher cost/larger index with marginal MVP benefit.
- Local embeddings: rejected; adds model-serving infrastructure.

---

## ADR-009: LangChain.js Orchestration + Direct pgvector SQL

**Status:** Proposed

**Context:** RAG needs embedding, chunking, chat orchestration. Vector store is pgvector.

**Decision:** Use LangChain.js for embeddings, text splitting, and chat. Access pgvector directly via `node-postgres` SQL (no `langchain-pgvector` package).

**Consequences:**
- (+) Small dependency surface; full control over SQL, HNSW, org filtering.
- (−) More custom SQL to maintain.

**Alternatives considered:**
- LangChain `pgvector` package: rejected; abstracts SQL we need to control.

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

**Status:** Proposed

**Context:** LLM answers take seconds; users need incremental feedback.

**Decision:** Server-Sent Events over `GET /api/v1/rag/chat/stream`.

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
| ADR-008 | OpenAI text-embedding-3-small | Proposed |
| ADR-009 | LangChain.js + direct pgvector SQL | Proposed |
| ADR-010 | Chunking 800/120/Top-5 | Proposed (locked settings) |
| ADR-011 | SSE streaming | Proposed |
| ADR-012 | Soft deletes | Proposed |
| ADR-013 | Shared `packages/types` (Zod only) | Future Plan |
| ADR-014 | Dark enterprise design system | Proposed (locked) |

All decisions are **Proposed** pending stakeholder approval. Once approved, they become binding constraints for implementation.

**Next step:** Review all decisions, approve or request changes, then proceed to implementation per `docs/development-roadmap.md`.