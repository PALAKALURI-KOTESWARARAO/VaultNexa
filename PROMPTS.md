# AI Engineering Log (`PROMPTS.md`)

This log tracks key design decisions, subtle AI mistakes caught during development, and how each issue was resolved and verified.

> **Note for ongoing work**: Continue adding entries below as you test locally, deploy to Render/Railway, and perform manual adversarial checks.

---

## 1. Audit Log Immutability vs. Post-Insert Hash Computation
- **Initial AI approach**: Computed `audit_logs.entry_hash` using PostgreSQL's `DEFAULT NOW()` timestamp and auto-incremented `BIGSERIAL` `seq` *after* inserting, or relied on `NOW()` matching Node.js timestamps.
- **What was wrong**: Because `trg_audit_logs_immutable` forbids `UPDATE` on `audit_logs`, you cannot compute `entry_hash` in a second `UPDATE` query. Moreover, letting Postgres generate `NOW()` independently of Node.js makes deterministic hash recomputation fragile if client/DB clocks or microsecond formatting differ.
- **Fix applied**: Inside `appendAuditEntryInTx` (`server/src/services/auditService.ts`), we acquire `pg_advisory_xact_lock`, explicitly allocate `nextval(pg_get_serial_sequence('audit_logs', 'seq'))`, generate a single `createdAt = new Date()` ISO timestamp, canonically serialize nested `details` JSON (`canonicalJson` in `server/src/utils/sanitize.ts`), compute `entry_hash`, and perform a single `INSERT`. Verified with `verifyAuditChain` in `server/tests/guarantees.test.ts` and `server/tests/threats.test.ts`.

## 2. Document Deletion Wiping Audit History (`ON DELETE CASCADE`)
- **Initial risk**: Putting `REFERENCES documents(id) ON DELETE CASCADE` on `audit_logs` or `DELETE FROM documents` when an owner deletes a file.
- **What was wrong**: Deleting a document would either fail due to foreign-key constraints or cascade-delete the document's audit history, violating **G5** (*"entries cannot be altered or removed through the app. No gaps, no edits"*). Also, `resolveDocumentAccess` filtering `deleted_at IS NULL` would lock owners out of viewing audit trails for deleted documents.
- **Fix applied**:
  1. `audit_logs.document_id` intentionally has no `ON DELETE CASCADE` and stores a `document_title` snapshot.
  2. `deleteDocument` revokes active shares, purges sensitive file bytes from `document_blobs`, and soft-deletes `documents.deleted_at = NOW()`.
  3. `GET /api/audit/documents/:id` checks `documents` without filtering `deleted_at IS NULL`, allowing owners/admins to inspect deleted documents' trails (`G5` test).

## 3. React `StrictMode` Double-Mounting Firing Duplicate `VIEW` Audit Entries
- **Initial AI approach**: Fetching `/api/documents/:id/view` directly inside a plain `useEffect` in `DocumentPreview.tsx`.
- **What was wrong**: In React 19 `StrictMode` development mode, `useEffect` mounts twice, which would send two `GET /api/documents/:id/view` requests for a single page open and create duplicate `VIEW` rows in `audit_logs` (violating G5: *"writes exactly one entry"*).
- **Fix applied**: Added a short-lived in-flight deduplication map (`inFlightViews` in `client/src/components/DocumentPreview.tsx`) keyed by `viewUrl` so rapid StrictMode double-mounts share one HTTP request and record exactly one `VIEW` audit entry.

## 4. Inline Preview XSS Risk for Uploaded SVG / HTML Files
- **Initial AI approach**: Streaming `result.document.mimeType` with `Content-Disposition: inline` on `/api/documents/:id/view`.
- **What was wrong**: Serving `image/svg+xml` or `text/html` inline on the same origin without sandboxing lets an uploaded document execute `<script>` tags in the user's browser session.
- **Fix applied**:
  1. Server `sendDocumentBytes` (`server/src/routes/documents.ts`) adds `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; sandbox` and `X-Content-Type-Options: nosniff` on every `/view` response.
  2. Client `DocumentPreview.tsx` isolates `image/svg+xml` and `text/html` inside `<iframe sandbox="" />` and renders text types via React text nodes in `<pre>`. Verified in `server/tests/threats.test.ts` (`T2`).

## 5. Share-Token Preview MIME Type Hardcoded to `text/plain`
- **Initial AI mistake**: In `client/src/pages/SharedTokenPage.tsx`, `DocumentPreview` was initially passed `mimeType="text/plain"`.
- **What was wrong**: Opening a shared PNG or PDF via `/shared/:token` would try to decode binary bytes as UTF-8 text instead of using the server's `Content-Type` header.
- **Fix applied**: Updated `DocumentPreview.tsx` to read `res.headers.get('content-type')` when `mimeType="auto"`, and updated `SharedTokenPage.tsx` to pass `mimeType="auto"`, and later added `GET /api/documents/shared-token/:token` metadata lookup so shared links render the full reader and message thread.

## 6. Compiled Production Build Missing SQL Migration Files (`dist/db/migrations`)
- **Initial AI mistake**: `server/package.json` `build` ran `tsc -p tsconfig.json` only, while `server/src/db/migrate.ts` reads `.sql` files from `__dirname/migrations`. Also an initial `fs.cpSync` one-liner hit `EIO` in Windows sandboxed environments.
- **What was wrong**: TypeScript (`tsc`) does not copy `.sql` assets into `dist/`, so `node dist/index.js` in production (`npm start`) would fail with `ENOENT`.
- **Fix applied**: Created `server/scripts/copy-migrations.mjs` using `fs.mkdirSync` + `fs.copyFileSync` and wired it into `server/package.json`'s `build` script, with a fallback directory check in `migrate.ts`.

## 7. Windows `cmd.exe` Failures on Directory Names Containing `&`
- **Initial AI approach**: Standard npm scripts (`vitest run`, `tsc`, `vite`) rely on `.cmd` shims in `node_modules/.bin/`.
- **What was wrong**: Because the project folder name contains `&` (`... Sharing & Access Control`), Windows `cmd.exe` splits the command at `&` when resolving `.cmd` wrapper paths.
- **Fix applied**: Updated workspace `package.json` scripts to invoke the tool JS entrypoints directly via `node ../node_modules/...`, which works identically across Windows paths with `&` and Linux deployment containers.

## 8. Embedded PGlite File Locks Inside OneDrive & Multi-Statement Test Migrations
- **Initial AI approach**: Storing local embedded `pglite://` data inside `server/.vaultnexa-pgdata` (inside OneDrive) and keeping a separate `createPglitePool` helper in `server/tests/helpers/testApp.ts` that checked `text.includes('CREATE TRIGGER')`.
- **What was wrong**: OneDrive file sync held locks on `postmaster.pid`, crashing PGlite restarts (`_pg_initdb` `RuntimeError: unreachable`), and adding `002_document_messages.sql` (two SQL statements with no `CREATE TRIGGER`) broke `testApp.ts` with `"cannot insert multiple commands into a prepared statement"`.
- **Fix applied**: Moved relative `pglite://` data dirs to `os.tmpdir()` with stale lockfile cleanup in `server/src/db/pool.ts`, and unified `testApp.ts` to call `createPgPool('pglite://', false)` directly with `execScript`.

## 9. Password Reset Dev Preview Link Gating & RFC 5321 Email Validation
- **Initial AI considerations**: Exposing a password reset URL in HTTP JSON responses is an immediate account-takeover flaw if enabled in production; meanwhile, strict MX-only checks can reject legitimate custom domains that use implicit `A`-record mail routing.
- **Fix applied**: `config.devShowResetLink` is strictly gated to `NODE_ENV !== 'production' && process.env.DEV_SHOW_RESET_LINK === 'true'` (and tested as `undefined` in `auth.test.ts`), and `verifyEmailDomainExists` falls back to `dns.resolve4` on `ENODATA` per RFC 5321.

## 10. PostgreSQL Output Alias `seq::text AS seq` Shadowing `ORDER BY seq`
- **Initial AI mistake**: `getDocumentAuditLogs`, `getAllAuditLogs`, and `verifyAuditChain` in `server/src/services/auditService.ts` selected `seq::text AS seq` and sorted with unqualified `ORDER BY seq ASC` / `DESC`.
- **What was wrong**: Because each unit test had fewer than 10 audit entries, `'1'..'8'` sorted identically lexicographically and numerically. Once the live database exceeded 10 audit entries (`'10' < '2'` as text!), PostgreSQL resolved `ORDER BY seq` to the `TEXT` output alias instead of `audit_logs.seq`, breaking `verifyAuditChain` with a false `prev_hash link mismatch` at `seq = 10`.
- **Fix applied**: Table-qualified all `ORDER BY audit_logs.seq ASC` / `DESC` clauses in `auditService.ts` and added a 12+-entry regression test in `server/tests/guarantees.test.ts`.

## 11. `DocumentPreview` Blob URL Revocation & `view`-Only Visibility for Non-Image Files
- **Initial AI issues**:
  1. `DocumentPreview.tsx` listed an inline callback prop `onAccessError` in its `useEffect` dependency array, so parent state updates re-ran the effect cleanup and revoked active `blob:` URLs prematurely.
  2. Recipients granted `view`-only access to `.zip` folders, `.docx`/`.xlsx`/`.pptx`/`.odt` documents, video/audio, or `application/octet-stream` files only saw a generic binary placeholder (with `403` correctly blocking `/download`), making shared folders/documents unreadable inline.
- **Fix applied**:
  1. Stored `onAccessError` in a ref (`onAccessErrorRef`), added `resolveBlobMime` + extension fallback, and allowed `mediaSrc: ["'self'", 'blob:']` in CSP (`server/src/app.ts`).
  2. Built a zero-dependency client-side ZIP/OOXML parser (`client/src/utils/archivePreview.ts` using `DecompressionStream('deflate-raw')`) operating on the single `/view` fetch so **G5** still records exactly 1 `VIEW` audit entry while **G3** continues to block `/download`.
  3. Added multi-file and folder (`webkitdirectory`) upload support in `DashboardPage.tsx`.

---

## Manual Testing & Deployment Notes (Add your own findings here)
- [ ] Tested against external managed PostgreSQL (`postgresql://...` in `DATABASE_URL`) and verified migrations + seed script.
- [ ] Deployed to public URL and manually attacked with `curl` / DevTools as a second unprivileged account (G1–G5).
