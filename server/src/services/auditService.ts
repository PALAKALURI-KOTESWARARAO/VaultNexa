import crypto from 'node:crypto';
import type { DbPool, DbQueryable } from '../db/pool.js';
import { canonicalJson } from '../utils/sanitize.js';
import { sha256Hex } from './cryptoService.js';

export type AuditAction =
  | 'REGISTER'
  | 'LOGIN'
  | 'LOGIN_FAILED'
  | 'ACCOUNT_LOCKED'
  | 'LOGOUT'
  | 'PASSWORD_RESET_REQUEST'
  | 'PASSWORD_RESET'
  | 'UPLOAD'
  | 'SHARE'
  | 'REVOKE'
  | 'VIEW'
  | 'DOWNLOAD'
  | 'DELETE';

export interface AuditEntryInput {
  actorId: string | null;
  actorEmail: string;
  action: AuditAction;
  documentId?: string | null;
  documentTitle?: string | null;
  targetUserId?: string | null;
  targetEmail?: string | null;
  details?: Record<string, unknown>;
}

export interface AuditLogRow {
  seq: string;
  id: string;
  actor_id: string | null;
  actor_email: string;
  action: AuditAction;
  document_id: string | null;
  document_title: string | null;
  target_user_id: string | null;
  target_email: string | null;
  details: Record<string, unknown>;
  prev_hash: string;
  entry_hash: string;
  created_at: Date | string;
}

export interface AuditChainVerification {
  valid: boolean;
  totalEntries: number;
  brokenAtSeq: number | null;
  reason?: string;
}

export const AUDIT_GENESIS_HASH = '0'.repeat(64);
const AUDIT_LOCK_KEY = 982451653;

export function computeAuditHash(params: {
  seq: string;
  id: string;
  actorId: string | null;
  actorEmail: string;
  action: string;
  documentId: string | null;
  documentTitle: string | null;
  targetUserId: string | null;
  targetEmail: string | null;
  detailsJson: string;
  createdAtIso: string;
  prevHash: string;
}): string {
  const payload = [
    params.seq,
    params.id,
    params.actorId ?? '',
    params.actorEmail,
    params.action,
    params.documentId ?? '',
    params.documentTitle ?? '',
    params.targetUserId ?? '',
    params.targetEmail ?? '',
    params.detailsJson,
    params.createdAtIso,
    params.prevHash,
  ].join('|');
  return sha256Hex(payload);
}

/**
 * Appends a single tamper-evident audit entry inside an existing transaction.
 * Uses a transaction-scoped advisory lock to serialize hash chain tips.
 */
export async function appendAuditEntryInTx(
  tx: DbQueryable,
  input: AuditEntryInput
): Promise<AuditLogRow> {
  await tx.query('SELECT pg_advisory_xact_lock($1)', [AUDIT_LOCK_KEY]);

  const tipResult = await tx.query<{ entry_hash: string }>(
    'SELECT entry_hash FROM audit_logs ORDER BY audit_logs.seq DESC LIMIT 1'
  );
  const prevHash = tipResult.rows[0]?.entry_hash ?? AUDIT_GENESIS_HASH;

  const seqResult = await tx.query<{ seq: string }>(
    "SELECT nextval(pg_get_serial_sequence('audit_logs', 'seq'))::text AS seq"
  );
  const seq = seqResult.rows[0].seq;

  const id = crypto.randomUUID();
  const createdAt = new Date();
  const createdAtIso = createdAt.toISOString();
  const detailsObj = input.details ?? {};
  const detailsJson = canonicalJson(detailsObj);

  const entryHash = computeAuditHash({
    seq,
    id,
    actorId: input.actorId,
    actorEmail: input.actorEmail,
    action: input.action,
    documentId: input.documentId ?? null,
    documentTitle: input.documentTitle ?? null,
    targetUserId: input.targetUserId ?? null,
    targetEmail: input.targetEmail ?? null,
    detailsJson,
    createdAtIso,
    prevHash,
  });

  const inserted = await tx.query<AuditLogRow>(
    `INSERT INTO audit_logs (
      seq, id, actor_id, actor_email, action,
      document_id, document_title, target_user_id, target_email,
      details, prev_hash, entry_hash, created_at
    ) VALUES (
      $1::bigint, $2, $3, $4, $5,
      $6, $7, $8, $9,
      $10::jsonb, $11, $12, $13
    )
    RETURNING
      seq::text AS seq, id, actor_id, actor_email, action,
      document_id, document_title, target_user_id, target_email,
      details, prev_hash, entry_hash, created_at`,
    [
      seq,
      id,
      input.actorId,
      input.actorEmail,
      input.action,
      input.documentId ?? null,
      input.documentTitle ?? null,
      input.targetUserId ?? null,
      input.targetEmail ?? null,
      detailsJson,
      prevHash,
      entryHash,
      createdAtIso,
    ]
  );

  return inserted.rows[0];
}

export async function appendAuditEntry(db: DbPool, input: AuditEntryInput): Promise<AuditLogRow> {
  return db.withTransaction((tx) => appendAuditEntryInTx(tx, input));
}

export async function getDocumentAuditLogs(
  db: DbQueryable,
  documentId: string
): Promise<AuditLogRow[]> {
  const result = await db.query<AuditLogRow>(
    `SELECT
      seq::text AS seq, id, actor_id, actor_email, action,
      document_id, document_title, target_user_id, target_email,
      details, prev_hash, entry_hash, created_at
     FROM audit_logs
     WHERE document_id = $1
     ORDER BY audit_logs.seq DESC`,
    [documentId]
  );
  return result.rows;
}

export async function getAllAuditLogs(
  db: DbQueryable,
  limit = 200
): Promise<AuditLogRow[]> {
  const boundedLimit = Math.min(Math.max(1, limit), 500);
  const result = await db.query<AuditLogRow>(
    `SELECT
      seq::text AS seq, id, actor_id, actor_email, action,
      document_id, document_title, target_user_id, target_email,
      details, prev_hash, entry_hash, created_at
     FROM audit_logs
     ORDER BY audit_logs.seq DESC
     LIMIT $1`,
    [boundedLimit]
  );
  return result.rows;
}

export async function getOwnerAuditLogs(
  db: DbQueryable,
  ownerId: string,
  limit = 200
): Promise<AuditLogRow[]> {
  const boundedLimit = Math.min(Math.max(1, limit), 500);
  const result = await db.query<AuditLogRow>(
    `SELECT
      a.seq::text AS seq, a.id, a.actor_id, a.actor_email, a.action,
      a.document_id, a.document_title, a.target_user_id, a.target_email,
      a.details, a.prev_hash, a.entry_hash, a.created_at
     FROM audit_logs a
     INNER JOIN documents d ON d.id = a.document_id
     WHERE d.owner_id = $1
     ORDER BY a.seq DESC
     LIMIT $2`,
    [ownerId, boundedLimit]
  );
  return result.rows;
}

export async function verifyAuditChain(db: DbQueryable): Promise<AuditChainVerification> {
  const result = await db.query<AuditLogRow>(
    `SELECT
      seq::text AS seq, id, actor_id, actor_email, action,
      document_id, document_title, target_user_id, target_email,
      details, prev_hash, entry_hash, created_at
     FROM audit_logs
     ORDER BY audit_logs.seq ASC`
  );

  let expectedPrevHash = AUDIT_GENESIS_HASH;
  for (const row of result.rows) {
    if (row.prev_hash !== expectedPrevHash) {
      return {
        valid: false,
        totalEntries: result.rows.length,
        brokenAtSeq: Number(row.seq),
        reason: 'prev_hash link mismatch',
      };
    }

    const createdAtIso =
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : new Date(row.created_at).toISOString();

    const expectedEntryHash = computeAuditHash({
      seq: String(row.seq),
      id: row.id,
      actorId: row.actor_id,
      actorEmail: row.actor_email,
      action: row.action,
      documentId: row.document_id,
      documentTitle: row.document_title,
      targetUserId: row.target_user_id,
      targetEmail: row.target_email,
      detailsJson: canonicalJson((row.details ?? {}) as Record<string, unknown>),
      createdAtIso,
      prevHash: row.prev_hash,
    });

    if (row.entry_hash !== expectedEntryHash) {
      return {
        valid: false,
        totalEntries: result.rows.length,
        brokenAtSeq: Number(row.seq),
        reason: 'entry_hash digest mismatch',
      };
    }

    expectedPrevHash = row.entry_hash;
  }

  return {
    valid: true,
    totalEntries: result.rows.length,
    brokenAtSeq: null,
  };
}
