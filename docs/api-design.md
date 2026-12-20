# KnowledgeOS API Design

**Document:** API Design  
**Status:** Draft — Pending Approval  
**Owner:** Principal Software Architect  
**Date:** 2026-12-17

---

## 1. Overview

A RESTful JSON API built with **Express.js** and JavaScript (CommonJS), served from `apps/api`. Base path: `/api/v1`.

**Conventions:**
- Resource-based URLs using plural nouns (`/documents`, `/conversations`).
- `GET` for reads, `POST` for creates, `PATCH` for partial updates, `DELETE` for soft deletes.
- All request/response bodies validated with Zod schemas (shared via `packages/types`).
- Standard error envelope: `{ error: { code, message, details? } }` with appropriate HTTP status codes.
- Pagination: cursor-based (`cursor`, `limit`) for lists; default limit 20, max 100.
- Authentication: Bearer access token in `Authorization` header; refresh token via `HttpOnly` cookie.
- Every response includes `X-Request-Id` for tracing.
- API documented with **Swagger / OpenAPI** (served from the Express app).

---

## 2. API Documentation (Swagger / OpenAPI)

- OpenAPI 3.0 spec generated and served at `/api/docs` (Swagger UI).
- Spec defined in `apps/api/swagger.js` and annotated on Express routes.
- All request/response schemas use shared Zod types from `packages/types`.

---

## 3. Authentication Endpoints

| Method | Path | Description | Auth |
|---|---|---|---|
| `POST` | `/auth/register` | Create user account | None |
| `POST` | `/auth/login` | Email/password login; sets refresh cookie | None |
| `POST` | `/auth/refresh` | Rotate access token using refresh cookie | Refresh cookie |
| `POST` | `/auth/logout` | Revoke refresh token, clear cookie | Refresh cookie |
| `POST` | `/auth/verify-email` | Verify email with token | None |

**POST /auth/register**
- Request: `{ email, password, firstName, lastName }`
- Response: `201 { user: User }`
- Errors: `409 EMAIL_ALREADY_EXISTS`, `400 VALIDATION_ERROR`

**POST /auth/login**
- Request: `{ email, password }`
- Response: `200 { user: User }` + Set-Cookie refresh token
- Errors: `401 INVALID_CREDENTIALS`, `403 EMAIL_NOT_VERIFIED`

---

## 4. Organizations

| Method | Path | Description | Auth |
|---|---|---|---|
| `POST` | `/organizations` | Create organization (becomes owner) | Access token |
| `GET` | `/organizations` | List user's organizations | Access token |
| `GET` | `/organizations/:id` | Get organization details | Access token + member |
| `PATCH` | `/organizations/:id` | Update settings (owner/admin) | Access token + admin+ |
| `DELETE` | `/organizations/:id` | Soft-delete organization (owner only) | Access token + owner |

**Create body:** `{ name, slug?, domain? }` → `201 { organization }`  
**List response:** `200 { organizations: Organization[], meta: { total } }`

---

## 5. Memberships & Invitations

| Method | Path | Description | Auth |
|---|---|---|---|
| `GET` | `/organizations/:orgId/memberships` | List members | Access token + member+ |
| `POST` | `/organizations/:orgId/memberships/invitations` | Invite user by email | Access token + admin+ |
| `POST` | `/invitations/:token/accept` | Accept invite (public, creates user if needed) | None |
| `PATCH` | `/organizations/:orgId/memberships/:userId` | Update role/status | Access token + admin+ |
| `DELETE` | `/organizations/:orgId/memberships/:userId` | Remove member | Access token + admin+ |

---

## 6. Documents

| Method | Path | Description | Auth |
|---|---|---|---|
| `POST` | `/documents` | Register document metadata + get presigned upload URL | Access token + member+ |
| `GET` | `/documents` | List documents (org-scoped, filter by status/category) | Access token + member+ |
| `GET` | `/documents/:id` | Get document metadata | Access token + member+ |
| `PATCH` | `/documents/:id` | Update title/description/category | Access token + owner/admin |
| `DELETE` | `/documents/:id` | Soft-delete document + remove chunks | Access token + owner/admin |
| `GET` | `/documents/:id/download-url` | Get presigned download URL | Access token + member+ |
| `POST` | `/documents/:id/reprocess` | Re-enqueue ingestion job | Access token + owner/admin |

**POST /documents**
- Request: `{ title, fileName, mimeType, fileSize, category? }`
- Response: `201 { document, uploadUrl, uploadFields }` (presigned S3 POST)
- S3 event → document status transitions `uploading` → `processing` → `indexed`/`error`

---

## 7. Document Chunks (Administrative/Read-Only)

| Method | Path | Description | Auth |
|---|---|---|---|
| `GET` | `/documents/:id/chunks` | List chunks for a document (debug/admin) | Access token + admin+ |

No public write endpoint — chunks are created only by BullMQ ingestion workers.

---

## 8. Conversations

| Method | Path | Description | Auth |
|---|---|---|---|
| `POST` | `/conversations` | Create a new conversation | Access token |
| `GET` | `/conversations` | List user's conversations (org-scoped) | Access token |
| `GET` | `/conversations/:id` | Get conversation with messages | Access token + participant |
| `PATCH` | `/conversations/:id` | Update title | Access token + owner |
| `DELETE` | `/conversations/:id` | Soft-delete conversation | Access token + owner |

---

## 9. Messages & RAG Chat

| Method | Path | Description | Auth |
|---|---|---|---|
| `POST` | `/messages` | Send a user message (non-streaming) | Access token |
| `POST` | `/chat/stream` | SSE stream: ask question, get streaming answer (actual implemented contract; ADR-015) | Access token |
| `GET` | `/rag/chat/stream` | (draft) SSE stream: ask question, get streaming answer — NOT implemented; superseded by POST /chat/stream | Access token |
| `GET` | `/conversations/:id/messages` | List messages | Access token + participant |
| `GET` | `/messages/:id/sources` | Get cited sources for an assistant message | Access token + participant |

**POST /messages** (non-streaming)
- Request: `{ conversationId, content }`
- Response: `201 { message, sources }`
**GET /rag/chat/stream** (SSE) — DRAFT, NOT IMPLEMENTED

> The implemented contract is `POST /api/chat/stream` with a JSON body and SSE events `sources` → `token` → `done`/`error` (see ADR-015 and the "Actual contract" note above). This GET/query-param variant with `data: { type: ... }` payloads is a draft design only.

Draft (not implemented): Query params `conversationId`, `content`. Event stream: `data: { type: "token", content: "..." }`, `data: { type: "sources", sources: [...] }`, `data: { type: "done" }`. Persists user message, assistant message, and `message_sources` on completion.

---

## 10. Audit Logs (Read-Only)

| Method | Path | Description | Auth |
|---|---|---|---|
| `GET` | `/audit-logs` | List audit logs (org-scoped) | Access token + admin+ |

---

## 11. Standard Response Envelopes

**Success (single resource):**
```json
{
  "data": { ... },
  "meta": { "requestId": "uuid" }
}
```

**Success (collection):**
```json
{
  "data": [ ... ],
  "meta": {
    "requestId": "uuid",
    "pagination": { "cursor": "...", "hasMore": true }
  }
}
```

**Error:**
```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "details": [ { "field": "email", "message": "Invalid email" } ]
  }
}
```

---

## 12. HTTP Status Code Usage

| Code | Usage |
|---|---|
| 200 | Successful GET/PATCH |
| 201 | Successful POST (create) |
| 204 | Successful DELETE (soft delete) |
| 400 | Validation error |
| 401 | Unauthorized (missing/invalid token) |
| 403 | Forbidden (insufficient role) |
| 404 | Resource not found |
| 409 | Conflict (duplicate email, duplicate slug) |
| 422 | Unprocessable (business rule violation) |
| 429 | Rate limited |
| 500 | Internal server error |

---

## 13. Rate Limiting

Implemented policy (user-aware keys; see `backend/src/middleware/rateLimiter.js`):

- Authenticated endpoints (chat, general API): limited **per authenticated user**. Chat: 30 requests/min/user. General API: 100 requests/min/user.
- Unauthenticated endpoints (login, register, refresh) run before authentication and have no user identity, so they are limited **per IP**. Login/register/refresh use a 15-minute window with failed-attempt tracking; successful refreshes are capped at 30/min.
- Redis failure falls back to in-memory counters (safe, per-process). Keys never use spoofable `X-Forwarded-For` for authenticated users; unauthenticated clients use the socket/connection IP.
- Over-limit returns `429` with `{ "error": { "code": "RATE_LIMITED", "message": ... } }` and `Retry-After` / `X-RateLimit-*` headers.

> Note: draft values in earlier sections (auth 5/min, general 100/min, RAG 20/min) were not applied blindly — live protections were retained and only the keying was corrected to user-aware.

---

## 14. Versioning

- URL versioning: `/api/v1/...`
- Breaking changes introduce `/api/v2/`; previous version supported for one release cycle.

---

## 15. CORS

- Allowed origins: `FRONTEND_URL` env var.
- Allowed headers: `Authorization`, `Content-Type`.
- Credentials: `true` (required for refresh-token cookies).

---

## 16. Example API Call: Ask a Question

**Request:**
```
POST /api/v1/chat/stream
Content-Type: application/json
Authorization: Bearer <access_token>

{ "question": "What is the home office stipend?" }
```

**Response (SSE):**
```
data: {"type":"token","content":"The home office stipend is "}

data: {"type":"token","content":"$100 annually. "}

data: {"type":"sources","sources":[{"documentId":"...","documentTitle":"Work From Home Policy","chunkId":"...","relevanceScore":0.92}]}

data: {"type":"done"}
```

---

## 17. Shared Zod Contracts (Future Plan)

Shared via `packages/types/src/api.js` (not yet implemented):

> **Note:** This section describes the planned shared contract layer. Currently, Zod schemas are defined inline in each workspace. A future milestone will extract shared schemas to `packages/types` for both frontend and backend consumption.

```javascript
// Example Zod schema structure (planned)
import { z } from 'zod';

export const UserSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  emailVerified: z.boolean(),
  createdAt: z.string().datetime(),
});

export const OrganizationSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  slug: z.string(),
  domain: z.string().optional(),
  settings: z.record(z.unknown()),
  createdAt: z.string().datetime(),
});

// ... additional schemas for Membership, Document, Message, MessageSource, PaginationMeta
```

---

## 18. Approval Checklist

- [ ] REST resource naming consistent (plural nouns)
- [ ] Auth endpoints (register/login/refresh/logout/verify-email) defined
- [ ] Organization, membership, invitation CRUD defined
- [ ] Document lifecycle: metadata → presigned URL → ingest → download
- [ ] RAG chat streaming via SSE endpoint defined
- [ ] Conversations and messages CRUD defined
- [ ] Audit logs read-only endpoint defined
- [ ] Swagger / OpenAPI documentation specified
- [ ] Standard success/error envelopes defined
- [ ] HTTP status codes and rate limiting policy defined
- [ ] CORS and versioning strategy defined
- [ ] Shared Zod contracts specified (future milestone)

**Next step:** Review and approve this API design before proceeding to RAG pipeline design.