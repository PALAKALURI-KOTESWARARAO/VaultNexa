import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import helmet from 'helmet';
import type { AppConfig } from './config/env.js';
import type { DbPool } from './db/pool.js';
import { errorHandler, HttpError } from './middleware/errorHandler.js';
import { createAuditRouter } from './routes/audit.js';
import { createAuthRouter } from './routes/auth.js';
import { createDocumentsRouter } from './routes/documents.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createApp(db: DbPool, config: AppConfig): express.Express {
  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(
    helmet({
      contentSecurityPolicy: config.isProd
        ? {
            directives: {
              defaultSrc: ["'self'"],
              scriptSrc: ["'self'"],
              styleSrc: ["'self'", "'unsafe-inline'"],
              imgSrc: ["'self'", 'data:', 'blob:'],
              mediaSrc: ["'self'", 'blob:'],
              objectSrc: ["'self'", 'blob:'],
              frameSrc: ["'self'", 'blob:'],
            },
          }
        : false,
    })
  );

  app.use(
    cors({
      origin: config.clientOrigin,
      credentials: true,
    })
  );

  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  // Defense-in-depth CSRF protection: reject cross-site state-changing browser requests
  app.use('/api', (req, _res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      next();
      return;
    }
    const origin = req.get('origin');
    if (!origin) {
      next();
      return;
    }
    const host = req.get('host');
    const allowedOrigins = new Set<string>([config.clientOrigin]);
    if (host) {
      allowedOrigins.add(`http://${host}`);
      allowedOrigins.add(`https://${host}`);
    }
    if (!allowedOrigins.has(origin)) {
      next(new HttpError(403, 'Cross-origin state-changing request rejected', 'CSRF_FORBIDDEN'));
      return;
    }
    next();
  });

  app.get('/api/health', async (_req, res, next) => {
    try {
      await db.query('SELECT 1');
      res.status(200).json({ status: 'ok', service: 'vaultnexa' });
    } catch (err) {
      next(err);
    }
  });

  app.use('/api/auth', createAuthRouter(db, config));
  app.use('/api/documents', createDocumentsRouter(db, config));
  app.use('/api/audit', createAuditRouter(db));

  // Explicitly reject any unknown /api/* route before SPA fallback
  app.all('/api/*', (_req, _res, next) => {
    next(new HttpError(404, 'API endpoint not found', 'NOT_FOUND'));
  });

  // In production, serve the built React frontend from client/dist
  const clientDistPath = path.resolve(__dirname, '../../client/dist');
  if (fs.existsSync(clientDistPath)) {
    app.use(express.static(clientDistPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(clientDistPath, 'index.html'));
    });
  }

  app.use(errorHandler);
  return app;
}
