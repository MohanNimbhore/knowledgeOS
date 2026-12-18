# KnowledgeOS System Architecture

**Document:** Architecture  
**Status:** Draft — Pending Approval  
**Owner:** Principal Software Architect  
**Date:** 2026-12-17

---

## 1. Overview

KnowledgeOS is an organization-scoped, multi-tenant knowledge management and RAG (Retrieval-Augmented Generation) platform. Users upload documents, which are parsed, chunked, embedded, and stored in PostgreSQL with `pgvector`. End users can then ask natural-language questions against their organization's document corpus and receive cited, grounded answers.

The stack is locked per the KnowledgeOS Master System Prompt:

| Layer | Technology |
|---|---|
| Frontend | Next.js, React, TypeScript, Tailwind CSS, shadcn/ui, Framer Motion |
| Backend | Node.js, Express.js, TypeScript, REST APIs |
| Database | PostgreSQL, pgvector |
| AI / RAG | OpenAI API, LangChain.js, text embeddings |
| Storage | AWS S3 |
| Background Processing | Redis, BullMQ |
| Validation | Zod |
| Documentation | Swagger / OpenAPI |

No additional technologies are introduced. Backend business logic lives in Express.js, never in Next.js API routes.

---

## 2. Monorepo Folder Structure

A **pnpm workspaces** monorepo keeps shared types, Zod schemas, database schema/migrations, and UI components consistent between the Next.js frontend and Express.js backend while keeping deployment units independent.

```
knowledgeOS/
├── apps/
│   ├── web/                          # Next.js 14+ App Router frontend
│   │   ├── src/
│   │   │   ├── app/                  # App Router routes (SSR/RSC)
│   │   │   │   ├── (auth)/           # login, register, accept-invite
│   │   │   │   ├── (dashboard)/      # org selector, home
│   │   │   │   ├── org/[orgId]/      # organization-scoped shell
│   │   │   │   │   ├── documents/    # document library
│   │   │   │   │   ├── chat/         # RAG chat interface
│   │   │   │   │   ├── settings/     # org settings, members, audit logs
│   │   │   │   │   └── layout.tsx    # org sidebar + auth guard
│   │   │   │   └── api/              # Next.js API routes (BFF webhooks only)
│   │   │   ├── components/           # shadcn/ui + feature components
│   │   │   ├── lib/                  # api client, auth, utils
│   │   │   └── styles/
│   │   ├── public/
│   │   ├── next.config.ts
│   │   ├── tailwind.config.ts
│   │   └── package.json
│   └── api/                          # Express.js backend
│       ├── src/
│       │   ├── config/               # env validation (Zod)
│       │   ├── controllers/          # thin HTTP request handlers
│       │   ├── middleware/           # auth, org-scope, error, validation, rate-limit
│       │   ├── routes/               # Express route definitions + Swagger docs
│       │   ├── services/             # business logic (auth, documents, rag, ingestion)
│       │   ├── repositories/         # data access (pg queries)
│       │   ├── jobs/                 # BullMQ workers (parse, chunk, embed, index)
│       │   ├── lib/                  # db, s3, openai, langchain, redis, logger
│       │   └── app.ts
│       ├── test/
│       │   ├── unit/
│       │   ├── integration/
│       │   └── e2e/
│       ├── swagger.ts                # OpenAPI / Swagger spec
│       └── package.json
├── packages/
│   ├── ui/                           # Shared shadcn/ui component library
│   ├── config/                       # Shared tsconfig, eslint, tailwind presets
│   ├── db/                           # Schema, migrations, seed (single source of truth for SQL)
│   ├── types/                        # Shared TypeScript types + Zod schemas (API contracts)
│   └── utils/                        # Shared helpers (slug, validation, logging)
├── docs/                             # This documentation
├── .env.example
├── package.json                      # Root workspace
├── pnpm-workspace.yaml               # pnpm workspaces declaration
├── turbo.json                        # Turborepo pipeline config (optional)
└── README.md
```

**Workspaces declared in `pnpm-workspace.yaml`:**

```yaml
packages:
  - 'apps/*'
  - 'packages/*'
```

### Why pnpm workspaces
- Shared TypeScript types and Zod schemas eliminate frontend/backend contract drift.
- Single `db/` package owns the schema; migrations are applied to the Express API.
- Independent builds per workspace.

---

## 3. Frontend Responsibilities (`apps/web`)

| Concern | Responsibility |
|---|---|
| **Routing & Rendering** | Next.js App Router; React Server Components for document lists, client components for chat interactivity. |
| **Design System** | Premium Dark Enterprise SaaS: background `#0B1020`, surface `#111827`, primary `#6366F1`, accent `#22D3EE`, text `#F9FAFB`/`#9CA3AF`, Inter/Geist Sans. Fixed collapsible left sidebar, top nav, main content workspace. |
| **Authentication UI** | Login, register, password reset, invitation acceptance, session handling. |
| **Organization Shell** | Organization selector, org-scoped layout with collapsible sidebar, member management. |
| **Document Library** | Upload UI (drag-and-drop via presigned S3 URLs), document list with status badges, category filters, delete/archive. |
| **RAG Chat Interface** | Streaming chat UI (Framer Motion message appearance), message list, source citations with document links, conversation history. |
| **Animations** | Framer Motion for page transitions, sidebar transitions, modals, card hover, chat message appearance, upload progress, skeleton loading. |
| **State Management** | TanStack Query (server state), Zustand (client UI state), cookies for refresh token. |
| **Styling** | Tailwind CSS + shared `packages/ui` component library. |
| **BFF Layer** | Minimal Next.js API routes only for S3 webhook handling or third-party callbacks that must originate from the browser. |

**Frontend does NOT:** perform document parsing, embedding generation, vector search, or direct S3 object writes (all go through the Express API).

---

## 4. Backend Responsibilities (`apps/api` — Express.js)

| Concern | Responsibility |
|---|---|
| **REST API** | Express controllers/routes for all domain resources (users, orgs, memberships, documents, conversations, messages, audit logs). |
| **API Documentation** | Swagger / OpenAPI spec served from the Express API. |
| **Authentication** | JWT access tokens (15 min), refresh tokens (7 days, HttpOnly secure cookie), bcrypt password hashing, email verification. |
| **Authorization** | Organization-scoped RBAC: `owner`, `admin`, `member`, `viewer`. Middleware enforces resource ownership and role-based access. |
| **Document Management** | Metadata CRUD, presigned S3 POST/GET URLs, processing status transitions, file type/size validation. |
| **Ingestion Pipeline** | BullMQ producers (on document upload) and consumers (parse → chunk → embed → upsert to pgvector). |
| **RAG Orchestration** | LangChain.js service: embed user query, cosine-similarity search against `document_chunks`, assemble context, generate answer with citations, stream tokens via SSE. |
| **Conversation/Message** | CRUD for conversations and messages, message source linkage, streaming responses via SSE. |
| **Audit Logging** | Immutable append-only audit log for all mutating actions. |
| **Background Jobs** | BullMQ workers for document ingestion, embedding regeneration. |

**Backend does NOT:** render HTML pages, hold long-lived file streams, or embed documents synchronously in the HTTP request cycle.

---

## 5. Authentication & Authorization Architecture

### 5.1 Authentication
- **Strategy:** Stateless JWT + rotating refresh tokens.
- **Access Token:** JWT, 15-minute TTL, signed with `JWT_ACCESS_SECRET`, contains `sub` (userId), `orgId` (current org), `role`, `email`.
- **Refresh Token:** JWT, 7-day TTL, signed with `JWT_REFRESH_SECRET`, stored server-side in Redis (jti + expiry) for revocation; issued as an `HttpOnly; Secure; SameSite=Strict` cookie.
- **Passwords:** bcrypt (salt rounds 12), never stored plaintext.
- **Email Verification:** Token-based verification flow; unverified users can log in but cannot create organizations or upload documents.
- **Session:** Refresh endpoint rotates refresh tokens (old jti revoked, new issued). Logout revokes the refresh token.

### 5.2 Authorization (RBAC, organization-scoped)
Roles (per organization membership):

| Role | Permissions |
|---|---|
| `owner` | Full org control including billing, delete org, transfer ownership |
| `admin` | Manage members, documents, settings; cannot delete org |
| `member` | Upload, read, search documents; chat; cannot manage members |
| `viewer` | Read documents and chat only |

**Enforcement:** Express middleware (`requireRole`, `requirePermission`, `organizationScoped`). Every document/conversation/message query is filtered by `organization_id` via the authenticated user's active membership. Cross-organization access is denied by default. Frontend permission checks are never trusted.

### 5.3 Mermaid — Auth Flow

```mermaid
sequenceDiagram
    participant U as User
    participant W as Web (Next.js)
    participant A as API (Express.js)
    participant R as Redis
    participant DB as PostgreSQL

    U->>W: Login (email/password)
    W->>A: POST /api/v1/auth/login
    A->>DB: Validate credentials + membership
    A->>R: Store refresh token jti (7d TTL)
    A-->>W: Set access token (memory) + refresh token (HttpOnly cookie)
    W-->>U: Redirect to dashboard

    note over U,A: Subsequent API calls
    U->>W: GET /api/v1/documents
    W->>A: Request + Authorization: Bearer <access>
    A->>A: Verify access token signature & expiry
    A->>DB: Query documents WHERE organization_id = user.orgId
    A-->>W: 200 + documents
    W-->>U: Render document list

    note over U,A: Access token expired (401)
    W->>A: POST /api/v1/auth/refresh (cookie sent automatically)
    A->>R: Validate refresh token jti, rotate
    A-->>W: New access token + new refresh cookie
    W->>A: Retry original request
```

---

## 6. S3 Document Storage Strategy

| Concern | Decision |
|---|---|
| **Bucket** | Single bucket `knowledgeos-{env}` (e.g., `knowledgeos-dev`, `knowledgeos-prod`). |
| **Key Prefix** | `uploads/{organizationId}/{documentId}/{fileName}` — organization isolation at the storage layer. |
| **Upload Flow** | Client requests presigned POST URL from API → browser uploads directly to S3 → S3 event / status update → API marks document `processing` and enqueues BullMQ ingestion job. |
| **Download Flow** | Client requests presigned GET URL from API → browser downloads directly from S3 (API never proxies file bytes). |
| **Encryption** | SSE-S3 (AES-256) at rest; TLS in transit. |
| **Access** | Bucket policy denies public read; presigned URLs are short-lived (15 min upload / 60 min download). |
| **Lifecycle** | Delete failed uploads after 7 days. |
| **File Types Allowed** | `.pdf`, `.txt`, `.md`, `.docx`, `.html`. Max size 25 MB per document. |

---

## 7. BullMQ Background Processing Architecture

| Concern | Decision |
|---|---|
| **Queue Backing** | Redis (`REDIS_URL`). |
| **Queues** | `document-ingestion` (primary). |
| **Producers** | Express API `documents` route enqueues a job on successful S3 upload completion. |
| **Consumers (Workers)** | BullMQ processors in `apps/api/src/jobs/`. Concurrency tuned per worker type. |
| **Job Flow** | `ingest-document` → parse file (text extraction) → chunk (800 tokens, 120 overlap) → generate embeddings (OpenAI) → upsert vectors to `document_chunks` → mark document `indexed`. |
| **Failure Handling** | 3 retries with exponential backoff; failed jobs move document to `error` status. |
| **Idempotency** | Jobs keyed by `documentId`; re-upload replaces existing chunks (delete + re-insert). |

**Mermaid — Ingestion Pipeline**

```mermaid
flowchart TD
    Start([Document Upload Complete]) --> Enqueue[Enqueue ingest-document job]
    Enqueue --> Worker1{BullMQ Worker: parse}
    Worker1 --> Extract[Extract text from PDF/TXT/MD/DOCX]
    Extract --> Chunk[Split into chunks: 800 tokens, 120 overlap]
    Chunk --> Worker2{BullMQ Worker: embed}
    Worker2 --> Embed[OpenAI text-embedding-3-small: 1536 dims]
    Embed --> Upsert[Upsert chunks + vectors into document_chunks]
    Upsert --> Mark[Mark document status = indexed]
    Mark --> End([Ready for RAG queries])
    Worker1 -->|Failure| Retry[Retry x3 with backoff]
    Retry -->|Exhausted| Error[Document status = error + alert]
```

---

## 8. LangChain RAG Pipeline

### 8.1 Pipeline Stages

1. **Authenticate** — Verify user and organization membership.
2. **Query Embedding** — User message embedded via OpenAI `text-embedding-3-small` (1536 dims).
3. **Vector Search** — Cosine similarity search against `document_chunks.embedding` restricted to the user's `organization_id` (via document join). Top-K = 5 chunks.
4. **Context Assembly** — Retrieved chunks ordered by relevance; truncated to fit model context window.
5. **Generation** — Chat model (OpenAI GPT-4o-mini or GPT-4o) generates answer with system instruction to cite sources using chunk IDs; never invent citations or page numbers.
6. **Citation Mapping** — API maps cited chunk IDs back to `document_chunks` → `documents` to produce source links.
7. **Streaming** — Tokens streamed to the client via SSE.
8. **Persistence** — User message + assistant message + `message_sources` rows written to PostgreSQL.
9. **Insufficient Evidence** — If no chunks meet the similarity threshold, explicitly state the knowledge base does not contain the answer.

### 8.2 Mermaid — RAG Query Flow

```mermaid
sequenceDiagram
    participant U as User
    participant W as Web
    participant A as API (Express.js)
    participant L as LangChain.js
    participant OAI as OpenAI API
    participant DB as PostgreSQL + pgvector

    U->>W: Ask question
    W->>A: GET /api/v1/rag/chat/stream (question, conversationId)
    A->>DB: Verify conversation belongs to user's org
    A->>L: Embed question (text-embedding-3-small)
    L->>OAI: Create embedding
    OAI-->>L: 1536-dim vector
    L->>DB: SELECT chunks WHERE org = user.org ORDER BY embedding <=> query LIMIT 5
    DB-->>L: Top chunks + content
    L-->>A: Return context chunks
    A->>L: Generate answer with citations (GPT-4o-mini)
    L->>OAI: Chat completion (streaming)
    OAI-->>L: Token stream
    L-->>A: Stream tokens + source chunk IDs
    A-->>W: SSE stream (tokens + sources)
    W-->>U: Render streaming answer + citations
    A->>DB: INSERT user message, assistant message, message_sources
```

---

## 9. Environment Variables

### 9.1 Root / Shared

| Variable | Example | Required | Description |
|---|---|---|---|
| `NODE_ENV` | `development` | Yes | Runtime environment |
| `LOG_LEVEL` | `debug` | No | Logging verbosity |

### 9.2 API (`apps/api/.env`)

| Variable | Example | Required | Description |
|---|---|---|---|
| `DATABASE_URL` | `postgresql://user:pass@localhost:5432/knowledgeos` | Yes | PostgreSQL connection string |
| `REDIS_URL` | `redis://localhost:6379` | Yes | BullMQ / cache backend |
| `JWT_ACCESS_SECRET` | `...` | Yes | Access token signing secret |
| `JWT_REFRESH_SECRET` | `...` | Yes | Refresh token signing secret |
| `JWT_ACCESS_TTL` | `15m` | No | Access token TTL |
| `JWT_REFRESH_TTL` | `7d` | No | Refresh token TTL |
| `BCRYPT_SALT_ROUNDS` | `12` | No | Password hashing cost |
| `OPENAI_API_KEY` | `sk-...` | Yes | OpenAI API key |
| `OPENAI_EMBEDDING_MODEL` | `text-embedding-3-small` | Yes | Embedding model (1536 dims) |
| `OPENAI_CHAT_MODEL` | `gpt-4o-mini` | Yes | Chat model for RAG answers |
| `EMBEDDING_DIMENSIONS` | `1536` | Yes | Must match pgvector column |
| `CHUNK_SIZE_TOKENS` | `800` | No | RAG chunk size |
| `CHUNK_OVERLAP_TOKENS` | `120` | No | RAG chunk overlap |
| `RAG_TOP_K` | `5` | No | Top-K retrieved chunks |
| `AWS_REGION` | `us-east-1` | Yes | S3 region |
| `AWS_ACCESS_KEY_ID` | `...` | Yes | S3 credentials |
| `AWS_SECRET_ACCESS_KEY` | `...` | Yes | S3 credentials |
| `S3_BUCKET` | `knowledgeos-dev` | Yes | Documents bucket |
| `S3_PRESIGNED_UPLOAD_EXPIRY` | `900` | No | Presigned POST TTL seconds |
| `S3_PRESIGNED_GET_EXPIRY` | `3600` | No | Presigned GET TTL seconds |
| `FRONTEND_URL` | `http://localhost:3000` | Yes | CORS origin |
| `API_URL` | `http://localhost:4000` | No | API base URL |

### 9.3 Web (`apps/web/.env`)

| Variable | Example | Required | Description |
|---|---|---|---|
| `NEXT_PUBLIC_API_URL` | `http://localhost:4000` | Yes | Backend API base URL |
| `NEXT_PUBLIC_APP_NAME` | `KnowledgeOS` | No | App display name |

---

## 10. Testing Strategy

| Layer | Tool | Scope | Location |
|---|---|---|---|
| **Unit** | Jest | Pure functions, validators, services without DB | `*.spec.ts` |
| **Integration** | Jest + Testcontainers (PostgreSQL + Redis) | Express controllers + DB, BullMQ workers, auth middleware | `apps/api/test/integration/` |
| **Contract** | Supertest | OpenAPI/Zod schema validation of request/response | `apps/api/test/integration/` |
| **E2E** | Playwright | Critical user journeys (login → upload → ask question) | `apps/web/tests/e2e/` |
| **Vector** | pgvector test container | Similarity search correctness, index usage (EXPLAIN) | `apps/api/test/integration/` |

**CI Pipeline:** lint → typecheck → unit tests → integration tests (ephemeral DB/Redis via Testcontainers) → build. E2E runs on merge to `main` against a preview environment.

**Test Data:** Seeded via `packages/db/seed/nexora-seed.ts` (see Raw Data Plan in `docs/database-design.md`).

---

## 11. Architecture Diagrams

### 11.1 High-Level System Diagram

```mermaid
C4Context
    title System Context — KnowledgeOS

    Person(user, "Knowledge Worker", "Uploads documents and asks questions")
    System(api, "KnowledgeOS API", "Express.js REST API", "Handlers auth, documents, RAG, ingestion")
    System(web, "KnowledgeOS Web", "Next.js App Router", "Browser UI")
    SystemDb(db, "PostgreSQL + pgvector", "Relational + vector store", "Users, docs, chunks, conversations, audit")
    System(cache, "Redis", "BullMQ queues + refresh token store", "Background job processing")
    System_Ext(s3, "AWS S3", "Object storage", "Document binaries")
    System_Ext(openai, "OpenAI API", "Embeddings + chat completions", "text-embedding-3-small, GPT-4o-mini")

    Rel(user, web, "Uses", "HTTPS")
    Rel(web, api, "Calls REST API", "JSON / HTTPS")
    Rel(api, db, "Reads/Writes", "SQL / TCP")
    Rel(api, cache, "Enqueues jobs / stores refresh tokens", "Redis protocol")
    Rel(api, s3, "Presigned URLs / events", "HTTPS")
    Rel(api, openai, "Embeddings + chat", "HTTPS")
```

### 11.2 Container Diagram

```mermaid
C4Container
    title Container Diagram — KnowledgeOS

    Person(user, "Knowledge Worker")
    System_Boundary(knowledgeos, "KnowledgeOS") {
        Container(web, "Web Application", "Next.js, React, TypeScript", "Browser UI, auth, chat, document library")
        Container(api, "API Application", "Express.js, TypeScript", "Auth, documents, RAG orchestration, ingestion workers")
        ContainerDb(db, "Database", "PostgreSQL 16 + pgvector", "Users, orgs, documents, chunks, conversations, messages, audit")
        Container(cache, "Cache / Queue", "Redis", "BullMQ queues, refresh token store")
    }
    System_Ext(s3, "AWS S3", "Document object storage")
    System_Ext(openai, "OpenAI API", "Embeddings & chat completions")

    Rel(user, web, "Uses")
    Rel(web, api, "REST API + SSE", "JSON/HTTPS")
    Rel(api, db, "SQL")
    Rel(api, cache, "Redis")
    Rel(api, s3, "Presigned URLs + events")
    Rel(api, openai, "REST API")
```

---

## 12. Decision Log Pointer

Architectural trade-offs and rationale are recorded in `docs/decisions.md`. This document is the single source of truth for system structure; implementation must conform to it unless a decision record is amended through the approval process.

**Next step:** Review and approve this architecture before any application code is generated.