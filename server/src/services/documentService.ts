import crypto from 'node:crypto';
import type { DbPool, DbQueryable } from '../db/pool.js';
import { HttpError } from '../middleware/errorHandler.js';
import { isValidUuid, normalizeMimeType, sanitizeFilename } from '../utils/sanitize.js';
import { appendAuditEntryInTx } from './auditService.js';
import type { PublicUser } from './authService.js';
import { generateOpaqueToken, sha256Hex } from './cryptoService.js';

export type SharePermission = 'view' | 'download';

export interface DocumentSummary {
  id: string;
  ownerId: string;
  ownerEmail: string;
  ownerName: string;
  title: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  sha256Hash: string;
  createdAt: string;
  activeShareCount?: number;
  messageCount?: number;
  myPermission: 'owner' | SharePermission;
  shareToken?: string;
}

export interface DocumentMessageInfo {
  seq: string;
  id: string;
  documentId: string;
  senderId: string;
  senderName: string;
  senderEmail: string;
  isOwner: boolean;
  body: string;
  createdAt: string;
}

export interface DocumentShareInfo {
  id: string;
  documentId: string;
  sharedWithUserId: string;
  sharedWithEmail: string;
  sharedWithName: string;
  permission: SharePermission;
  shareToken: string;
  createdAt: string;
}

export interface DocumentBlobResult {
  document: DocumentSummary;
  content: Buffer;
}

interface DocumentRow {
  id: string;
  owner_id: string;
  owner_email: string;
  owner_name: string;
  title: string;
  original_filename: string;
  mime_type: string;
  size_bytes: number;
  sha256_hash: string;
  created_at: Date | string;
  deleted_at: Date | string | null;
}

export interface ResolvedAccess {
  doc: DocumentRow;
  isOwner: boolean;
  isAdmin: boolean;
  sharePermission: SharePermission | null;
  shareToken: string | null;
  canView: boolean;
  canDownload: boolean;
  canManage: boolean;
}

function toDocumentSummary(
  row: DocumentRow,
  myPermission: 'owner' | SharePermission,
  extra?: { activeShareCount?: number; messageCount?: number; shareToken?: string }
): DocumentSummary {
  return {
    id: row.id,
    ownerId: row.owner_id,
    ownerEmail: row.owner_email,
    ownerName: row.owner_name,
    title: row.title,
    originalFilename: row.original_filename,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    sha256Hash: row.sha256_hash,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : new Date(row.created_at).toISOString(),
    myPermission,
    ...(extra?.activeShareCount !== undefined
      ? { activeShareCount: Number(extra.activeShareCount) }
      : {}),
    ...(extra?.messageCount !== undefined
      ? { messageCount: Number(extra.messageCount) }
      : {}),
    ...(extra?.shareToken ? { shareToken: extra.shareToken } : {}),
  };
}

/**
 * Central server-side authorization decision point (G1, G2, G3, G4).
 * Every document read, view, download, share, revoke, delete, and audit query
 * flows through this check on PostgreSQL state.
 */
export async function resolveDocumentAccess(
  db: DbQueryable,
  documentId: string,
  actor: PublicUser
): Promise<ResolvedAccess> {
  if (!isValidUuid(documentId)) {
    throw new HttpError(404, 'Document not found', 'DOCUMENT_NOT_FOUND');
  }

  const docRes = await db.query<DocumentRow>(
    `SELECT d.id, d.owner_id, u.email AS owner_email, u.name AS owner_name,
            d.title, d.original_filename, d.mime_type, d.size_bytes,
            d.sha256_hash, d.created_at, d.deleted_at
     FROM documents d
     INNER JOIN users u ON u.id = d.owner_id
     WHERE d.id = $1 AND d.deleted_at IS NULL`,
    [documentId]
  );

  const doc = docRes.rows[0];
  if (!doc) {
    throw new HttpError(404, 'Document not found', 'DOCUMENT_NOT_FOUND');
  }

  const isOwner = doc.owner_id === actor.id;
  const isAdmin = actor.role === 'admin';

  if (isOwner) {
    return {
      doc,
      isOwner: true,
      isAdmin,
      sharePermission: null,
      shareToken: null,
      canView: true,
      canDownload: true,
      canManage: true,
    };
  }

  const shareRes = await db.query<{ permission: SharePermission; share_token: string }>(
    `SELECT permission, share_token
     FROM document_shares
     WHERE document_id = $1
       AND shared_with_user_id = $2
       AND revoked_at IS NULL`,
    [documentId, actor.id]
  );

  const activeShare = shareRes.rows[0] ?? null;

  if (!activeShare && !isAdmin) {
    throw new HttpError(
      403,
      'Access denied: you do not have permission to access this document',
      'FORBIDDEN'
    );
  }

  return {
    doc,
    isOwner: false,
    isAdmin,
    sharePermission: activeShare?.permission ?? null,
    shareToken: activeShare?.share_token ?? null,
    canView: activeShare !== null,
    canDownload: activeShare?.permission === 'download',
    canManage: isAdmin,
  };
}

export async function uploadDocument(
  db: DbPool,
  actor: PublicUser,
  file: { originalname: string; mimetype: string; buffer: Buffer },
  rawTitle?: string
): Promise<DocumentSummary> {
  if (!file.buffer || file.buffer.length === 0) {
    throw new HttpError(400, 'Uploaded file cannot be empty', 'EMPTY_FILE');
  }

  const safeFilename = sanitizeFilename(file.originalname);
  const title = (rawTitle?.trim() || safeFilename).slice(0, 180);
  const mimeType = normalizeMimeType(file.mimetype);
  const sha256 = sha256Hex(file.buffer);
  const docId = crypto.randomUUID();

  const row = await db.withTransaction(async (tx) => {
    const inserted = await tx.query<Omit<DocumentRow, 'owner_email' | 'owner_name'>>(
      `INSERT INTO documents (
        id, owner_id, title, original_filename, mime_type, size_bytes, sha256_hash
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING id, owner_id, title, original_filename, mime_type, size_bytes, sha256_hash, created_at, deleted_at`,
      [docId, actor.id, title, safeFilename, mimeType, file.buffer.length, sha256]
    );

    await tx.query(
      'INSERT INTO document_blobs (document_id, content) VALUES ($1, $2)',
      [docId, file.buffer]
    );

    await appendAuditEntryInTx(tx, {
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'UPLOAD',
      documentId: docId,
      documentTitle: title,
      details: {
        originalFilename: safeFilename,
        mimeType,
        sizeBytes: file.buffer.length,
        sha256Hash: sha256,
      },
    });

    return inserted.rows[0];
  });

  return toDocumentSummary(
    { ...row, owner_email: actor.email, owner_name: actor.name },
    'owner',
    { activeShareCount: 0 }
  );
}

export async function listOwnedDocuments(
  db: DbPool,
  ownerId: string
): Promise<DocumentSummary[]> {
  const result = await db.query<
    DocumentRow & { active_share_count: string; message_count: string }
  >(
    `SELECT d.id, d.owner_id, u.email AS owner_email, u.name AS owner_name,
            d.title, d.original_filename, d.mime_type, d.size_bytes,
            d.sha256_hash, d.created_at, d.deleted_at,
            (
              SELECT COUNT(*)::text FROM document_shares s
              WHERE s.document_id = d.id AND s.revoked_at IS NULL
            ) AS active_share_count,
            (
              SELECT COUNT(*)::text FROM document_messages m
              WHERE m.document_id = d.id
            ) AS message_count
     FROM documents d
     INNER JOIN users u ON u.id = d.owner_id
     WHERE d.owner_id = $1 AND d.deleted_at IS NULL
     ORDER BY d.created_at DESC`,
    [ownerId]
  );

  return result.rows.map((r) =>
    toDocumentSummary(r, 'owner', {
      activeShareCount: Number(r.active_share_count),
      messageCount: Number(r.message_count),
    })
  );
}

export async function listSharedDocuments(
  db: DbPool,
  userId: string
): Promise<DocumentSummary[]> {
  const result = await db.query<
    DocumentRow & { permission: SharePermission; share_token: string; message_count: string }
  >(
    `SELECT d.id, d.owner_id, u.email AS owner_email, u.name AS owner_name,
            d.title, d.original_filename, d.mime_type, d.size_bytes,
            d.sha256_hash, d.created_at, d.deleted_at,
            s.permission, s.share_token,
            (
              SELECT COUNT(*)::text FROM document_messages m
              WHERE m.document_id = d.id
            ) AS message_count
     FROM document_shares s
     INNER JOIN documents d ON d.id = s.document_id
     INNER JOIN users u ON u.id = d.owner_id
     WHERE s.shared_with_user_id = $1
       AND s.revoked_at IS NULL
       AND d.deleted_at IS NULL
     ORDER BY s.created_at DESC`,
    [userId]
  );

  return result.rows.map((r) =>
    toDocumentSummary(r, r.permission, {
      shareToken: r.share_token,
      messageCount: Number(r.message_count),
    })
  );
}

export async function getDocumentMetadata(
  db: DbPool,
  actor: PublicUser,
  documentId: string
): Promise<{
  document: DocumentSummary;
  shares?: DocumentShareInfo[];
  canManage: boolean;
}> {
  const access = await resolveDocumentAccess(db, documentId, actor);
  if (!access.canView && !access.canManage) {
    throw new HttpError(403, 'Access denied', 'FORBIDDEN');
  }

  const myPermission: 'owner' | SharePermission = access.isOwner
    ? 'owner'
    : (access.sharePermission ?? 'view');

  const document = toDocumentSummary(access.doc, myPermission, {
    shareToken: access.shareToken ?? undefined,
  });

  if (!access.canManage) {
    return { document, canManage: false };
  }

  const sharesRes = await db.query<{
    id: string;
    document_id: string;
    shared_with_user_id: string;
    shared_with_email: string;
    shared_with_name: string;
    permission: SharePermission;
    share_token: string;
    created_at: Date | string;
  }>(
    `SELECT s.id, s.document_id, s.shared_with_user_id,
            u.email AS shared_with_email, u.name AS shared_with_name,
            s.permission, s.share_token, s.created_at
     FROM document_shares s
     INNER JOIN users u ON u.id = s.shared_with_user_id
     WHERE s.document_id = $1 AND s.revoked_at IS NULL
     ORDER BY s.created_at DESC`,
    [documentId]
  );

  return {
    document,
    canManage: true,
    shares: sharesRes.rows.map((s) => ({
      id: s.id,
      documentId: s.document_id,
      sharedWithUserId: s.shared_with_user_id,
      sharedWithEmail: s.shared_with_email,
      sharedWithName: s.shared_with_name,
      permission: s.permission,
      shareToken: s.share_token,
      createdAt:
        s.created_at instanceof Date
          ? s.created_at.toISOString()
          : new Date(s.created_at).toISOString(),
    })),
  };
}

export async function shareDocument(
  db: DbPool,
  actor: PublicUser,
  documentId: string,
  targetEmail: string,
  permission: SharePermission
): Promise<DocumentShareInfo> {
  const normalizedEmail = targetEmail.trim().toLowerCase();

  return db.withTransaction(async (tx) => {
    const access = await resolveDocumentAccess(tx, documentId, actor);
    if (!access.canManage) {
      throw new HttpError(
        403,
        'Only the document owner or an admin can share this document',
        'OWNER_ONLY'
      );
    }

    const targetRes = await tx.query<{ id: string; email: string; name: string }>(
      'SELECT id, email, name FROM users WHERE LOWER(email) = LOWER($1)',
      [normalizedEmail]
    );
    const targetUser = targetRes.rows[0];
    if (!targetUser) {
      throw new HttpError(404, 'Target user account not found', 'USER_NOT_FOUND');
    }

    if (targetUser.id === access.doc.owner_id) {
      throw new HttpError(
        400,
        'The document owner already has full access',
        'INVALID_SHARE_TARGET'
      );
    }

    const shareId = crypto.randomUUID();
    const shareToken = generateOpaqueToken(24);

    const shareRes = await tx.query<{
      id: string;
      document_id: string;
      shared_with_user_id: string;
      permission: SharePermission;
      share_token: string;
      created_at: Date | string;
    }>(
      `INSERT INTO document_shares (
        id, document_id, shared_with_user_id, granted_by_user_id, permission, share_token
      ) VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (document_id, shared_with_user_id) WHERE revoked_at IS NULL
      DO UPDATE SET
        permission = EXCLUDED.permission,
        granted_by_user_id = EXCLUDED.granted_by_user_id,
        share_token = EXCLUDED.share_token,
        created_at = NOW()
      RETURNING id, document_id, shared_with_user_id, permission, share_token, created_at`,
      [shareId, documentId, targetUser.id, actor.id, permission, shareToken]
    );

    const share = shareRes.rows[0];

    await appendAuditEntryInTx(tx, {
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'SHARE',
      documentId: access.doc.id,
      documentTitle: access.doc.title,
      targetUserId: targetUser.id,
      targetEmail: targetUser.email,
      details: { permission },
    });

    return {
      id: share.id,
      documentId: share.document_id,
      sharedWithUserId: share.shared_with_user_id,
      sharedWithEmail: targetUser.email,
      sharedWithName: targetUser.name,
      permission: share.permission,
      shareToken: share.share_token,
      createdAt:
        share.created_at instanceof Date
          ? share.created_at.toISOString()
          : new Date(share.created_at).toISOString(),
    };
  });
}

export async function revokeShare(
  db: DbPool,
  actor: PublicUser,
  documentId: string,
  targetUserId: string
): Promise<void> {
  if (!isValidUuid(targetUserId)) {
    throw new HttpError(400, 'Invalid target user id', 'INVALID_ID');
  }

  await db.withTransaction(async (tx) => {
    const access = await resolveDocumentAccess(tx, documentId, actor);
    if (!access.canManage) {
      throw new HttpError(
        403,
        'Only the document owner or an admin can revoke access',
        'OWNER_ONLY'
      );
    }

    const revoked = await tx.query<{
      id: string;
      permission: SharePermission;
      shared_with_user_id: string;
    }>(
      `UPDATE document_shares
       SET revoked_at = NOW(), revoked_by_user_id = $1
       WHERE document_id = $2
         AND shared_with_user_id = $3
         AND revoked_at IS NULL
       RETURNING id, permission, shared_with_user_id`,
      [actor.id, documentId, targetUserId]
    );

    if (revoked.rows.length === 0) {
      throw new HttpError(404, 'No active share found for this user', 'SHARE_NOT_FOUND');
    }

    const targetRes = await tx.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [
      targetUserId,
    ]);

    await appendAuditEntryInTx(tx, {
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'REVOKE',
      documentId: access.doc.id,
      documentTitle: access.doc.title,
      targetUserId,
      targetEmail: targetRes.rows[0]?.email ?? null,
      details: { previousPermission: revoked.rows[0].permission },
    });
  });
}

export async function accessDocumentContent(
  db: DbPool,
  actor: PublicUser,
  documentId: string,
  mode: 'view' | 'download'
): Promise<DocumentBlobResult> {
  return db.withTransaction(async (tx) => {
    const access = await resolveDocumentAccess(tx, documentId, actor);

    if (mode === 'view' && !access.canView) {
      throw new HttpError(403, 'Access denied: view permission required', 'FORBIDDEN');
    }

    if (mode === 'download' && !access.canDownload) {
      throw new HttpError(
        403,
        'Access denied: download permission is required for this document',
        'DOWNLOAD_FORBIDDEN'
      );
    }

    const blobRes = await tx.query<{ content: Buffer }>(
      'SELECT content FROM document_blobs WHERE document_id = $1',
      [documentId]
    );

    const blobRow = blobRes.rows[0];
    if (!blobRow) {
      throw new HttpError(404, 'Document content not found', 'BLOB_NOT_FOUND');
    }

    await appendAuditEntryInTx(tx, {
      actorId: actor.id,
      actorEmail: actor.email,
      action: mode === 'view' ? 'VIEW' : 'DOWNLOAD',
      documentId: access.doc.id,
      documentTitle: access.doc.title,
      details: {
        via: access.isOwner ? 'owner' : 'share',
        permission: access.isOwner ? 'owner' : access.sharePermission,
      },
    });

    const myPermission: 'owner' | SharePermission = access.isOwner
      ? 'owner'
      : (access.sharePermission ?? 'view');

    return {
      document: toDocumentSummary(access.doc, myPermission),
      content: Buffer.from(blobRow.content),
    };
  });
}

/**
 * Direct share-token metadata lookup. Strictly checks authenticated recipient
 * AND live unrevoked DB status (G1, G2).
 */
export async function getShareTokenMetadata(
  db: DbPool,
  actor: PublicUser,
  shareToken: string
): Promise<{ document: DocumentSummary }> {
  const res = await db.query<
    DocumentRow & {
      shared_with_user_id: string;
      permission: SharePermission;
      revoked_at: Date | string | null;
    }
  >(
    `SELECT d.id, d.owner_id, u.email AS owner_email, u.name AS owner_name,
            d.title, d.original_filename, d.mime_type, d.size_bytes,
            d.sha256_hash, d.created_at, d.deleted_at,
            s.shared_with_user_id, s.permission, s.revoked_at
     FROM document_shares s
     INNER JOIN documents d ON d.id = s.document_id
     INNER JOIN users u ON u.id = d.owner_id
     WHERE s.share_token = $1`,
    [shareToken]
  );

  const row = res.rows[0];
  if (
    !row ||
    row.revoked_at !== null ||
    row.deleted_at !== null ||
    row.shared_with_user_id !== actor.id
  ) {
    throw new HttpError(403, 'Share link is invalid or has been revoked', 'FORBIDDEN');
  }

  return {
    document: toDocumentSummary(row, row.permission, { shareToken }),
  };
}

/**
 * Direct share-token access endpoint. Still binds strictly to the authenticated
 * recipient user AND live unrevoked DB status (G1, G2, G3).
 */
export async function accessByShareToken(
  db: DbPool,
  actor: PublicUser,
  shareToken: string,
  mode: 'view' | 'download'
): Promise<DocumentBlobResult> {
  return db.withTransaction(async (tx) => {
    const shareRes = await tx.query<{
      document_id: string;
      shared_with_user_id: string;
      permission: SharePermission;
      revoked_at: Date | string | null;
      deleted_at: Date | string | null;
    }>(
      `SELECT s.document_id, s.shared_with_user_id, s.permission, s.revoked_at, d.deleted_at
       FROM document_shares s
       INNER JOIN documents d ON d.id = s.document_id
       WHERE s.share_token = $1`,
      [shareToken]
    );

    const share = shareRes.rows[0];
    if (
      !share ||
      share.revoked_at !== null ||
      share.deleted_at !== null ||
      share.shared_with_user_id !== actor.id
    ) {
      throw new HttpError(403, 'Share link is invalid or has been revoked', 'FORBIDDEN');
    }

    if (mode === 'download' && share.permission !== 'download') {
      throw new HttpError(
        403,
        'Access denied: this share only grants view permission',
        'DOWNLOAD_FORBIDDEN'
      );
    }

    const docRes = await tx.query<DocumentRow>(
      `SELECT d.id, d.owner_id, u.email AS owner_email, u.name AS owner_name,
              d.title, d.original_filename, d.mime_type, d.size_bytes,
              d.sha256_hash, d.created_at, d.deleted_at
       FROM documents d
       INNER JOIN users u ON u.id = d.owner_id
       WHERE d.id = $1 AND d.deleted_at IS NULL`,
      [share.document_id]
    );
    const doc = docRes.rows[0];
    if (!doc) {
      throw new HttpError(404, 'Document not found', 'DOCUMENT_NOT_FOUND');
    }

    const blobRes = await tx.query<{ content: Buffer }>(
      'SELECT content FROM document_blobs WHERE document_id = $1',
      [doc.id]
    );
    const blob = blobRes.rows[0];
    if (!blob) {
      throw new HttpError(404, 'Document content not found', 'BLOB_NOT_FOUND');
    }

    await appendAuditEntryInTx(tx, {
      actorId: actor.id,
      actorEmail: actor.email,
      action: mode === 'view' ? 'VIEW' : 'DOWNLOAD',
      documentId: doc.id,
      documentTitle: doc.title,
      details: {
        via: 'share_token',
        permission: share.permission,
      },
    });

    return {
      document: toDocumentSummary(doc, share.permission),
      content: Buffer.from(blob.content),
    };
  });
}

export async function deleteDocument(
  db: DbPool,
  actor: PublicUser,
  documentId: string
): Promise<void> {
  await db.withTransaction(async (tx) => {
    const access = await resolveDocumentAccess(tx, documentId, actor);
    if (!access.canManage) {
      throw new HttpError(
        403,
        'Only the document owner or an admin can delete this document',
        'OWNER_ONLY'
      );
    }

    await tx.query(
      `UPDATE document_shares
       SET revoked_at = NOW(), revoked_by_user_id = $1
       WHERE document_id = $2 AND revoked_at IS NULL`,
      [actor.id, documentId]
    );

    await tx.query('DELETE FROM document_blobs WHERE document_id = $1', [documentId]);

    await tx.query(
      'UPDATE documents SET deleted_at = NOW() WHERE id = $1 AND deleted_at IS NULL',
      [documentId]
    );

    await appendAuditEntryInTx(tx, {
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'DELETE',
      documentId: access.doc.id,
      documentTitle: access.doc.title,
    });
  });
}

export async function listDocumentMessages(
  db: DbPool,
  actor: PublicUser,
  documentId: string,
  options?: { limit?: number; beforeSeq?: string }
): Promise<{ messages: DocumentMessageInfo[]; hasMore: boolean; totalCount: number }> {
  const access = await resolveDocumentAccess(db, documentId, actor);
  if (!access.canView) {
    throw new HttpError(403, 'Access denied: you cannot read messages for this document', 'FORBIDDEN');
  }

  const boundedLimit = Math.min(Math.max(1, options?.limit ?? 100), 200);
  const beforeSeqNum =
    options?.beforeSeq && /^\d+$/.test(options.beforeSeq) ? options.beforeSeq : null;

  const countRes = await db.query<{ count: string }>(
    'SELECT COUNT(*)::text AS count FROM document_messages WHERE document_id = $1',
    [documentId]
  );
  const totalCount = Number(countRes.rows[0]?.count ?? 0);

  const rowsRes = await db.query<{
    seq: string;
    id: string;
    document_id: string;
    sender_id: string;
    sender_name: string;
    sender_email: string;
    body: string;
    created_at: Date | string;
  }>(
    beforeSeqNum
      ? `SELECT m.seq::text AS seq, m.id, m.document_id, m.sender_id,
                u.name AS sender_name, u.email AS sender_email,
                m.body, m.created_at
         FROM document_messages m
         INNER JOIN users u ON u.id = m.sender_id
         WHERE m.document_id = $1 AND m.seq < $2::bigint
         ORDER BY m.seq DESC
         LIMIT $3`
      : `SELECT m.seq::text AS seq, m.id, m.document_id, m.sender_id,
                u.name AS sender_name, u.email AS sender_email,
                m.body, m.created_at
         FROM document_messages m
         INNER JOIN users u ON u.id = m.sender_id
         WHERE m.document_id = $1
         ORDER BY m.seq DESC
         LIMIT $2`,
    beforeSeqNum ? [documentId, beforeSeqNum, boundedLimit + 1] : [documentId, boundedLimit + 1]
  );

  const hasMore = rowsRes.rows.length > boundedLimit;
  const pageRows = hasMore ? rowsRes.rows.slice(0, boundedLimit) : rowsRes.rows;

  const messages: DocumentMessageInfo[] = pageRows.reverse().map((r) => ({
    seq: String(r.seq),
    id: r.id,
    documentId: r.document_id,
    senderId: r.sender_id,
    senderName: r.sender_name,
    senderEmail: r.sender_email,
    isOwner: r.sender_id === access.doc.owner_id,
    body: r.body,
    createdAt:
      r.created_at instanceof Date
        ? r.created_at.toISOString()
        : new Date(r.created_at).toISOString(),
  }));

  return { messages, hasMore, totalCount };
}

export async function sendDocumentMessage(
  db: DbPool,
  actor: PublicUser,
  documentId: string,
  rawBody: string
): Promise<DocumentMessageInfo> {
  const body = rawBody.trim();
  if (!body || body.length > 2000) {
    throw new HttpError(400, 'Message must be between 1 and 2000 characters', 'VALIDATION_ERROR');
  }

  return db.withTransaction(async (tx) => {
    const access = await resolveDocumentAccess(tx, documentId, actor);
    if (!access.canView) {
      throw new HttpError(
        403,
        'Access denied: you cannot send messages on this document',
        'FORBIDDEN'
      );
    }

    const msgId = crypto.randomUUID();
    const inserted = await tx.query<{
      seq: string;
      id: string;
      document_id: string;
      sender_id: string;
      body: string;
      created_at: Date | string;
    }>(
      `INSERT INTO document_messages (id, document_id, sender_id, body)
       VALUES ($1, $2, $3, $4)
       RETURNING seq::text AS seq, id, document_id, sender_id, body, created_at`,
      [msgId, documentId, actor.id, body]
    );

    const row = inserted.rows[0];
    return {
      seq: String(row.seq),
      id: row.id,
      documentId: row.document_id,
      senderId: row.sender_id,
      senderName: actor.name,
      senderEmail: actor.email,
      isOwner: actor.id === access.doc.owner_id,
      body: row.body,
      createdAt:
        row.created_at instanceof Date
          ? row.created_at.toISOString()
          : new Date(row.created_at).toISOString(),
    };
  });
}
