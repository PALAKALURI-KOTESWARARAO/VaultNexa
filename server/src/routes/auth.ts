import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import type { AppConfig } from '../config/env.js';
import type { DbPool } from '../db/pool.js';
import { createRequireAuth, SESSION_COOKIE_NAME } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import {
  loginUser,
  logoutSession,
  registerUser,
  searchColleagues,
} from '../services/authService.js';

const registerSchema = z
  .object({
    email: z.string().trim().email().max(254),
    name: z.string().trim().min(2).max(100),
    password: z.string().min(8).max(128),
  })
  .strict();

const loginSchema = z
  .object({
    email: z.string().trim().email().max(254),
    password: z.string().min(1).max(128),
  })
  .strict();

export function createAuthRouter(db: DbPool, config: AppConfig): Router {
  const router = Router();
  const requireAuth = createRequireAuth(db);

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: config.nodeEnv === 'test' ? 1000 : 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: 'Too many authentication attempts. Please try again later.',
      code: 'RATE_LIMITED',
    },
  });

  function setSessionCookie(res: import('express').Response, rawToken: string, expiresAt: Date) {
    res.cookie(SESSION_COOKIE_NAME, rawToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.isProd,
      expires: expiresAt,
      path: '/',
    });
  }

  router.post(
    '/register',
    authLimiter,
    validateBody(registerSchema),
    async (req, res, next) => {
      try {
        const result = await registerUser(db, req.body, {
          ipAddress: req.ip,
          userAgent: req.get('user-agent'),
          ttlHours: config.sessionTtlHours,
        });
        setSessionCookie(res, result.rawToken, result.expiresAt);
        res.status(201).json({ user: result.user });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    '/login',
    authLimiter,
    validateBody(loginSchema),
    async (req, res, next) => {
      try {
        const result = await loginUser(db, req.body, {
          ipAddress: req.ip,
          userAgent: req.get('user-agent'),
          ttlHours: config.sessionTtlHours,
        });
        setSessionCookie(res, result.rawToken, result.expiresAt);
        res.status(200).json({ user: result.user });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post('/logout', requireAuth, async (req, res, next) => {
    try {
      await logoutSession(db, req.sessionToken, req.user ?? null);
      res.clearCookie(SESSION_COOKIE_NAME, {
        httpOnly: true,
        sameSite: 'lax',
        secure: config.isProd,
        path: '/',
      });
      res.status(200).json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.get('/me', requireAuth, (req, res) => {
    res.status(200).json({ user: req.user });
  });

  router.get('/colleagues', requireAuth, async (req, res, next) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const colleagues = await searchColleagues(db, req.user!.id, q);
      res.status(200).json({ colleagues });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
