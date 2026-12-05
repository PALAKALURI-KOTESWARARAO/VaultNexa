# Threat Model & Verification (`THREATS.md`)

This document details the concrete attack vectors analyzed for **VaultNexa**, the server-side controls preventing each attack, and the automated tests in `server/tests/` that verify each mitigation.

---

## Threat Matrix

### T1 — Insecure Direct Object Reference (IDOR) / Guessing Document IDs (G1)
- **Attack**: An authenticated user guesses or copies a document UUID (`GET /api/documents/:id`, `/view`, `/download`, `/messages`) or calls the API directly bypassing the UI.
- **How VaultNexa stops it**:
  1. All IDs are 128-bit random UUIDv4 values (`crypto.randomUUID()`), not sequential integers.
  2. There is no public `/uploads` static directory; file bytes live in `document_blobs` (`BYTEA`) and are streamed only by Express after authorization.
  3. Every endpoint calls [`resolveDocumentAccess`](server/src/services/documentService.ts), which verifies `doc.owner_id === actor.id` or an active `document_shares` row (`revoked_at IS NULL`) in PostgreSQL. On denial, `403` is returned with zero metadata leakage (no title, filename, or owner email).
- **Proof tests**:
  - `server/tests/guarantees.test.ts`: `"G1: Private by default — unshared users cannot reach metadata, view, download, or audit"`
  - `server/tests/messages.test.ts`: `"blocks unshared outsiders and revoked recipients from reading or sending messages (G1, G2)"`

### T2 — Post-Revocation Access & Stolen Share Token Replay (G1, G2)
- **Attack**: A colleague bookmarks a direct download URL (`/api/documents/:id/download`) or a share-token URL (`/api/documents/shared-token/:token/view`), or leaks a share token to another logged-in user, and replays it after the owner revokes access.
- **How VaultNexa stops it**:
  1. Share tokens are **never** stateless bearer capabilities. Every `/shared-token/:token` and `/shared-token/:token/*` request requires a valid `HttpOnly` session cookie AND queries PostgreSQL to verify **both** `shared_with_user_id === req.user.id` and `revoked_at IS NULL` and `documents.deleted_at IS NULL`.
  2. Revocation immediately sets `revoked_at = NOW()` inside a database transaction (`revokeShare`).
  3. Re-sharing rotates `share_token`, invalidating older tokens.
  4. Document responses set `Cache-Control: no-store, no-cache, must-revalidate, private` to prevent browser/proxy caching after revocation.
- **Proof tests**:
  - `server/tests/guarantees.test.ts`: `"G2: Immediate revocation — direct IDs and previously issued share tokens stop working immediately"`
  - `server/tests/guarantees.test.ts`: `"Owner audit summary and share-token metadata respect ownership and revocation"`
  - `server/tests/threats.test.ts`: `"T1 (Stolen Share Token Replay): share token fails when presented by a different logged-in user"`

### T3 — View-to-Download Privilege Escalation (G3)
- **Attack**: A user granted `view` permission hides/bypasses UI restrictions and directly hits `GET /api/documents/:id/download` or `GET /api/documents/shared-token/:token/download`, or tries to re-share the document with a third party.
- **How VaultNexa stops it**:
  1. `accessDocumentContent(..., 'download')` requires `access.canDownload`, which is `true` only for the owner or an active share where `permission === 'download'`. View-only users receive `403 DOWNLOAD_FORBIDDEN`.
  2. `shareDocument` requires `access.canManage` (`owner` or `admin`), refusing view/download recipients with `403 OWNER_ONLY`.
- **Proof tests**:
  - `server/tests/guarantees.test.ts`: `"G3: Permission levels enforced server-side — view-only cannot download or re-share"`

### T4 — Unauthorized Management / Destructive Actions (G4)
- **Attack**: A non-owner (including a colleague with `download` access or an unrelated user) calls `POST /api/documents/:id/shares`, `DELETE /api/documents/:id/shares/:userId`, `DELETE /api/documents/:id`, or `GET /api/audit/documents/:id`.
- **How VaultNexa stops it**:
  - Every management and per-document audit route verifies `doc.owner_id === req.user.id || req.user.role === 'admin'` on the server, returning `403` otherwise.
- **Proof tests**:
  - `server/tests/guarantees.test.ts`: `"G4: Owners (or admin) only can share, revoke, or delete a document"`

### T5 — Role Escalation via Self-Registration
- **Attack**: An attacker sends `{"email":"...", "name":"...", "password":"...", "role":"admin"}` to `POST /api/auth/register` (mass assignment).
- **How VaultNexa stops it**:
  1. `registerSchema` uses Zod `.strict()`, rejecting unexpected fields like `role` with `400 VALIDATION_ERROR`.
  2. Even at the service layer (`registerUser`), the `INSERT INTO users` statement hardcodes `'user'` as the `role` literal.
- **Proof tests**:
  - `server/tests/auth.test.ts`: `"rejects self-registration attempting to inject role=admin"`

### T6 — Stored XSS via Malicious SVG or HTML Document / Avatar Upload
- **Attack**: An attacker uploads an `.svg` or `.html` document (or `.svg` profile avatar) containing `<script>fetch('/api/documents/...')</script>`.
- **How VaultNexa stops it**:
  1. Session cookies are `HttpOnly` (unreadable from `document.cookie`).
  2. Inline `/view` responses force `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; sandbox` and `X-Content-Type-Options: nosniff`, executing any active content inside an isolated null origin with scripts disabled.
  3. The React viewer renders `image/svg+xml` and `text/html` strictly inside `<iframe sandbox="" />`.
  4. Profile avatar uploads (`POST /api/auth/profile/avatar`) strictly allow safe raster types (`image/png`, `image/jpeg`, `image/webp`) and reject `image/svg+xml`.
- **Proof tests**:
  - `server/tests/threats.test.ts`: `"T2 (Stored XSS via SVG/HTML upload): inline /view applies strict sandbox CSP and nosniff"`
  - `server/tests/auth.test.ts`: `"supports uploading/fetching/removing raster profile avatar and blocks SVG avatars"`

### T7 — Path Traversal & `Content-Disposition` Header Injection
- **Attack**: An attacker uploads a file named `../../etc/passwd` or `"evil\r\nSet-Cookie: x=1"`.
- **How VaultNexa stops it**:
  - `sanitizeFilename` strips directory components via `path.basename`, removes quotes, backslashes, semicolons, and control/CRLF characters, and stores bytes in PostgreSQL `BYTEA` keyed by UUID rather than disk paths.
- **Proof tests**:
  - `server/tests/threats.test.ts`: `"T3 (Filename / Header Injection & Path Traversal): strips traversal and CRLF characters"`

### T8 — Audit Trail Tampering, Gaps, or Deletion via Document Cascade (G5)
- **Attack**:
  1. Someone tries to edit or delete `audit_logs` entries via API or SQL.
  2. An owner deletes a document expecting `ON DELETE CASCADE` to wipe its audit trail.
  3. Concurrent requests race and create gaps or fork the audit log.
- **How VaultNexa stops it**:
  1. Zero `PUT`/`PATCH`/`DELETE` API routes exist for audit logs.
  2. PostgreSQL trigger `trg_audit_logs_immutable` (`BEFORE UPDATE OR DELETE ON audit_logs`) raises an exception on any mutation attempt.
  3. `audit_logs.document_id` has **no** `ON DELETE CASCADE`, and documents use soft-delete (`deleted_at`) while purging only `document_blobs`, so the document's audit trail remains readable by the owner and admin after deletion.
  4. `appendAuditEntryInTx` acquires `pg_advisory_xact_lock` inside the action's transaction and links each row with `prev_hash` and `entry_hash` (SHA-256 over sequence, actor, action, document, canonical JSON details, timestamp, and `prev_hash`). [`verifyAuditChain`](server/src/services/auditService.ts) detects any historical tampering.
- **Proof tests**:
  - `server/tests/guarantees.test.ts`: `"G5: Audit trail writes exactly one entry per action, survives doc deletion, and is DB-immutable"`
  - `server/tests/threats.test.ts`: `"T4 (Audit Log Tampering Detection): hash chain verification catches tampered rows if trigger were bypassed"`
  - `server/tests/threats.test.ts`: `"T5 (Global Audit Log Isolation): ordinary users cannot read global audit endpoint"`

### T9 — Brute-Force Credential Stuffing, Session Fixation & Duplicate Case-Variant Accounts
- **Attack**:
  1. An attacker brute-forces passwords via `/api/auth/login`.
  2. An attacker pre-plants a session cookie or registers `Alice@Example.com` when `alice@example.com` already exists.
- **How VaultNexa stops it**:
  1. `loginUser` tracks consecutive failed attempts per user in PostgreSQL and locks the account for 5 minutes after 5 failed attempts (`429 ACCOUNT_LOCKED`, logged to `audit_logs`), alongside IP rate limiting (`express-rate-limit`).
  2. `registerUser` and `loginUser` revoke any prior session token sent by the client before issuing a fresh 256-bit session token.
  3. Case-insensitive unique index `idx_users_email_lower` on `LOWER(email)` enforces exact email uniqueness.
- **Proof tests**:
  - `server/tests/auth.test.ts`: `"enforces exact name, email, strong password, case-insensitive uniqueness, and 5-attempt lockout"`

### T10 — Password Reset Token Replay & Account Enumeration
- **Attack**: An attacker requests a password reset to probe whether an email exists, replays a reset token twice, or steals an active session after a victim resets their password.
- **How VaultNexa stops it**:
  1. `POST /api/auth/forgot-password` returns a uniform response regardless of whether the email exists, and never returns reset links when `NODE_ENV === 'production'`.
  2. Reset tokens are 256-bit random values stored SHA-256-hashed with a 15-minute TTL and atomic single-use consumption (`used_at IS NULL`).
  3. `resetPasswordWithToken` deletes **all** active sessions for the user and clears any brute-force lockout, logging `PASSWORD_RESET` in `audit_logs`.
- **Proof tests**:
  - `server/tests/auth.test.ts`: `"handles forgot-password uniformly, enforces single-use reset tokens, revokes sessions, and audits reset"`

### T11 — Fake, Disposable & Bot Registrations
- **Attack**: Automated bots or fake accounts sign up with `<script>` names, repeated-character mashes (`Aaaa`), placeholder names (`Test User`, `Admin`), or disposable/nonexistent email domains (`mailinator.com`, `yopmail.com`).
- **How VaultNexa stops it**:
  1. [`isValidDisplayName`](server/src/utils/sanitize.ts) enforces realistic Unicode names (2–80 chars, rejecting scripts, digits-only, repeated characters, and placeholder tokens).
  2. [`isRealNonFakeEmail`](server/src/utils/sanitize.ts) and [`verifyEmailDomainExists`](server/src/utils/sanitize.ts) reject disposable/placeholder domains and verify DNS MX / RFC 5321 A records for real email domains.
- **Proof tests**:
  - `server/tests/auth.test.ts`: `"rejects fake/placeholder names, disposable email domains, and fake email local-parts"`
