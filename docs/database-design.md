# KnowledgeOS Database Design

**Document:** Database Design  
**Status:** Draft — Pending Approval  
**Owner:** Principal Software Architect  
**Date:** 2026-12-17

---

## 1. Overview

PostgreSQL 16 with the **pgvector** extension is the primary datastore. It holds relational data (users, organizations, documents, conversations, messages) and vector embeddings (`document_chunks.embedding`) in the same instance, enabling ACID transactions across metadata and vector search.

**Key design principles:**
- UUID primary keys on all tables (no sequential IDs exposed externally).
- Every entity that can be owned belongs to an `organization_id` for multi-tenant isolation.
- Soft deletes via `deleted_at` (nullable timestamp); hard deletes are prohibited.
- `created_at` / `updated_at` on every table; `updated_at` maintained by trigger.
- `metadata` JSONB columns for extensible, schema-less attributes.
- Row-level security is NOT enabled; tenant isolation is enforced at the application layer via `organization_id` predicates (Express.js middleware), consistent across environments.

---

## 2. Extension & Vector Configuration

```sql
CREATE EXTENSION IF NOT EXISTS vector;

-- Embedding dimension must match the selected OpenAI model:
-- text-embedding-3-small = 1536 dimensions
CREATE TABLE document_chunks (
    ...
    embedding vector(1536),
    ...
);
```

**Distance operator:** Cosine distance (`<=>`) for semantic similarity. HNSW index with `vector_cosine_ops` for approximate nearest-neighbor search.

---

## 3. Entity Relationship Diagram (Mermaid)

```mermaid
erDiagram
    users ||--o{ memberships : "has"
    users ||--o{ documents : "owns"
    users ||--o{ conversations : "starts"
    users ||--o{ messages : "writes"
    users ||--o{ invitations : "invites"
    users ||--o{ audit_logs : "performs"

    organizations ||--o{ memberships : "contains"
    organizations ||--o{ documents : "contains"
    organizations ||--o{ conversations : "contains"
    organizations ||--o{ invitations : "issues"
    organizations ||--o{ audit_logs : "scopes"

    memberships }o--|| users : "belongs to"
    memberships }o--|| organizations : "belongs to"

    invitations }o--|| organizations : "for"
    invitations }o|| users : "invited by"

    documents ||--o{ document_chunks : "is split into"
    documents }o--|| organizations : "belongs to"
    documents }o|| users : "owned by"
    documents }o--|| message_sources : "referenced by"

    document_chunks }o--|| documents : "belongs to"
    document_chunks }o--|| message_sources : "cited by"

    conversations ||--o{ messages : "contains"
    conversations }o--|| organizations : "belongs to"
    conversations }o|| users : "started by"

    messages }o--|| conversations : "belongs to"
    messages }o--|| users : "written by"
    messages ||--o{ message_sources : "cites"

    message_sources }o--|| messages : "evidence for"
    message_sources }o--|| documents : "source document"
    message_sources }o--|| document_chunks : "source chunk"

    audit_logs }o--|| organizations : "scoped to"
    audit_logs }o--|| users : "performed by"
```

---

## 4. Table Definitions

### 4.1 `users`

Platform-level identity. One user can belong to multiple organizations via `memberships`.

| Column | Type | Nullable | Default | Description |
|---|---|---|---|---|
| `id` | UUID | NO | `gen_random_uuid()` | PK |
| `email` | VARCHAR(255) | NO | | Unique login identifier |
| `password_hash` | VARCHAR(255) | NO | | bcrypt hash |
| `first_name` | VARCHAR(100) | YES | | |
| `last_name` | VARCHAR(100) | YES | | |
| `avatar_url` | TEXT | YES | | S3 presigned URL or external avatar |
| `email_verified` | BOOLEAN | NO | `false` | |
| `email_verified_at` | TIMESTAMPTZ | YES | | |
| `created_at` | TIMESTAMPTZ | NO | `now()` | |
| `updated_at` | TIMESTAMPTZ | NO | `now()` | trigger-maintained |
| `deleted_at` | TIMESTAMPTZ | YES | | Soft delete |

**Indexes:**
- PK `id`
- UNIQUE `email` (where `deleted_at IS NULL`)
- `deleted_at` (partial, for soft-delete queries)

---

### 4.2 `organizations`

Top-level tenant container. All data is scoped to an organization.

| Column | Type | Nullable | Default | Description |
|---|---|---|---|---|
| `id` | UUID | NO | `gen_random_uuid()` | PK |
| `name` | VARCHAR(255) | NO | | Display name |
| `slug` | VARCHAR(100) | NO | | URL-friendly unique identifier |
| `domain` | VARCHAR(255) | YES | | Optional email domain for auto-membership |
| `settings` | JSONB | NO | `'{}'` | Org preferences |
| `created_by` | UUID | NO | references `users.id` | Owner creator |
| `created_at` | TIMESTAMPTZ | NO | `now()` | |
| `updated_at` | TIMESTAMPTZ | NO | `now()` | trigger-maintained |
| `deleted_at` | TIMESTAMPTZ | YES | | Soft delete |

**Indexes:**
- PK `id`
- UNIQUE `slug`
- `deleted_at` (partial)
- `created_by`

---

### 4.3 `memberships`

Join table linking users to organizations with RBAC roles.

| Column | Type | Nullable | Default | Description |
|---|---|---|---|---|
| `id` | UUID | NO | `gen_random_uuid()` | PK |
| `user_id` | UUID | NO | FK `users.id` | |
| `organization_id` | UUID | NO | FK `organizations.id` | |
| `role` | VARCHAR(20) | NO | `'member'` | `owner` \| `admin` \| `member` \| `viewer` |
| `status` | VARCHAR(20) | NO | `'active'` | `active` \| `invited` \| `inactive` |
| `joined_at` | TIMESTAMPTZ | YES | | When membership became active |
| `created_at` | TIMESTAMPTZ | NO | `now()` | |
| `updated_at` | TIMESTAMPTZ | NO | `now()` | trigger-maintained |

**Indexes:**
- PK `id`
- UNIQUE `(user_id, organization_id)`
- `(organization_id, role)`
- `(organization_id, status)`
- `user_id`

---

### 4.4 `invitations`

Pending organization invites sent by email.

| Column | Type | Nullable | Default | Description |
|---|---|---|---|---|
| `id` | UUID | NO | `gen_random_uuid()` | PK |
| `organization_id` | UUID | NO | FK `organizations.id` | |
| `email` | VARCHAR(255) | NO | | Invitee email |
| `role` | VARCHAR(20) | NO | `'member'` | Proposed role on acceptance |
| `token` | VARCHAR(255) | NO | | Unique single-use invite token |
| `inviter_id` | UUID | NO | FK `users.id` | Who sent the invite |
| `expires_at` | TIMESTAMPTZ | NO | | Invitation expiry |
| `accepted_at` | TIMESTAMPTZ | YES | | When accepted |
| `created_at` | TIMESTAMPTZ | NO | `now()` | |

**Indexes:**
- PK `id`
- UNIQUE `token`
- `(organization_id, email)`
- `expires_at`
- `inviter_id`

---

### 4.5 `documents`

Document metadata. Binary content lives in S3; this row holds metadata and processing state.

| Column | Type | Nullable | Default | Description |
|---|---|---|---|---|
| `id` | UUID | NO | `gen_random_uuid()` | PK |
| `organization_id` | UUID | NO | FK `organizations.id` | Tenant isolation |
| `owner_id` | UUID | NO | FK `users.id` | Uploader |
| `title` | VARCHAR(255) | NO | | Display title |
| `description` | TEXT | YES | | Optional description |
| `s3_key` | TEXT | NO | | Full S3 object key |
| `s3_bucket` | VARCHAR(255) | NO | | Bucket name |
| `file_name` | VARCHAR(255) | NO | | Original file name |
| `file_size` | BIGINT | NO | | Bytes |
| `mime_type` | VARCHAR(100) | NO | | e.g. `application/pdf` |
| `status` | VARCHAR(20) | NO | `'uploading'` | `uploading` \| `processing` \| `indexed` \| `error` |
| `category` | VARCHAR(50) | YES | | Document category |
| `metadata` | JSONB | NO | `'{}'` | Extensible attributes |
| `chunk_count` | INTEGER | NO | `0` | Number of indexed chunks |
| `created_at` | TIMESTAMPTZ | NO | `now()` | |
| `updated_at` | TIMESTAMPTZ | NO | `now()` | trigger-maintained |
| `deleted_at` | TIMESTAMPTZ | YES | | Soft delete |

**Indexes:**
- PK `id`
- `(organization_id, status)`
- `(organization_id, category)`
- `owner_id`
- `s3_key`
- `deleted_at` (partial)

---

### 4.6 `document_chunks`

Parsed text chunks with pgvector embeddings. Core of RAG retrieval.

| Column | Type | Nullable | Default | Description |
|---|---|---|---|---|
| `id` | UUID | NO | `gen_random_uuid()` | PK |
| `document_id` | UUID | NO | FK `documents.id` | Parent document |
| `content` | TEXT | NO | | Chunk text |
| `chunk_index` | INTEGER | NO | | Order within document (0-based) |
| `token_count` | INTEGER | YES | | Approximate token count |
| `embedding` | vector(1536) | NO | | OpenAI `text-embedding-3-small` vector |
| `metadata` | JSONB | NO | `'{}'` | Chunk-level attributes (page, section, offsets) |
| `created_at` | TIMESTAMPTZ | NO | `now()` | |

**Indexes:**
- PK `id`
- `document_id`
- `(document_id, chunk_index)`
- `embedding` using **HNSW** with `vector_cosine_ops`

**Vector index:**

```sql
CREATE INDEX ON document_chunks
USING hnsw (embedding vector_cosine_ops)
WITH (m = 16, ef_construction = 64);
```

**Constraints:** `chunk_index >= 0`; FK `ON DELETE CASCADE`.

---

### 4.7 `conversations`

Chat sessions scoped to a user and organization.

| Column | Type | Nullable | Default | Description |
|---|---|---|---|---|
| `id` | UUID | NO | `gen_random_uuid()` | PK |
| `organization_id` | UUID | NO | FK `organizations.id` | Tenant isolation |
| `user_id` | UUID | NO | FK `users.id` | Conversation owner |
| `title` | VARCHAR(255) | YES | | Auto-generated from first message |
| `metadata` | JSONB | NO | `'{}'` | Extensible |
| `created_at` | TIMESTAMPTZ | NO | `now()` | |
| `updated_at` | TIMESTAMPTZ | NO | `now()` | trigger-maintained |
| `deleted_at` | TIMESTAMPTZ | YES | | Soft delete |

**Indexes:**
- PK `id`
- `(organization_id, user_id, updated_at DESC)`
- `deleted_at` (partial)

---

### 4.8 `messages`

Individual chat messages (user or assistant).

| Column | Type | Nullable | Default | Description |
|---|---|---|---|---|
| `id` | UUID | NO | `gen_random_uuid()` | PK |
| `conversation_id` | UUID | NO | FK `conversations.id` | |
| `role` | VARCHAR(20) | NO | | `user` \| `assistant` \| `system` |
| `content` | TEXT | NO | | Message text |
| `metadata` | JSONB | NO | `'{}'` | Model, token count, finish reason |
| `created_at` | TIMESTAMPTZ | NO | `now()` | |

**Indexes:**
- PK `id`
- `(conversation_id, created_at ASC)`
- `role`

---

### 4.9 `message_sources`

Links assistant messages to the document chunks used as evidence (citations).

| Column | Type | Nullable | Default | Description |
|---|---|---|---|---|
| `id` | UUID | NO | `gen_random_uuid()` | PK |
| `message_id` | UUID | NO | FK `messages.id` | Assistant message |
| `document_id` | UUID | NO | FK `documents.id` | Source document |
| `document_chunk_id` | UUID | NO | FK `document_chunks.id` | Exact chunk cited |
| `relevance_score` | DOUBLE PRECISION | YES | | Cosine similarity at retrieval time |
| `created_at` | TIMESTAMPTZ | NO | `now()` | |

**Indexes / constraints:**
- PK `id`
- UNIQUE `(message_id, document_chunk_id)` — prevents duplicate source rows on retry
- `message_id`, `document_chunk_id`, `document_id` indexes

**Implementation notes:**
- Added by migration `012_add_message_sources.sql` (latest migration; not applied to the local `knowledgeos` DB, which is still at 001–008).
- `messages.sources` (JSONB) is retained for API/frontend compatibility; the relational table is populated transactionally alongside the assistant message by `conversationService.persistTurn()`.
- The migration backfills existing JSONB sources into `message_sources` where reliable `documentId`/`chunkId` UUIDs exist; `relevance_score` stays NULL for backfilled rows (the JSONB does not store similarity). Rows are inserted with `ON CONFLICT DO NOTHING`.
- `document_id`/`document_chunk_id` cascade on delete, so deleting a document removes its chunks and any source references that point at them (no orphaned citations).

---

### 4.10 `audit_logs`

Append-only, immutable audit trail for security-relevant actions.

| Column | Type | Nullable | Default | Description |
|---|---|---|---|---|
| `id` | UUID | NO | `gen_random_uuid()` | PK |
| `organization_id` | UUID | YES | FK `organizations.id` | Org context |
| `user_id` | UUID | YES | FK `users.id` | Actor |
| `action` | VARCHAR(100) | NO | | e.g. `document.upload`, `membership.create` |
| `resource_type` | VARCHAR(50) | NO | | `document` \| `organization` \| `user` \| `membership` |
| `resource_id` | UUID | YES | | Affected resource ID |
| `metadata` | JSONB | NO | `'{}'` | Before/after diff, IP, request ID |
| `ip_address` | INET | YES | | Client IP |
| `user_agent` | TEXT | YES | | Client UA |
| `created_at` | TIMESTAMPTZ | NO | `now()` | |

**Indexes:**
- PK `id`
- `(organization_id, created_at DESC)`
- `(user_id, created_at DESC)`
- `(action, created_at DESC)`
- `created_at`

**Constraints:** No `updated_at` or `deleted_at` — audit logs are append-only.

---

## 5. pgvector Document Chunk Schema (Detail)

```sql
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE document_chunks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    chunk_index INTEGER NOT NULL CHECK (chunk_index >= 0),
    token_count INTEGER,
    embedding vector(1536) NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX document_chunks_embedding_idx
ON document_chunks
USING hnsw (embedding vector_cosine_ops)
WITH (m = 16, ef_construction = 64);

-- Example retrieval query (used by RAG service)
SELECT dc.id, dc.content, d.title, d.id AS document_id,
       1 - (dc.embedding <=> $1::vector) AS similarity
FROM document_chunks dc
JOIN documents d ON d.id = dc.document_id
WHERE d.organization_id = $2
  AND d.deleted_at IS NULL
  AND d.status = 'indexed'
ORDER BY dc.embedding <=> $1::vector
LIMIT 5;
```

**Dimension note:** `text-embedding-3-small` produces 1536-dimensional vectors. If the model changes, update `EMBEDDING_DIMENSIONS`, the column definition, and re-index all chunks.

---

## 6. Timestamps & Soft Delete Pattern

- Every table has `created_at` and `updated_at` (except `audit_logs` and `message_sources`, which are insert-only).
- `updated_at` is maintained by a PostgreSQL trigger function `set_updated_at()`.
- Soft deletes use `deleted_at`; all application queries include `WHERE deleted_at IS NULL`.
- `audit_logs` is never soft-deleted; retention is handled by archival, not row deletion.

---

## 7. Raw Data Plan — Nexora Technologies Seed

### 7.1 Purpose

Seed 10 fictional knowledge documents for **Nexora Technologies**, a fictional SaaS company, to demonstrate document upload, ingestion, and RAG chat against a realistic internal knowledge base. All seeded content is **DEMO DATA** and does not represent actual legal requirements.

### 7.2 Seed Organization & User

| Field | Value |
|---|---|
| Organization | `Nexora Technologies` (slug: `nexora`) |
| Domain | `nexora.tech` |
| Seed User | `alice.chen@nexora.tech`, role `owner` |

### 7.3 The 10 Seed Documents

| # | Title | Format | Category | Description | Sample Q&A |
|---|---|---|---|---|---|
| 1 | Employee Handbook | `.pdf` | `hr` | Company overview, code of conduct, employment basics, workplace expectations. | Q: "What are the core working hours?" A: "Core hours are 10:00 AM to 4:00 PM local time." |
| 2 | Leave and Attendance Policy | `.pdf` | `hr` | Vacation, sick leave, personal time, attendance expectations, approval workflow. | Q: "How many vacation days do employees get per year?" A: "15 paid vacation days annually." |
| 3 | Work From Home Policy | `.docx` | `hr` | Remote work eligibility, home office stipend, core hours, equipment provisioning. | Q: "What is the home office stipend?" A: "$100 annually for equipment." |
| 4 | IT Security Guidelines | `.pdf` | `security` | Device security, network access, data handling, incident reporting. | Q: "Is full-disk encryption required on company laptops?" A: "Yes, all company devices must use full-disk encryption." |
| 5 | Password and Access Policy | `.pdf` | `security` | Password complexity, MFA requirements, access reviews, credential sharing prohibitions. | Q: "Is multi-factor authentication mandatory?" A: "Yes, MFA is required for all internal systems." |
| 6 | Employee Onboarding Guide | `.md` | `hr` | First-day schedule, equipment setup, system access, team introductions. | Q: "How do I request a laptop?" A: "Submit a request through the IT portal; devices ship within 3 business days." |
| 7 | Expense Reimbursement Policy | `.pdf` | `finance` | Submission limits, receipt requirements, approval workflow, payout schedule. | Q: "What is the per-meal limit for travel?" A: "$60 per day for meals while traveling." |
| 8 | Code Review Guidelines | `.md` | `engineering` | Pull request process, review standards, naming conventions, testing requirements. | Q: "Are default exports allowed in TypeScript?" A: "No, use named exports only." |
| 9 | Incident Response Policy | `.pdf` | `engineering` | Severity levels, on-call escalation, postmortem template, communication channels. | Q: "Who is the incident commander for SEV-1?" A: "The engineering manager on rotation." |
| 10 | Company FAQs | `.txt` | `general` | Common questions about benefits, payroll, IT, facilities, and company policies. | Q: "How do I reset my VPN password?" A: "Use the self-service portal at vpn.nexora.tech." |

### 7.4 Seed Script Location

`packages/db/seed/nexora-seed.js` — inserts organization, user, membership, and 10 document rows. Chunks and embeddings are generated by running the BullMQ ingestion worker against the seed documents (sample `.txt` / `.md` content included in `packages/db/seed/fixtures/`; `.pdf` / `.docx` fixtures are placeholder binaries).

### 7.5 Sample Question-Answer Pairs (for RAG evaluation)

| Question | Expected Source Doc | Expected Answer Contains |
|---|---|---|
| "What is the home office stipend amount?" | Work From Home Policy | `$100` |
| "Are default exports allowed in TypeScript?" | Code Review Guidelines | `No` / `named exports` |
| "Who is the incident commander for SEV-1?" | Incident Response Policy | `engineering manager` |
| "What is the per-meal travel limit?" | Expense Reimbursement Policy | `$60` |
| "Is multi-factor authentication mandatory?" | Password and Access Policy | `Yes` |

---

## 8. Migrations & Schema Management

- Single source of truth: `database/schema.sql` or raw SQL files in `database/migrations/`.
- Migrations applied on API startup via migration runner (not auto-migrate in production).
- Seed script run only in `development` and `test` environments; never in production.

---

## 9. Approval Checklist

- [ ] UUID primary keys on all 10 tables
- [ ] Foreign keys with `organization_id` tenant isolation
- [ ] Indexes on lookup, foreign key, and vector columns
- [ ] `created_at` / `updated_at` / `deleted_at` timestamps
- [ ] `pgvector` column `vector(1536)` for `text-embedding-3-small`
- [ ] HNSW index with `vector_cosine_ops`
- [ ] Soft-delete pattern documented
- [ ] 10 Nexora seed documents with exact titles from master prompt
- [ ] Migration and seed strategy defined

**Next step:** Review and approve this database design before proceeding to API contracts.