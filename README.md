# VaultNexa (TrustVault)

**VaultNexa** is a secure document-sharing and access-control web application built for the **TrustVault** challenge. Every authorization decision is enforced on the server against PostgreSQL, uploaded files are stored privately outside any public static path, access revocation takes effect immediately across all endpoints and share tokens, and every security-relevant event is recorded in a PostgreSQL-enforced append-only, SHA-256 hash-chained audit trail.

## Features & Pages

- **Enterprise Auth Gateway (`/login`, `/register`, `/forgot-password`, `/reset-password`)**:
  - Server-side `scrypt` password hashing, opaque 256-bit `HttpOnly` sessions stored SHA-256-hashed in PostgreSQL (`sessions`), session rotation on login/register, 5-attempt failed-login lockout, single-use 15-minute password reset tokens, and strict real-user validation (rejecting fake/placeholder names, disposable domains, and nonexistent DNS MX domains while accepting genuine email IDs).
- **Document Vault Dashboard (`/`)**:
  - Private-by-default document uploads (up to 25 MB, with optional client-side fast optimization for large gallery images and live upload progress), KPI summary cards, `All` / `My Documents` / `Shared With Me` tabs, search, **Quick Share** modal with colleague autocomplete, and document deletion.
- **Document Workspace (`/documents/:id`) & Share Link View (`/shared/:token`)**:
  - Sandboxed document reader (`no-store`, `nosniff`, CSP `sandbox` on inline `/view`), permission-gated downloads (`403` for view-only users), fast sharing/revocation controls, per-document audit trail, and persistent paginated **Document Messages** restricted strictly to the owner and active shared collaborators.
- **Audit Trails (`/audit`, `/admin/audit`) & Profile / Theme**:
  - **Audit Trail (`/audit`)** for every document owner across all documents they own, **Global Audit (`/admin/audit`)** for administrators, live SHA-256 hash-chain verification, **Account Profile** modal (raster avatar uploads stored in PostgreSQL `BYTEA`, SVG blocked), and a **Light / Dark** theme toggle.

## Security Guarantees Implemented

| Guarantee | Implementation |
| --- | --- |
| **G1 — No unauthorised access** | UUIDv4 document IDs; zero static upload directory; every `/api/documents/*` route runs [`resolveDocumentAccess`](server/src/services/documentService.ts) on PostgreSQL state. |
| **G2 — Immediate revocation** | Revoking sets `revoked_at = NOW()` in `document_shares`. Both `/api/documents/:id/*`, `/api/documents/:id/messages`, and `/api/documents/shared-token/:token/*` query live unrevoked DB state with `Cache-Control: no-store`. |
| **G3 — Permission levels enforced** | `view` allows `/view` (`Content-Disposition: inline` + sandbox CSP); `download` is required for `/download`. View-only users receive `403` on `/download` and cannot share. |
| **G4 — Owners only** | `share`, `revoke`, `delete`, and per-document audit reads require `doc.owner_id === actor.id` (or `actor.role === 'admin'`). |
| **G5 — Tamper-evident audit trail** | Every `REGISTER`, `LOGIN`, `LOGIN_FAILED`, `ACCOUNT_LOCKED`, `LOGOUT`, `PASSWORD_RESET_REQUEST`, `PASSWORD_RESET`, `UPLOAD`, `SHARE`, `REVOKE`, `VIEW`, `DOWNLOAD`, and `DELETE` appends one row inside the action's transaction, protected by `trg_audit_logs_immutable` and verified via [`verifyAuditChain`](server/src/services/auditService.ts). |

## Database Migrations

Located in `server/src/db/migrations/`:
- `001_initial.sql` — `users`, `sessions`, `documents`, `document_blobs`, `document_shares`, `audit_logs`, and `trg_audit_logs_immutable`.
- `002_document_messages.sql` — `document_messages` (`seq BIGSERIAL`) for unlimited paginated collaborator messaging.
- `003_password_resets.sql` — `password_reset_tokens` and password-reset audit actions.
- `004_user_profiles.sql` — `avatar_data BYTEA` and `avatar_mime` on `users`.
- `005_account_security.sql` — Case-insensitive unique index `idx_users_email_lower` and brute-force lockout columns (`failed_login_attempts`, `locked_until`).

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
   *(For quick local runs without installing PostgreSQL, you can use `DATABASE_URL=pglite://vaultnexa-pgdata`, which runs an embedded disk-persisted PostgreSQL cluster stored in your OS temp directory. Always use a full PostgreSQL server URL for production deployment.)*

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

## GitHub Workflow

### Clone the repository

On a new machine, run:

```bash
git clone https://github.com/PALAKALURI-KOTESWARARAO/VaultNexa.git
cd VaultNexa
```

If Git reports missing author information, configure it once:

```bash
git config --global user.name "Your Name"
git config --global user.email "you@example.com"
```

### Commit and push changes

From the repository directory, review your changes, stage them, and review the staged files before committing:

```bash
git status
git add -A
git status --short
git commit -m "Describe your change"
git push origin main
```

The `.gitignore` excludes `.env`; do not commit environment files, credentials, or other secrets. GitHub may ask you to authenticate when pushing.

## Running Tests & Type Checks

The automated test suite uses Vitest + Supertest against real PostgreSQL execution (`@electric-sql/pglite`, including PL/pgSQL triggers and `BYTEA` blobs) so anyone can run all security and threat-model proofs with zero external DB setup:

```bash
npm test
npm run lint
```

Test suites (**22 tests across 4 files**):
- `server/tests/auth.test.ts` — Password hashing, server-side sessions, role injection prevention, login/lockout audit logging, password reset token lifecycle, raster avatar security, and fake/disposable user rejection.
- `server/tests/guarantees.test.ts` — End-to-end verification of hard gates **G1–G5** plus owner audit summary and share-token metadata.
- `server/tests/threats.test.ts` — Proof tests mapped to `THREATS.md`.
- `server/tests/messages.test.ts` — Document message access control (G1/G2), pagination, and authenticated colleague lookup.

## Deployment (Render Blueprint)

This repository includes `render.yaml` for one-click deployment on Render with managed PostgreSQL:

1. Push your repository to GitHub and confirm its visibility meets your challenge or distribution requirements.
2. In Render, choose **New + -> Blueprint** and connect your repository.
3. Render provisions the PostgreSQL database (`vaultnexa-db`) and web service (`vaultnexa`), runs `npm ci && npm run build`, runs `npm run migrate && npm start`, and exposes your public HTTPS URL.
4. *(Optional)* Run `npm run seed` from the Render shell if you want a seeded `admin` account.
