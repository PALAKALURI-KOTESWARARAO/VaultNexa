import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import type { AppConfig } from '../config/env.js';
import type { DbPool } from '../db/pool.js';
import { createRequireAuth } from '../middleware/auth.js';
import { HttpError } from '../middleware/errorHandler.js';
import { validateBody } from '../middleware/validate.js';
import {
  accessByShareToken,
  accessDocumentContent,
  deleteDocument,
  getDocumentMetadata,
  getShareTokenMetadata,
  listDocumentMessages,
  listOwnedDocuments,
  listSharedDocuments,
  revokeShare,
  sendDocumentMessage,
  shareDocument,
  uploadDocument,
} from '../services/documentService.js';
import { buildContentDisposition } from '../utils/sanitize.js';

const shareSchema = z
  .object({
    email: z.string().trim().email().max(254),
    permission: z.enum(['view', 'download']),
  })
  .strict();

const messageSchema = z
  .object({
    body: z.string().trim().min(1).max(2000),
  })
  .strict();

function paramStr(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

function sendDocumentBytes(
  res: import('express').Response,
  mode: 'view' | 'download',
  result: Awaited<ReturnType<typeof accessDocumentContent>>
): void {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (mode === 'view') {
    // Sandbox inline content so uploaded HTML/SVG cannot execute scripts in app origin
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; sandbox"
    );
    res.setHeader('Content-Type', result.document.mimeType);
    res.setHeader(
      'Content-Disposition',
      buildContentDisposition('inline', result.document.originalFilename)
    );
  } else {
    res.setHeader('Content-Type', result.document.mimeType);
    res.setHeader(
      'Content-Disposition',
      buildContentDisposition('attachment', result.document.originalFilename)
    );
  }

  res.status(200).send(result.content);
}

export function createDocumentsRouter(db: DbPool, config: AppConfig): Router {
  const router = Router();
  const requireAuth = createRequireAuth(db);

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: config.maxUploadBytes,
      files: 1,
    },
  });

  router.use(requireAuth);

  router.get('/owned', async (req, res, next) => {
    try {
      const documents = await listOwnedDocuments(db, req.user!.id);
      res.status(200).json({ documents });
    } catch (err) {
      next(err);
    }
  });

  router.get('/shared', async (req, res, next) => {
    try {
      const documents = await listSharedDocuments(db, req.user!.id);
      res.status(200).json({ documents });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', upload.single('file'), async (req, res, next) => {
    try {
      if (!req.file) {
        throw new HttpError(400, 'A file field named "file" is required', 'MISSING_FILE');
      }
      const rawTitle = typeof req.body?.title === 'string' ? req.body.title : undefined;
      const document = await uploadDocument(db, req.user!, req.file, rawTitle);
      res.status(201).json({ document });
    } catch (err) {
      next(err);
    }
  });

  // Share-token direct endpoints (still enforce authenticated recipient + live DB non-revoked check)
  router.get('/shared-token/:token', async (req, res, next) => {
    try {
      const data = await getShareTokenMetadata(db, req.user!, paramStr(req.params.token));
      res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  });

  router.get('/shared-token/:token/view', async (req, res, next) => {
    try {
      const result = await accessByShareToken(db, req.user!, paramStr(req.params.token), 'view');
      sendDocumentBytes(res, 'view', result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/shared-token/:token/download', async (req, res, next) => {
    try {
      const result = await accessByShareToken(
        db,
        req.user!,
        paramStr(req.params.token),
        'download'
      );
      sendDocumentBytes(res, 'download', result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', async (req, res, next) => {
    try {
      const data = await getDocumentMetadata(db, req.user!, paramStr(req.params.id));
      res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/view', async (req, res, next) => {
    try {
      const result = await accessDocumentContent(db, req.user!, paramStr(req.params.id), 'view');
      sendDocumentBytes(res, 'view', result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/download', async (req, res, next) => {
    try {
      const result = await accessDocumentContent(
        db,
        req.user!,
        paramStr(req.params.id),
        'download'
      );
      sendDocumentBytes(res, 'download', result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/shares', validateBody(shareSchema), async (req, res, next) => {
    try {
      const share = await shareDocument(
        db,
        req.user!,
        paramStr(req.params.id),
        req.body.email,
        req.body.permission
      );
      res.status(201).json({ share });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id/shares/:targetUserId', async (req, res, next) => {
    try {
      await revokeShare(
        db,
        req.user!,
        paramStr(req.params.id),
        paramStr(req.params.targetUserId)
      );
      res.status(200).json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', async (req, res, next) => {
    try {
      await deleteDocument(db, req.user!, paramStr(req.params.id));
      res.status(200).json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/messages', async (req, res, next) => {
    try {
      const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
      const beforeSeq =
        typeof req.query.beforeSeq === 'string' ? req.query.beforeSeq : undefined;
      const data = await listDocumentMessages(db, req.user!, paramStr(req.params.id), {
        limit: limit && Number.isFinite(limit) ? limit : undefined,
        beforeSeq,
      });
      res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/messages', validateBody(messageSchema), async (req, res, next) => {
    try {
      const message = await sendDocumentMessage(
        db,
        req.user!,
        paramStr(req.params.id),
        req.body.body
      );
      res.status(201).json({ message });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
