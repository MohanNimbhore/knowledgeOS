# KnowledgeOS

Enterprise AI knowledge management platform with Retrieval-Augmented Generation (RAG).

## Tech Stack

- **Frontend:** Next.js 14+, React, TypeScript, Tailwind CSS, shadcn/ui, Framer Motion
- **Backend:** Node.js, Express.js, TypeScript
- **Database:** PostgreSQL 16 + pgvector
- **AI:** OpenAI API, LangChain.js
- **Storage:** AWS S3
- **Background Jobs:** Redis, BullMQ
- **Validation:** Zod
- **API Docs:** Swagger / OpenAPI

## Project Structure

```
knowledgeos/
├── frontend/              # Next.js application
├── backend/               # Express.js API
├── database/              # PostgreSQL schema, migrations, seed
├── scripts/               # Utility scripts
├── docs/                  # Architecture and design documents
├── .env.example           # Environment variable template
├── .gitignore             # Git ignore rules
├── package.json           # Root workspace config
└── README.md              # This file
```

## Getting Started

### Prerequisites

- Node.js >= 20
- PostgreSQL 16 with pgvector extension
- Redis 7+
- AWS S3 bucket
- OpenAI API key

### Installation

```bash
# Install dependencies
npm install

# Copy environment variables
cp .env.example .env
# Edit .env with your values

# Set up the database
npm run db:migrate

# Seed demo data (development only)
npm run db:seed
```

### Development

```bash
# Start frontend (Next.js)
npm run dev:frontend

# Start backend (Express.js)
npm run dev:backend
```

The frontend runs on `http://localhost:3000` and the backend API on `http://localhost:4000`.

### Type Checking

```bash
npm run typecheck
```

### Linting

```bash
npm run lint
```

## P0 Modules (Current Scope)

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

P1/P2 modules are intentionally deferred until P0 is complete.

## Security

- Organization-level data isolation
- Role-based access control (RBAC)
- JWT access tokens + HttpOnly refresh tokens
- bcrypt password hashing
- Zod request validation
- Presigned S3 URLs (no direct file proxying)
- Audit logging (append-only)

## License

Private - Internal use only.
