import crypto from 'node:crypto';
import type { DbPool } from '../db/pool.js';
import { HttpError } from '../middleware/errorHandler.js';
import {
  isValidUuid,
  normalizeDisplayName,
  normalizeEmailAddress,
  normalizeMimeType,
} from '../utils/sanitize.js';
import { appendAuditEntryInTx } from './auditService.js';
import { generateOpaqueToken, hashPassword, sha256Hex, verifyPassword } from './cryptoService.js';

export type UserRole = 'user' | 'admin';

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  hasAvatar: boolean;
  createdAt: string;
}

export interface SessionMeta {
  ipAddress?: string;
  userAgent?: string;
  ttlHours: number;
  previousSessionToken?: string;
}

export interface AuthSessionResult {
  user: PublicUser;
  rawToken: string;
  expiresAt: Date;
}

interface DbUserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  role: UserRole;
  has_avatar?: boolean;
  failed_login_attempts?: number;
  locked_until?: Date | string | null;
  created_at: Date | string;
}

// Precomputed dummy scrypt hash so nonexistent-email logins perform comparable work
const DUMMY_SCRYPT_HASH =
  'scrypt:16384:8:1:00112233445566778899aabbccddeeff:' + '00'.repeat(64);

function toPublicUser(
  row: Pick<DbUserRow, 'id' | 'email' | 'name' | 'role' | 'has_avatar' | 'created_at'>
): PublicUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    hasAvatar: Boolean(row.has_avatar),
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : new Date(row.created_at).toISOString(),
  };
}

const MAX_FAILED_LOGIN_ATTEMPTS = 5;
const ACCOUNT_LOCKOUT_MINUTES = 5;

export async function registerUser(
  db: DbPool,
  input: { email: string; name: string; password: string },
  meta: SessionMeta
): Promise<AuthSessionResult> {
  const email = normalizeEmailAddress(input.email);
  const name = normalizeDisplayName(input.name);

  const existing = await db.query<{ id: string }>(
    'SELECT id FROM users WHERE LOWER(email) = LOWER($1)',
    [email]
  );
  if (existing.rows.length > 0) {
    throw new HttpError(409, 'An account with this email already exists', 'EMAIL_EXISTS');
  }

  const passwordHash = await hashPassword(input.password);
  const userId = crypto.randomUUID();
  const rawToken = generateOpaqueToken(32);
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + meta.ttlHours * 60 * 60 * 1000);

  const user = await db.withTransaction(async (tx) => {
    if (meta.previousSessionToken) {
      await tx.query('DELETE FROM sessions WHERE token_hash = $1', [
        sha256Hex(meta.previousSessionToken),
      ]);
    }

    // Role is unconditionally hardcoded to 'user' on self-registration
    const inserted = await tx.query<DbUserRow>(
      `INSERT INTO users (id, email, name, password_hash, role)
       VALUES ($1, $2, $3, $4, 'user')
       RETURNING id, email, name, password_hash, role, created_at`,
      [userId, email, name, passwordHash]
    );

    await tx.query(
      `INSERT INTO sessions (id, user_id, token_hash, expires_at, ip_address, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        crypto.randomUUID(),
        userId,
        tokenHash,
        expiresAt.toISOString(),
        meta.ipAddress ?? null,
        meta.userAgent ?? null,
      ]
    );

    await appendAuditEntryInTx(tx, {
      actorId: userId,
      actorEmail: email,
      action: 'REGISTER',
      details: { role: 'user' },
    });

    return toPublicUser(inserted.rows[0]);
  });

  return { user, rawToken, expiresAt };
}

export async function loginUser(
  db: DbPool,
  input: { email: string; password: string },
  meta: SessionMeta
): Promise<AuthSessionResult> {
  const email = normalizeEmailAddress(input.email);
  const result = await db.query<DbUserRow>(
    `SELECT id, email, name, password_hash, role,
            (avatar_data IS NOT NULL) AS has_avatar,
            failed_login_attempts, locked_until,
            created_at
     FROM users
     WHERE LOWER(email) = LOWER($1)`,
    [email]
  );

  const row = result.rows[0];
  const isLocked =
    Boolean(row?.locked_until) &&
    new Date(row!.locked_until as string | Date).getTime() > Date.now();

  if (isLocked && row) {
    await verifyPassword(input.password, DUMMY_SCRYPT_HASH);
    throw new HttpError(
      429,
      'Account temporarily locked due to multiple failed sign-in attempts. Please wait 5 minutes or reset your password.',
      'ACCOUNT_LOCKED'
    );
  }

  const passwordValid = row
    ? await verifyPassword(input.password, row.password_hash)
    : await verifyPassword(input.password, DUMMY_SCRYPT_HASH).then(() => false);

  if (!row || !passwordValid) {
    let lockedNow = false;
    await db.withTransaction(async (tx) => {
      if (row) {
        const nextAttempts = Number(row.failed_login_attempts ?? 0) + 1;
        if (nextAttempts >= MAX_FAILED_LOGIN_ATTEMPTS) {
          lockedNow = true;
          const lockedUntil = new Date(
            Date.now() + ACCOUNT_LOCKOUT_MINUTES * 60 * 1000
          ).toISOString();
          await tx.query(
            'UPDATE users SET failed_login_attempts = 0, locked_until = $1 WHERE id = $2',
            [lockedUntil, row.id]
          );
          await appendAuditEntryInTx(tx, {
            actorId: row.id,
            actorEmail: row.email,
            action: 'LOGIN_FAILED',
            details: { reason: 'invalid_password', attempts: nextAttempts },
          });
          await appendAuditEntryInTx(tx, {
            actorId: row.id,
            actorEmail: row.email,
            action: 'ACCOUNT_LOCKED',
            details: { lockMinutes: ACCOUNT_LOCKOUT_MINUTES },
          });
          return;
        }
        await tx.query('UPDATE users SET failed_login_attempts = $1 WHERE id = $2', [
          nextAttempts,
          row.id,
        ]);
      }

      await appendAuditEntryInTx(tx, {
        actorId: row?.id ?? null,
        actorEmail: email,
        action: 'LOGIN_FAILED',
        details: { reason: row ? 'invalid_password' : 'unknown_email' },
      });
    });

    if (lockedNow) {
      throw new HttpError(
        429,
        'Account temporarily locked due to multiple failed sign-in attempts. Please wait 5 minutes or reset your password.',
        'ACCOUNT_LOCKED'
      );
    }
    throw new HttpError(401, 'Invalid email or password', 'INVALID_CREDENTIALS');
  }

  const rawToken = generateOpaqueToken(32);
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + meta.ttlHours * 60 * 60 * 1000);

  await db.withTransaction(async (tx) => {
    if (meta.previousSessionToken) {
      await tx.query('DELETE FROM sessions WHERE token_hash = $1', [
        sha256Hex(meta.previousSessionToken),
      ]);
    }

    await tx.query(
      'UPDATE users SET failed_login_attempts = 0, locked_until = NULL WHERE id = $1',
      [row.id]
    );

    await tx.query('DELETE FROM sessions WHERE user_id = $1 AND expires_at <= NOW()', [row.id]);

    await tx.query(
      `INSERT INTO sessions (id, user_id, token_hash, expires_at, ip_address, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        crypto.randomUUID(),
        row.id,
        tokenHash,
        expiresAt.toISOString(),
        meta.ipAddress ?? null,
        meta.userAgent ?? null,
      ]
    );

    await appendAuditEntryInTx(tx, {
      actorId: row.id,
      actorEmail: row.email,
      action: 'LOGIN',
      details: { ipAddress: meta.ipAddress ?? null },
    });
  });

  return {
    user: toPublicUser(row),
    rawToken,
    expiresAt,
  };
}

export async function authenticateSession(
  db: DbPool,
  rawToken: string | undefined
): Promise<PublicUser | null> {
  if (!rawToken || rawToken.length < 16) {
    return null;
  }

  const tokenHash = sha256Hex(rawToken);
  const result = await db.query<DbUserRow>(
    `SELECT u.id, u.email, u.name, u.role,
            (u.avatar_data IS NOT NULL) AS has_avatar,
            u.created_at
     FROM sessions s
     INNER JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > NOW()`,
    [tokenHash]
  );

  if (result.rows.length === 0) {
    return null;
  }

  return toPublicUser(result.rows[0]);
}

export async function logoutSession(
  db: DbPool,
  rawToken: string | undefined,
  actor: PublicUser | null
): Promise<void> {
  if (!rawToken) {
    return;
  }
  const tokenHash = sha256Hex(rawToken);
  await db.withTransaction(async (tx) => {
    const deleted = await tx.query<{ user_id: string }>(
      'DELETE FROM sessions WHERE token_hash = $1 RETURNING user_id',
      [tokenHash]
    );
    if (deleted.rows.length > 0 && actor) {
      await appendAuditEntryInTx(tx, {
        actorId: actor.id,
        actorEmail: actor.email,
        action: 'LOGOUT',
      });
    }
  });
}

export interface ColleagueSummary {
  id: string;
  name: string;
  email: string;
}

export async function searchColleagues(
  db: DbPool,
  currentUserId: string,
  query: string
): Promise<ColleagueSummary[]> {
  const clean = query.trim().toLowerCase();
  if (!clean) {
    const res = await db.query<ColleagueSummary>(
      `SELECT id, name, email
       FROM users
       WHERE id <> $1
       ORDER BY name ASC
       LIMIT 15`,
      [currentUserId]
    );
    return res.rows;
  }

  const pattern = `%${clean}%`;
  const res = await db.query<ColleagueSummary>(
    `SELECT id, name, email
     FROM users
     WHERE id <> $1
       AND (LOWER(email) LIKE $2 OR LOWER(name) LIKE $2)
     ORDER BY name ASC
     LIMIT 15`,
    [currentUserId, pattern]
  );
  return res.rows;
}

const RESET_TOKEN_TTL_MINUTES = 15;

export async function requestPasswordReset(
  db: DbPool,
  rawEmail: string
): Promise<{ rawToken: string | null; email: string }> {
  const email = rawEmail.trim().toLowerCase();
  const userRes = await db.query<{ id: string; email: string }>(
    'SELECT id, email FROM users WHERE email = $1',
    [email]
  );
  const user = userRes.rows[0];
  if (!user) {
    return { rawToken: null, email };
  }

  const rawToken = generateOpaqueToken(32);
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MINUTES * 60 * 1000);

  await db.withTransaction(async (tx) => {
    // Invalidate any prior unused reset tokens for this user
    await tx.query(
      'UPDATE password_reset_tokens SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL',
      [user.id]
    );

    await tx.query(
      `INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4)`,
      [crypto.randomUUID(), user.id, tokenHash, expiresAt.toISOString()]
    );

    await appendAuditEntryInTx(tx, {
      actorId: user.id,
      actorEmail: user.email,
      action: 'PASSWORD_RESET_REQUEST',
      details: { expiresInMinutes: RESET_TOKEN_TTL_MINUTES },
    });
  });

  return { rawToken, email: user.email };
}

export async function resetPasswordWithToken(
  db: DbPool,
  rawToken: string,
  newPassword: string
): Promise<void> {
  if (!rawToken || rawToken.length < 16) {
    throw new HttpError(400, 'Invalid or expired password reset link', 'INVALID_RESET_TOKEN');
  }

  const tokenHash = sha256Hex(rawToken);
  const newPasswordHash = await hashPassword(newPassword);

  await db.withTransaction(async (tx) => {
    const tokenRes = await tx.query<{
      id: string;
      user_id: string;
      email: string;
    }>(
      `UPDATE password_reset_tokens prt
       SET used_at = NOW()
       FROM users u
       WHERE prt.user_id = u.id
         AND prt.token_hash = $1
         AND prt.used_at IS NULL
         AND prt.expires_at > NOW()
       RETURNING prt.id, prt.user_id, u.email`,
      [tokenHash]
    );

    const consumed = tokenRes.rows[0];
    if (!consumed) {
      throw new HttpError(
        400,
        'This password reset link is invalid or has expired',
        'INVALID_RESET_TOKEN'
      );
    }

    await tx.query(
      'UPDATE users SET password_hash = $1, failed_login_attempts = 0, locked_until = NULL WHERE id = $2',
      [newPasswordHash, consumed.user_id]
    );

    // Revoke all active server-side sessions immediately on password reset
    await tx.query('DELETE FROM sessions WHERE user_id = $1', [consumed.user_id]);

    await appendAuditEntryInTx(tx, {
      actorId: consumed.user_id,
      actorEmail: consumed.email,
      action: 'PASSWORD_RESET',
      details: { sessionsRevoked: true },
    });
  });
}

const ALLOWED_AVATAR_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);

export async function updateProfileName(
  db: DbPool,
  userId: string,
  rawName: string
): Promise<PublicUser> {
  const name = normalizeDisplayName(rawName);
  const res = await db.query<DbUserRow>(
    `UPDATE users
     SET name = $1
     WHERE id = $2
     RETURNING id, email, name, role, (avatar_data IS NOT NULL) AS has_avatar, created_at`,
    [name, userId]
  );
  if (res.rows.length === 0) {
    throw new HttpError(404, 'User not found', 'USER_NOT_FOUND');
  }
  return toPublicUser(res.rows[0]);
}

export async function updateProfileAvatar(
  db: DbPool,
  userId: string,
  buffer: Buffer,
  rawMime: string | undefined
): Promise<PublicUser> {
  const mime = normalizeMimeType(rawMime);
  if (!ALLOWED_AVATAR_MIMES.has(mime)) {
    throw new HttpError(
      400,
      'Profile photo must be a PNG, JPEG, or WebP image',
      'INVALID_AVATAR_TYPE'
    );
  }
  if (buffer.length === 0) {
    throw new HttpError(400, 'Avatar image cannot be empty', 'EMPTY_FILE');
  }
  const storedMime = mime === 'image/jpg' ? 'image/jpeg' : mime;

  const res = await db.query<DbUserRow>(
    `UPDATE users
     SET avatar_data = $1, avatar_mime = $2
     WHERE id = $3
     RETURNING id, email, name, role, (avatar_data IS NOT NULL) AS has_avatar, created_at`,
    [buffer, storedMime, userId]
  );
  if (res.rows.length === 0) {
    throw new HttpError(404, 'User not found', 'USER_NOT_FOUND');
  }
  return toPublicUser(res.rows[0]);
}

export async function removeProfileAvatar(db: DbPool, userId: string): Promise<PublicUser> {
  const res = await db.query<DbUserRow>(
    `UPDATE users
     SET avatar_data = NULL, avatar_mime = NULL
     WHERE id = $1
     RETURNING id, email, name, role, (avatar_data IS NOT NULL) AS has_avatar, created_at`,
    [userId]
  );
  if (res.rows.length === 0) {
    throw new HttpError(404, 'User not found', 'USER_NOT_FOUND');
  }
  return toPublicUser(res.rows[0]);
}

export async function getUserAvatar(
  db: DbPool,
  userId: string
): Promise<{ content: Buffer; mimeType: string } | null> {
  if (!isValidUuid(userId)) {
    return null;
  }
  const res = await db.query<{ avatar_data: Buffer | null; avatar_mime: string | null }>(
    'SELECT avatar_data, avatar_mime FROM users WHERE id = $1',
    [userId]
  );
  const row = res.rows[0];
  if (!row || !row.avatar_data || !row.avatar_mime) {
    return null;
  }
  return {
    content: Buffer.from(row.avatar_data),
    mimeType: row.avatar_mime,
  };
}
