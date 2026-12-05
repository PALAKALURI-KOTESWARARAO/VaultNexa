import crypto from 'node:crypto';
import type { DbPool } from '../db/pool.js';
import { HttpError } from '../middleware/errorHandler.js';
import { appendAuditEntryInTx } from './auditService.js';
import { generateOpaqueToken, hashPassword, sha256Hex, verifyPassword } from './cryptoService.js';

export type UserRole = 'user' | 'admin';

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  createdAt: string;
}

export interface SessionMeta {
  ipAddress?: string;
  userAgent?: string;
  ttlHours: number;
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
  created_at: Date | string;
}

// Precomputed dummy scrypt hash so nonexistent-email logins perform comparable work
const DUMMY_SCRYPT_HASH =
  'scrypt:16384:8:1:00112233445566778899aabbccddeeff:' + '00'.repeat(64);

function toPublicUser(row: Pick<DbUserRow, 'id' | 'email' | 'name' | 'role' | 'created_at'>): PublicUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : new Date(row.created_at).toISOString(),
  };
}

export async function registerUser(
  db: DbPool,
  input: { email: string; name: string; password: string },
  meta: SessionMeta
): Promise<AuthSessionResult> {
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();

  const existing = await db.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [email]);
  if (existing.rows.length > 0) {
    throw new HttpError(409, 'An account with this email already exists', 'EMAIL_EXISTS');
  }

  const passwordHash = await hashPassword(input.password);
  const userId = crypto.randomUUID();
  const rawToken = generateOpaqueToken(32);
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + meta.ttlHours * 60 * 60 * 1000);

  const user = await db.withTransaction(async (tx) => {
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
  const email = input.email.trim().toLowerCase();
  const result = await db.query<DbUserRow>(
    'SELECT id, email, name, password_hash, role, created_at FROM users WHERE email = $1',
    [email]
  );

  const row = result.rows[0];
  const passwordValid = row
    ? await verifyPassword(input.password, row.password_hash)
    : await verifyPassword(input.password, DUMMY_SCRYPT_HASH).then(() => false);

  if (!row || !passwordValid) {
    await db.withTransaction(async (tx) => {
      await appendAuditEntryInTx(tx, {
        actorId: row?.id ?? null,
        actorEmail: email,
        action: 'LOGIN_FAILED',
        details: { reason: row ? 'invalid_password' : 'unknown_email' },
      });
    });
    throw new HttpError(401, 'Invalid email or password', 'INVALID_CREDENTIALS');
  }

  const rawToken = generateOpaqueToken(32);
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + meta.ttlHours * 60 * 60 * 1000);

  await db.withTransaction(async (tx) => {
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
    `SELECT u.id, u.email, u.name, u.role, u.created_at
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

    await tx.query('UPDATE users SET password_hash = $1 WHERE id = $2', [
      newPasswordHash,
      consumed.user_id,
    ]);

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
