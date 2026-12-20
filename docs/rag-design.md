# KnowledgeOS RAG Pipeline Design

**Document:** RAG Design  
**Status:** Draft — Pending Approval  
**Owner:** Principal Software Architect  
**Date:** 2026-12-17

---

## 1. Overview

The Retrieval-Augmented Generation (RAG) pipeline allows users to ask natural-language questions against their organization's indexed documents and receive grounded, cited answers. The pipeline is implemented with the **direct OpenAI SDK** (no LangChain.js) orchestrating **OpenAI** embedding and chat models, with **pgvector** as the vector store, accessed through the **Express.js** backend. (See ADR-009.)

**Design goals:**
- Organization-scoped retrieval (users never see other orgs' documents).
- Source citations for every factual claim; never invent citations or page numbers.
- Streaming responses for low perceived latency.
- Deterministic persistence of questions, answers, and sources for audit and history.
- If sufficient evidence is unavailable, explicitly state the knowledge base does not contain the answer.

---

## 2. Models & Configuration

| Component | Model | Purpose |
|---|---|---|
| Embeddings | `text-embedding-3-small` | 1536-dimensional vectors for document chunks and queries |
| Chat | `gpt-4o-mini` | Answer generation with citation instructions |
| Embedding dimensions | 1536 | Matches `document_chunks.embedding vector(1536)` |
| Distance metric | Cosine | `<=>` operator in pgvector |

**Configuration:** `OPENAI_EMBEDDING_MODEL`, `OPENAI_CHAT_MODEL`, `EMBEDDING_DIMENSIONS`, `CHUNK_SIZE_TOKENS`, `CHUNK_OVERLAP_TOKENS`, `RAG_TOP_K` (env variables).

---

## 3. Pipeline Stages

### Stage 1 — Document Indexing (Offline, BullMQ)

Runs asynchronously after document upload. Handled by Express.js BullMQ workers in `apps/api/src/jobs/`.

1. **Parse** — Extract text from PDF/TXT/MD/DOCX (custom `documentParser`; not LangChain loaders). Preserve page-level metadata.
2. **Normalize** — Clean and normalize extracted text.
3. **Chunk** — Split into chunks of **800 tokens** with **120 tokens overlap**. Each chunk gets `chunk_index`, `token_count`, and metadata (page, section, byte offsets).
4. **Embed** — Call OpenAI `text-embedding-3-small` per chunk (batched).
5. **Upsert** — Insert rows into `document_chunks` with `embedding vector(1536)`.
6. **Update document** — Set `status = 'indexed'`, `chunk_count = N`.

Idempotency: re-processing a document deletes existing chunks and re-inserts.

### Stage 2 — Question Answering (Online)

Per the locked RAG requirements:

1. **Authenticate user** — Verify access token.
2. **Validate organization membership** — Confirm user belongs to the organization.
3. **Generate query embedding** — Embed the question with `text-embedding-3-small` → 1536-dim vector.
4. **Apply document access filters** — Restrict search to documents in the user's organization that are `indexed` and not soft-deleted.
5. **Retrieve relevant chunks** — Cosine similarity search, Top-K = 5.
6. **Build context** — Assemble retrieved chunks into context, ordered by relevance, truncated to fit model context window.
7. **Generate answer** — OpenAI chat model generates answer with system prompt requiring citations from context only.
8. **Return answer and source references** — Stream tokens via SSE; include source document references.

### Stage 3 — Vector Retrieval (pgvector)

```sql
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

- **Top-K:** 5 chunks (`RAG_TOP_K`).
- **Similarity threshold:** tunable; chunks below threshold are excluded.
- **Organization filter:** enforced via `documents.organization_id` join — no cross-org leakage.

### Stage 4 — Context Assembly

- Retrieved chunks sorted by similarity descending.
- Concatenated into a context block with source markers (`[Source: <document title>]`).
- Truncated to fit within the chat model's context window.

### Stage 5 — Answer Generation (Direct OpenAI SDK + Streaming)

System prompt (abbreviated):

```
You are a helpful assistant for the organization's internal knowledge base.
Answer using ONLY the provided context. If the answer is not in the context,
say that the knowledge base does not contain the answer. Cite sources using
[Source: <document title>] after each factual claim. Be concise and professional.
Never invent citations or page numbers.
```

- Model: `gpt-4o-mini` (configurable via `OPENAI_CHAT_MODEL`).
- Streaming: tokens streamed back via SSE as they arrive.

### Stage 6 — Citation Mapping

Cited `document_chunk_id` values are mapped back to:
- `documents.title`
- `documents.id`

Returned as `message_sources` for the UI to render as clickable citation links.

### Stage 7 — Persistence

All within a single transaction:
1. `INSERT messages (role='user', ...)`
2. `INSERT messages (role='assistant', ...)`
3. `INSERT message_sources (message_id, document_id, document_chunk_id, relevance_score)`

### Stage 8 — Streaming Delivery (SSE)

Event stream over `POST /api/v1/chat/stream` (JSON body `{ question, topK?, conversationId? }`):
- `data: { type: "sources", sources: [...] }` — sent FIRST with retrieved chunks
- `data: { type: "token", content: "..." }` — incremental answer tokens
- `data: { type: "done" }` — stream complete
- `data: { type: "error", ... }` — on failure (no `done`, no persistence)

---

## 4. Mermaid Diagrams

### 4.1 RAG Query Flow

```mermaid
sequenceDiagram
    participant U as User
    participant W as Web (Next.js)
    participant A as API (Express.js)
    participant OAI as OpenAI API
    participant DB as PostgreSQL + pgvector

    U->>W: Type question + send
    W->>A: POST /api/v1/chat/stream (JSON { question })
    A->>DB: Verify conversation belongs to org
    A->>OAI: Create embedding (text-embedding-3-small)
    OAI-->>A: 1536-dim vector
    A->>DB: Cosine similarity search, org-filtered, TOP k
    DB-->>A: Top chunks + content + doc titles
    A->>OAI: Build context + system prompt, chat completion (streaming)
    OAI-->>A: Token stream
    A-->>W: SSE stream (sources, tokens, done)
    W-->>U: Render streaming answer + citations
    A->>DB: TXN: insert user msg, assistant msg, message_sources
```

### 4.2 Document Indexing Flow (BullMQ Worker)

```mermaid
flowchart TD
    Start([S3 upload complete]) --> Enqueue[Enqueue ingest-document job]
    Enqueue --> Parse[Parse document text<br/>pdf-parse / text; preserve page metadata]
    Parse --> Normalize[Normalize text]
    Normalize --> Chunk[Chunk: 800 tokens, 120 overlap]
    Chunk --> Embed[Batch embed via direct OpenAI SDK<br/>text-embedding-3-small]
    Embed --> Upsert[Upsert into document_chunks<br/>vector(1536)]
    Upsert --> Update[Update document status = indexed]
    Update --> End([Ready for retrieval])
    Parse -->|Unsupported file| Fail[Mark document error]
    Embed -->|OpenAI failure| Retry[Retry x3, backoff]
    Retry -->|Exhausted| Fail
```

---

## 5. RAG Components (Direct OpenAI SDK — No LangChain)

> **Implementation reality:** The pipeline uses the direct OpenAI SDK and custom services, NOT LangChain.js. This section documents the draft mapping; the actual components are:

| Component | Actual Implementation | Role |
|---|---|---|
| Embeddings | `embeddingService.generateBatchEmbeddings` (OpenAI SDK batch) | `text-embedding-3-small` calls |
| Text Splitting | `textChunker` (gpt-3-encoder) | Chunking: 800 tokens, 120 overlap |
| Vector Store | Custom pgvector client (`node-postgres` + SQL) | pgvector accessed directly via SQL |
| Chat Model | `chatService.executeRAG` (OpenAI SDK streaming) | `gpt-4o-mini` streaming |
| Prompt | `ragPrompt.buildUserPrompt` | System + user message construction |
| Output Parser | Direct streaming text accumulation | Plain text answer |

The `langchain` npm package is installed in `backend/package.json` but is NOT imported anywhere; it is an unused dependency. (See ADR-009.)

---

## 6. Retrieval Configuration (Initial Evaluation Settings)

| Parameter | Value | Notes |
|---|---|---|
| Chunk size | 800 tokens | Initial setting, not permanent |
| Chunk overlap | 120 tokens | Initial setting, not permanent |
| Top-K chunks | 5 | Retrieved per query |
| Similarity threshold | Tunable | Chunks below threshold excluded |
| Temperature | 0.2 | Low for factual, grounded answers |

---

## 7. Error Handling & Fallbacks

| Failure | Behavior |
|---|---|
| OpenAI embedding failure | Return 502; do not persist partial answer |
| pgvector search failure | Return 503; no answer generated |
| No chunks above threshold | Answer: "The knowledge base does not contain information relevant to your question." (no sources) |
| LLM stream interruption | Persist partial assistant message with `metadata.streamInterrupted = true` |
| Conversation not found / wrong org | 404 / 403 |

---

## 8. Evaluation Strategy (Raw Data Plan)

Using the 10 seeded Nexora documents, automated RAG evaluation tests verify:

| Question | Expected Source | Min Similarity | Answer Must Contain |
|---|---|---|---|
| "What is the home office stipend amount?" | Work From Home Policy | 0.75 | `$100` |
| "Are default exports allowed in TypeScript?" | Code Review Guidelines | 0.75 | `No`, `named exports` |
| "Who is the incident commander for SEV-1?" | Incident Response Policy | 0.75 | `engineering manager` |
| "What is the per-meal travel limit?" | Expense Reimbursement Policy | 0.75 | `$60` |
| "Is multi-factor authentication mandatory?" | Password and Access Policy | 0.75 | `Yes` |

Tests assert:
1. Retrieved chunks include the expected document.
2. `message_sources` row is created linking assistant message → document chunk.
3. Answer text contains expected keywords.
4. Cross-org query returns no results (tenant isolation).
5. No invented citations or page numbers.

---

## 9. Approval Checklist

- [ ] Embedding model `text-embedding-3-small` (1536 dims) matches `pgvector` column
- [ ] Cosine distance (`<=>`) with HNSW index for retrieval
- [ ] Organization-scoped retrieval via JOIN on `documents.organization_id`
- [ ] Direct OpenAI SDK used for embedding, splitting (custom chunker), and chat orchestration (no LangChain)
- [ ] Chunking: 800 tokens / 120 overlap / Top 5
- [ ] Streaming via SSE
- [ ] Citations mapped to `message_sources`; no invented citations
- [ ] Full persistence in a single transaction
- [ ] Insufficient-evidence fallback defined
- [ ] Evaluation Q&A pairs defined against Nexora seed data
- [ ] Error handling and fallback behavior defined

**Next step:** Review and approve this RAG design before proceeding to development planning.