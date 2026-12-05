import type { NextFunction, Request, Response } from 'express';
import type { DbPool } from '../db/pool.js';
import { authenticateSession, type PublicUser } from '../services/authService.js';
import { HttpError } from './errorHandler.js';

export const SESSION_COOKIE_NAME = 'vaultnexa_session';

declare global {
  namespace Express {
    interface Request {
      user?: PublicUser;
      sessionToken?: string;
    }
  }
}

export function createRequireAuth(db: DbPool) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const rawToken = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const user = await authenticateSession(db, rawToken);
      if (!user) {
        next(new HttpError(401, 'Authentication required', 'UNAUTHENTICATED'));
        return;
      }
      req.user = user;
      req.sessionToken = rawToken;
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user || req.user.role !== 'admin') {
    next(new HttpError(403, 'Admin privileges required', 'ADMIN_REQUIRED'));
    return;
  }
  next();
}
