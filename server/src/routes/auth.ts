import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import { z } from 'zod';
import type { AppConfig } from '../config/env.js';
import type { DbPool } from '../db/pool.js';
import { createRequireAuth, SESSION_COOKIE_NAME } from '../middleware/auth.js';
import { HttpError } from '../middleware/errorHandler.js';
import { validateBody } from '../middleware/validate.js';
import {
  getUserAvatar,
  loginUser,
  logoutSession,
  registerUser,
  removeProfileAvatar,
  requestPasswordReset,
  resetPasswordWithToken,
  searchColleagues,
  updateProfileAvatar,
  updateProfileName,
} from '../services/authService.js';
import {
  isRealNonFakeEmail,
  isStrongPassword,
  isValidDisplayName,
  isValidStrictEmail,
  verifyEmailDomainExists,
} from '../utils/sanitize.js';

const strictEmailSchema = z
  .string()
  .trim()
  .max(254)
  .refine(isValidStrictEmail, 'Enter a valid exact email address (e.g., name@company.com)');

const strictNameSchema = z
  .string()
  .trim()
  .refine(
    isValidDisplayName,
    'Enter your real full name (2–80 letters; fake, placeholder, or repeated-character names are not allowed)'
  );

const strongPasswordSchema = z
  .string()
  .refine(
    isStrongPassword,
    'Password must be 8–128 characters and include uppercase, lowercase, and a number or symbol'
  );

const registerSchema = z
  .object({
    email: strictEmailSchema,
    name: strictNameSchema,
    password: strongPasswordSchema,
  })
  .strict();

const loginSchema = z
  .object({
    email: strictEmailSchema,
    password: z.string().min(1).max(128),
  })
  .strict();

const forgotPasswordSchema = z
  .object({
    email: strictEmailSchema,
  })
  .strict();

const resetPasswordSchema = z
  .object({
    token: z.string().trim().min(16).max(256),
    password: strongPasswordSchema,
  })
  .strict();

const updateProfileSchema = z
  .object({
    name: strictNameSchema,
  })
  .strict();

export function createAuthRouter(db: DbPool, config: AppConfig): Router {
  const router = Router();
  const requireAuth = createRequireAuth(db);

  const avatarUpload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: 2 * 1024 * 1024, // 2 MiB max avatar
      files: 1,
    },
  });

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
        const allowExampleDomains = config.nodeEnv === 'test';
        const emailCheck = isRealNonFakeEmail(req.body.email, { allowExampleDomains });
        if (!emailCheck.valid) {
          throw new HttpError(400, emailCheck.reason ?? 'Invalid email', 'FAKE_EMAIL_REJECTED');
        }

        if (config.nodeEnv !== 'test') {
          const dnsCheck = await verifyEmailDomainExists(req.body.email);
          if (!dnsCheck.valid) {
            throw new HttpError(
              400,
              dnsCheck.reason ?? 'Email domain does not exist',
              'INVALID_EMAIL_DOMAIN'
            );
          }
        }

        const result = await registerUser(db, req.body, {
          ipAddress: req.ip,
          userAgent: req.get('user-agent'),
          ttlHours: config.sessionTtlHours,
          previousSessionToken: req.cookies?.[SESSION_COOKIE_NAME] as string | undefined,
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
          previousSessionToken: req.cookies?.[SESSION_COOKIE_NAME] as string | undefined,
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

  router.post(
    '/forgot-password',
    authLimiter,
    validateBody(forgotPasswordSchema),
    async (req, res, next) => {
      try {
        const result = await requestPasswordReset(db, req.body.email);
        const resetPath = result.rawToken
          ? `/reset-password?token=${encodeURIComponent(result.rawToken)}`
          : null;

        if (resetPath && config.nodeEnv !== 'test') {
          console.info(
            `[VaultNexa Password Reset] Email: ${result.email} | Link: ${config.clientOrigin}${resetPath}`
          );
        }

        // Uniform response prevents account enumeration; dev preview link is never exposed in production
        res.status(200).json({
          ok: true,
          message:
            'If an account exists for that email address, a password reset link has been issued (valid for 15 minutes).',
          ...(config.devShowResetLink && resetPath ? { devResetPath: resetPath } : {}),
        });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    '/reset-password',
    authLimiter,
    validateBody(resetPasswordSchema),
    async (req, res, next) => {
      try {
        await resetPasswordWithToken(db, req.body.token, req.body.password);
        res.clearCookie(SESSION_COOKIE_NAME, {
          httpOnly: true,
          sameSite: 'lax',
          secure: config.isProd,
          path: '/',
        });
        res.status(200).json({
          ok: true,
          message: 'Your password has been updated. All previous sessions have been signed out.',
        });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get('/colleagues', requireAuth, async (req, res, next) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const colleagues = await searchColleagues(db, req.user!.id, q);
      res.status(200).json({ colleagues });
    } catch (err) {
      next(err);
    }
  });

  router.patch(
    '/profile',
    requireAuth,
    validateBody(updateProfileSchema),
    async (req, res, next) => {
      try {
        const user = await updateProfileName(db, req.user!.id, req.body.name);
        res.status(200).json({ user });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    '/profile/avatar',
    requireAuth,
    avatarUpload.single('avatar'),
    async (req, res, next) => {
      try {
        if (!req.file) {
          throw new HttpError(400, 'An image file named "avatar" is required', 'MISSING_FILE');
        }
        const user = await updateProfileAvatar(
          db,
          req.user!.id,
          req.file.buffer,
          req.file.mimetype
        );
        res.status(200).json({ user });
      } catch (err) {
        next(err);
      }
    }
  );

  router.delete('/profile/avatar', requireAuth, async (req, res, next) => {
    try {
      const user = await removeProfileAvatar(db, req.user!.id);
      res.status(200).json({ user });
    } catch (err) {
      next(err);
    }
  });

  router.get('/avatar/:userId', requireAuth, async (req, res, next) => {
    try {
      const userId = Array.isArray(req.params.userId)
        ? (req.params.userId[0] ?? '')
        : (req.params.userId ?? '');
      const avatar = await getUserAvatar(db, userId);
      if (!avatar) {
        throw new HttpError(404, 'Avatar not found', 'AVATAR_NOT_FOUND');
      }
      res.setHeader('Content-Type', avatar.mimeType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store, private');
      res.status(200).send(avatar.content);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
