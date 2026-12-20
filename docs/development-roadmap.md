# KnowledgeOS Development Roadmap

**Document:** Development Roadmap  
**Status:** Draft — Pending Approval  
**Owner:** Principal Software Architect  
**Date:** 2026-12-17

---

## 1. Overview

This roadmap sequences implementation from foundation to beta. It follows the approved architecture (`docs/architecture.md`), database design (`docs/database-design.md`), API design (`docs/api-design.md`), and RAG design (`docs/rag-design.md`).

The backend is **Express.js** (locked stack). P0 modules are delivered before any P1/P2 work.

No application code is written until this roadmap and all design docs are approved.

---

## 2. Guiding Principles

- **Vertical slices:** Each milestone delivers end-to-end functionality (Express API + DB + Next.js frontend) for one domain.
- **Database first:** Migrations and seed data precede feature code.
- **Tests alongside:** Every slice includes unit + integration tests; no feature is "done" without tests.
- **No scope creep:** Only technologies in the locked stack are used. P1/P2 modules are not started until P0 is complete.
- **Phase discipline:** Present plan, identify risks, implement, test, summarize, wait for approval before the next phase.

---

## 3. P0 Modules (Locked Priority)

Per the master system prompt, P0 must be complete before P1/P2:

1. Authentication
2. Organization and workspace management
3. Dashboard
4. Document upload
5. Document management
6. Document processing pipeline
7. Embedding generation
8. pgvector semantic retrieval
9. AI assistant
10. Source citations
11. Permission-aware retrieval

---

## 4. Milestones

### M0 — Foundation & Repo Setup (Week 1)

**Goal:** Working monorepo with CI, shared packages, and empty DB schema.

| Task | Description |
|---|---|
| M0.1 | Initialize pnpm workspaces monorepo (`apps/web`, `apps/api`, `packages/{ui,config,db,types,utils}`) |
| M0.2 | Configure ESLint, Prettier, Tailwind presets in `packages/config` |
| M0.3 | Set up `packages/db` with schema/migrations for all 10 tables |
| M0.4 | Configure pgvector extension and `document_chunks.embedding vector(1536)` |
| M0.5 | Set up Express.js app structure (`apps/api`) with middleware, routes, services, repositories, jobs |
| M0.6 | Add Swagger/OpenAPI spec stub (`apps/api/swagger.js`) |
| M0.7 | Configure `turbo.json`, CI pipeline (lint → test → build) |
| M0.8 | `.env.example` for API and Web with all required variables |

**Exit criteria:** `pnpm install`, `pnpm build`, `pnpm test` pass on empty schema; CI green.

### M1 — Authentication & Organizations (Week 2)

**Goal:** Users can register, log in, create/join organizations; RBAC enforced.

| Task | Description |
|---|---|
| M1.1 | Implement `users`, `organizations`, `migrations` tables + migrations |
| M1.2 | Auth module: register, login, refresh, logout, email verification (Express controllers + services) |
| M1.3 | JWT access + refresh tokens (HttpOnly cookie), bcrypt hashing |
| M1.4 | Organizations CRUD + membership RBAC middleware (`owner`/`admin`/`member`/`viewer`) |
| M1.5 | Invitations: create, accept via public token |
| M1.6 | Frontend: login/register pages, org selector, protected routes |
| M1.7 | Unit + integration tests for auth and RBAC |

**Exit criteria:** Auth flow works end-to-end; unauthorized/cross-org requests return 401/403.

### M2 — Document Management & S3 (Week 3)

**Goal:** Upload documents, track processing status, download via presigned URLs.

| Task | Description |
|---|---|
| M2.1 | `documents` table + migration; soft-delete pattern |
| M2.2 | S3 integration: presigned POST (upload) and presigned GET (download) |
| M2.3 | Document CRUD API + list with filters (status, category) |
| M2.4 | S3 event/webhook handler to transition `uploading` → `processing` |
| M2.5 | Frontend: document library, drag-and-drop upload, status badges, download |
| M2.6 | Integration tests with local S3 mock (or MinIO) |

**Exit criteria:** Documents upload to S3, metadata tracked in DB, downloads work; soft-delete verified.

### M3 — Ingestion Pipeline & pgvector (Week 4)

**Goal:** Uploaded documents are parsed, chunked, embedded, and indexed.

| Task | Description |
|---|---|
| M3.1 | Redis + BullMQ setup; `document-ingestion` queue |
| M3.2 | Worker: parse PDF/TXT/MD/DOCX → chunks (800 tokens, 120 overlap) |
| M3.3 | Worker: embed chunks with OpenAI `text-embedding-3-small` |
| M3.4 | Worker: upsert chunks + vectors into `document_chunks`; HNSW index |
| M3.5 | Document status transitions (`processing` → `indexed`/`error`); retry logic |
| M3.6 | Re-process endpoint for failed documents |
| M3.7 | Integration tests: end-to-end upload → indexed → vector searchable |

**Exit criteria:** A seeded Nexora document is fully indexed and queryable via pgvector cosine search.

### M4 — RAG Chat (Week 5)

**Goal:** Users ask questions and receive streaming, cited answers.

| Task | Description |
|---|---|
| M4.1 | `conversations`, `messages`, `message_sources` tables + migrations |
| M4.2 | Direct OpenAI SDK RAG service: query embedding → pgvector retrieval → OpenAI answer (no LangChain; see ADR-009) |
| M4.3 | SSE streaming endpoint `POST /api/v1/chat/stream` (JSON body; `sources` → `token` → `done`) — done |
| M4.4 | Citation mapping + `message_sources` persistence (single transaction) — done |
| M4.5 | Frontend: chat UI, conversation list, streaming messages (Framer Motion), source citations |
| M4.6 | RAG evaluation tests against 10 Nexora documents (Q&A pairs) |

**Exit criteria:** Streaming chat returns grounded answers with sources; all 5 evaluation Q&A pairs pass.

### M5 — Dashboard, Audit Logs & Polish (Week 6)

**Goal:** Dashboard, audit trail, rate limiting, error handling, production hardening.

| Task | Description |
|---|---|
| M5.1 | Dashboard home page (org overview, recent documents, recent conversations) |
| M5.2 | `audit_logs` table + immutable append-only logging for mutating actions |
| M5.3 | Rate limiting — done in M4.3: user-aware keys (chat 30/min/user, general 100/min/user; auth endpoints per-IP with failed-attempt tracking) |
| M5.4 | Global exception handling, standard error envelopes, request ID tracing |
| M5.5 | Seed script (`packages/db/seed/nexora-seed.js`) with 10 Nexora documents |
| M5.6 | E2E Playwright tests: login → upload → ask question → verify citation |
| M5.7 | Documentation review, final approval, beta release readiness |

**Exit criteria:** Dashboard renders; audit logs immutable; rate limiting active; E2E journey green; all docs approved.

---

## 5. Deliverable Dependencies

```mermaid
gantt
    title KnowledgeOS Development Roadmap (P0 Modules)
    dateFormat  W-W
    axisFormat %w
    section Foundation
    M0 Repo & DB schema      :w1
    section Auth & Orgs
    M1 Authentication & RBAC :w2
    section Documents
    M2 S3 + Document Mgmt    :w3
    section Ingestion
    M3 BullMQ + pgvector     :w4
    section RAG
    M4 RAG Chat              :w5
    section Polish
    M5 Dashboard + Audit + E2E + Beta :w6
```

---

## 6. Risks & Mitigations

| Risk | Mitigation |
|---|---|
| OpenAI API cost/latency during dev | Use `gpt-4o-mini`, cache embeddings per chunk, limit Top-K |
| pgvector HNSW index build time on large docs | Build index after bulk load; use `ef_construction = 64` |
| S3 event delivery delays | Poll document status as fallback; manual re-process endpoint |
| Cross-organization data leakage | Enforce `organization_id` predicate in every query; integration tests assert isolation |
| Vector dimension mismatch on model change | Single env var `EMBEDDING_DIMENSIONS`; migration script to rebuild embeddings |

---

## 7. Exit Criteria for Beta

- [ ] All six design docs approved
- [ ] M0–M5 complete and green on CI
- [ ] All 11 P0 modules implemented and tested
- [ ] 10 Nexora seed documents indexed and searchable
- [ ] All 5 RAG evaluation Q&A pairs pass
- [ ] E2E Playwright journey passes in preview environment
- [ ] Security review: RBAC middleware, org isolation, S3 presigned URL TTLs

**Next step:** Approve this roadmap, then implementation begins at M0.