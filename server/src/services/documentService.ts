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
  myPermission: 'owner' | SharePermission;
  shareToken?: string;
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
  extra?: { activeShareCount?: number; shareToken?: string }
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
  const result = await db.query<DocumentRow & { active_share_count: string }>(
    `SELECT d.id, d.owner_id, u.email AS owner_email, u.name AS owner_name,
            d.title, d.original_filename, d.mime_type, d.size_bytes,
            d.sha256_hash, d.created_at, d.deleted_at,
            COUNT(s.id)::text AS active_share_count
     FROM documents d
     INNER JOIN users u ON u.id = d.owner_id
     LEFT JOIN document_shares s
       ON s.document_id = d.id AND s.revoked_at IS NULL
     WHERE d.owner_id = $1 AND d.deleted_at IS NULL
     GROUP BY d.id, u.email, u.name
     ORDER BY d.created_at DESC`,
    [ownerId]
  );

  return result.rows.map((r) =>
    toDocumentSummary(r, 'owner', { activeShareCount: Number(r.active_share_count) })
  );
}

export async function listSharedDocuments(
  db: DbPool,
  userId: string
): Promise<DocumentSummary[]> {
  const result = await db.query<
    DocumentRow & { permission: SharePermission; share_token: string }
  >(
    `SELECT d.id, d.owner_id, u.email AS owner_email, u.name AS owner_name,
            d.title, d.original_filename, d.mime_type, d.size_bytes,
            d.sha256_hash, d.created_at, d.deleted_at,
            s.permission, s.share_token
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
    toDocumentSummary(r, r.permission, { shareToken: r.share_token })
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
      'SELECT id, email, name FROM users WHERE email = $1',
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
