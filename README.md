# VaultNexa

**VaultNexa** is a secure document-sharing and access-control web application built for the **TrustVault** challenge. Every authorization decision is enforced on the server against PostgreSQL, document bytes are stored privately outside any public static path, access revocation takes effect immediately, and every security-relevant action is recorded in a PostgreSQL-enforced append-only, hash-chained audit trail.

## Architecture Overview

- **Backend (`server/`)**: TypeScript + Express API (`createApp`), parameterized PostgreSQL (`pg`) queries, server-side `scrypt` password hashing (`crypto.scrypt` + `timingSafeEqual`), opaque 256-bit `HttpOnly` session tokens stored hashed (`SHA-256`) in `sessions`, and Zod request validation.
- **Database (`server/src/db/migrations/001_initial.sql`)**: PostgreSQL schema with `users`, `sessions`, `documents`, `document_blobs` (`BYTEA`), `document_shares` (partial unique index on active shares `WHERE revoked_at IS NULL`), and `audit_logs` protected by the `trg_audit_logs_immutable` `BEFORE UPDATE OR DELETE` trigger and a serialized SHA-256 hash chain.
- **Frontend (`client/`)**: React + Vite single-page application served directly by Express in production (`client/dist`) so cookies stay same-origin with zero CORS token exposure.

## Security Guarantees Implemented

| Guarantee | Implementation |
| --- | --- |
| **G1 — No unauthorised access** | UUIDv4 document IDs; zero static upload directory; every `/api/documents/*` route runs [`resolveDocumentAccess`](server/src/services/documentService.ts) on PostgreSQL state. |
| **G2 — Immediate revocation** | Revoking sets `revoked_at = NOW()` in `document_shares`. Both `/api/documents/:id/*` and `/api/documents/shared-token/:token/*` query live unrevoked DB state with `Cache-Control: no-store`. |
| **G3 — Permission levels enforced** | `view` allows `/view` (`Content-Disposition: inline` + sandbox CSP); `download` is required for `/download`. View-only users receive `403` on `/download` and cannot share. |
| **G4 — Owners only** | `share`, `revoke`, `delete`, and per-document audit reads require `doc.owner_id === actor.id` (or `actor.role === 'admin'`). |
| **G5 — Tamper-evident audit trail** | Every `REGISTER`, `LOGIN`, `LOGIN_FAILED`, `LOGOUT`, `UPLOAD`, `SHARE`, `REVOKE`, `VIEW`, `DOWNLOAD`, and `DELETE` appends one row inside the action's transaction, protected by `trg_audit_logs_immutable` and verified via [`verifyAuditChain`](server/src/services/auditService.ts). |

## Prerequisites

- **Node.js** 20+ (tested on Node 24)
- **PostgreSQL** 14+ (local Postgres, or cloud Postgres such as Neon, Render Postgres, or Supabase)

## Local Setup

1. **Install dependencies**:
   ```bash
   npm install
   ```

2. **Configure environment**:
   ```bash
   cp .env.example .env
   ```
   Edit `.env` and set `DATABASE_URL` to your PostgreSQL database, for example:
   ```env
   DATABASE_URL=postgresql://postgres:postgres@localhost:5432/vaultnexa
   ```
   *(For quick local testing without installing PostgreSQL, you can temporarily use `DATABASE_URL=pglite://.vaultnexa-pgdata`, which runs an embedded disk-persisted PostgreSQL cluster. Always use a full PostgreSQL server URL for production deployment.)*

3. **Run database migrations**:
   ```bash
   npm run migrate
   ```

4. **(Optional) Seed an admin user**:
   Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env`, then run:
   ```bash
   npm run seed
   ```

5. **Run in development mode** (Express API on `:4000`, Vite frontend on `:5173`):
   ```bash
   npm run dev
   ```

6. **Run production build locally**:
   ```bash
   npm run build
   npm start
   ```

## Running Tests & Type Checks

The automated test suite uses Vitest + Supertest against real PostgreSQL execution (`@electric-sql/pglite`, including PL/pgSQL triggers and `BYTEA` blobs) so anyone can run all security and threat-model proofs with zero external DB setup:

```bash
npm test
npm run lint
```

Test suites:
- `server/tests/auth.test.ts` — Password hashing, server-side sessions, role injection prevention, login audit logging.
- `server/tests/guarantees.test.ts` — End-to-end verification of hard gates **G1–G5**.
- `server/tests/threats.test.ts` — Proof tests mapped 1:1 to `THREATS.md`.

## Deployment (Render Blueprint)

This repository includes `render.yaml` for one-click deployment on Render with managed PostgreSQL:

1. Push your repository to GitHub (keep it **private** until the challenge deadline!).
2. In Render, choose **New + -> Blueprint** and connect your repository.
3. Render provisions the PostgreSQL database (`vaultnexa-db`) and web service (`vaultnexa`), runs `npm ci && npm run build`, runs `npm run migrate && npm start`, and exposes your public HTTPS URL.
4. *(Optional)* Run `npm run seed` from the Render shell if you want a seeded `admin` account.
