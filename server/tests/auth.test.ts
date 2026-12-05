import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { requestPasswordReset } from '../src/services/authService.js';
import { createTestContext, type TestContext } from './helpers/testApp.js';

describe('Authentication & Server-Side Sessions', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await createTestContext();
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('registers a user, stores hashed password, sets HttpOnly cookie, and logs REGISTER', async () => {
    const res = await request(ctx.app)
      .post('/api/auth/register')
      .send({
        email: 'alice@example.com',
        name: 'Alice',
        password: 'StrongPassword123!',
      })
      .expect(201);

    expect(res.body.user.email).toBe('alice@example.com');
    expect(res.body.user.role).toBe('user');
    expect(res.headers['set-cookie']?.[0]).toContain('HttpOnly');

    const dbUser = await ctx.db.query<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE email = $1',
      ['alice@example.com']
    );
    expect(dbUser.rows[0].password_hash).toMatch(/^scrypt:/);
    expect(dbUser.rows[0].password_hash).not.toContain('StrongPassword123!');

    const logs = await ctx.db.query<{ action: string; actor_email: string }>(
      'SELECT action, actor_email FROM audit_logs'
    );
    expect(logs.rows).toHaveLength(1);
    expect(logs.rows[0]).toEqual({ action: 'REGISTER', actor_email: 'alice@example.com' });
  });

  it('rejects self-registration attempting to inject role=admin', async () => {
    const res = await request(ctx.app)
      .post('/api/auth/register')
      .send({
        email: 'attacker@example.com',
        name: 'Attacker',
        password: 'StrongPassword123!',
        role: 'admin',
      })
      .expect(400);

    expect(res.body.code).toBe('VALIDATION_ERROR');
  });

  it('invalidates server-side session immediately on logout', async () => {
    const { agent } = await ctx.registerAndLogin({
      email: 'bob@example.com',
      name: 'Bob',
    });

    await agent.get('/api/auth/me').expect(200);
    await agent.post('/api/auth/logout').expect(200);
    await agent.get('/api/auth/me').expect(401);
  });

  it('records LOGIN and LOGIN_FAILED in the audit log', async () => {
    await ctx.registerAndLogin({
      email: 'carol@example.com',
      name: 'Carol',
      password: 'CorrectPassword123!',
    });

    await request(ctx.app)
      .post('/api/auth/login')
      .send({ email: 'carol@example.com', password: 'WrongPassword' })
      .expect(401);

    await request(ctx.app)
      .post('/api/auth/login')
      .send({ email: 'carol@example.com', password: 'CorrectPassword123!' })
      .expect(200);

    const logs = await ctx.db.query<{ action: string }>(
      'SELECT action FROM audit_logs ORDER BY seq ASC'
    );
    expect(logs.rows.map((r) => r.action)).toEqual(['REGISTER', 'LOGIN_FAILED', 'LOGIN']);
  });

  it('handles forgot-password uniformly, enforces single-use reset tokens, revokes sessions, and audits reset', async () => {
    const { agent } = await ctx.registerAndLogin({
      email: 'dave@example.com',
      name: 'Dave',
      password: 'OldPassword123!',
    });

    // Uniform response for unknown vs existing email, and no token leaked in HTTP response
    const unknownRes = await request(ctx.app)
      .post('/api/auth/forgot-password')
      .send({ email: 'nobody@example.com' })
      .expect(200);
    expect(unknownRes.body.devResetPath).toBeUndefined();

    const knownHttpRes = await request(ctx.app)
      .post('/api/auth/forgot-password')
      .send({ email: 'dave@example.com' })
      .expect(200);
    expect(knownHttpRes.body.message).toBe(unknownRes.body.message);
    expect(knownHttpRes.body.devResetPath).toBeUndefined();

    // Generate token via service (simulating email delivery)
    const issued = await requestPasswordReset(ctx.db, 'dave@example.com');
    expect(issued.rawToken).toBeTruthy();

    // Consume reset token
    await request(ctx.app)
      .post('/api/auth/reset-password')
      .send({ token: issued.rawToken, password: 'NewStrongPassword456!' })
      .expect(200);

    // Token cannot be reused
    await request(ctx.app)
      .post('/api/auth/reset-password')
      .send({ token: issued.rawToken, password: 'AnotherPassword789!' })
      .expect(400);

    // Existing session was revoked on password reset
    await agent.get('/api/auth/me').expect(401);

    // Old password fails, new password succeeds
    await request(ctx.app)
      .post('/api/auth/login')
      .send({ email: 'dave@example.com', password: 'OldPassword123!' })
      .expect(401);
    await request(ctx.app)
      .post('/api/auth/login')
      .send({ email: 'dave@example.com', password: 'NewStrongPassword456!' })
      .expect(200);

    const logs = await ctx.db.query<{ action: string }>(
      'SELECT action FROM audit_logs ORDER BY seq ASC'
    );
    expect(logs.rows.map((r) => r.action)).toContain('PASSWORD_RESET_REQUEST');
    expect(logs.rows.map((r) => r.action)).toContain('PASSWORD_RESET');
  });
});
