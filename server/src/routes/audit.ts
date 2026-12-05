import { Router } from 'express';
import type { DbPool } from '../db/pool.js';
import { createRequireAuth, requireAdmin } from '../middleware/auth.js';
import { HttpError } from '../middleware/errorHandler.js';
import {
  getAllAuditLogs,
  getDocumentAuditLogs,
  getOwnerAuditLogs,
  verifyAuditChain,
} from '../services/auditService.js';
import { isValidUuid } from '../utils/sanitize.js';

export function createAuditRouter(db: DbPool): Router {
  const router = Router();
  const requireAuth = createRequireAuth(db);

  router.use(requireAuth);

  // Admin: global audit log across all users and documents + chain verification
  router.get('/', requireAdmin, async (req, res, next) => {
    try {
      const limit = Number(req.query.limit ?? 200);
      const [logs, verification] = await Promise.all([
        getAllAuditLogs(db, Number.isFinite(limit) ? limit : 200),
        verifyAuditChain(db),
      ]);
      res.status(200).json({ logs, verification });
    } catch (err) {
      next(err);
    }
  });

  // Owner: audit logs across all documents they own + chain verification
  router.get('/my-documents', async (req, res, next) => {
    try {
      const [logs, verification] = await Promise.all([
        getOwnerAuditLogs(db, req.user!.id),
        verifyAuditChain(db),
      ]);
      res.status(200).json({ logs, verification });
    } catch (err) {
      next(err);
    }
  });

  // Owner or Admin: audit trail for a specific document (works even if soft-deleted)
  router.get('/documents/:id', async (req, res, next) => {
    try {
      const docId = Array.isArray(req.params.id) ? (req.params.id[0] ?? '') : (req.params.id ?? '');
      if (!isValidUuid(docId)) {
        throw new HttpError(404, 'Document not found', 'DOCUMENT_NOT_FOUND');
      }

      const docRes = await db.query<{ owner_id: string }>(
        'SELECT owner_id FROM documents WHERE id = $1',
        [docId]
      );
      const doc = docRes.rows[0];
      if (!doc) {
        throw new HttpError(404, 'Document not found', 'DOCUMENT_NOT_FOUND');
      }

      const isOwner = doc.owner_id === req.user!.id;
      const isAdmin = req.user!.role === 'admin';
      if (!isOwner && !isAdmin) {
        throw new HttpError(
          403,
          'Only the document owner or an admin can view the audit trail',
          'AUDIT_FORBIDDEN'
        );
      }

      const [logs, verification] = await Promise.all([
        getDocumentAuditLogs(db, docId),
        verifyAuditChain(db),
      ]);
      res.status(200).json({ logs, verification });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
