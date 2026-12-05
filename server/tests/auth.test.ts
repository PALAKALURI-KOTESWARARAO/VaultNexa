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

  it('supports uploading/fetching/removing raster profile avatar and blocks SVG avatars', async () => {
    const { agent, userId } = await ctx.registerAndLogin({
      email: 'eva@example.com',
      name: 'Eva',
    });

    // Reject SVG avatar (stored XSS defense)
    await agent
      .post('/api/auth/profile/avatar')
      .attach('avatar', Buffer.from('<svg><script>alert(1)</script></svg>'), {
        filename: 'evil.svg',
        contentType: 'image/svg+xml',
      })
      .expect(400);

    // Upload PNG avatar
    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 1]);
    const upRes = await agent
      .post('/api/auth/profile/avatar')
      .attach('avatar', pngBytes, { filename: 'avatar.png', contentType: 'image/png' })
      .expect(200);
    expect(upRes.body.user.hasAvatar).toBe(true);

    // Fetch avatar authenticated
    const imgRes = await agent.get(`/api/auth/avatar/${userId}`).expect(200);
    expect(imgRes.headers['content-type']).toContain('image/png');
    expect(imgRes.headers['x-content-type-options']).toBe('nosniff');

    // Update display name
    const nameRes = await agent
      .patch('/api/auth/profile')
      .send({ name: 'Eva Prime' })
      .expect(200);
    expect(nameRes.body.user.name).toBe('Eva Prime');

    // Remove avatar
    const delRes = await agent.delete('/api/auth/profile/avatar').expect(200);
    expect(delRes.body.user.hasAvatar).toBe(false);
    await agent.get(`/api/auth/avatar/${userId}`).expect(404);
  });

  it('enforces exact name, email, strong password, case-insensitive uniqueness, and 5-attempt lockout', async () => {
    // Reject HTML/script or numeric-only display names
    await request(ctx.app)
      .post('/api/auth/register')
      .send({
        email: 'valid@example.com',
        name: '<script>alert(1)</script>',
        password: 'StrongPassword123!',
      })
      .expect(400);

    await request(ctx.app)
      .post('/api/auth/register')
      .send({
        email: 'valid@example.com',
        name: '123456',
        password: 'StrongPassword123!',
      })
      .expect(400);

    // Reject malformed emails
    await request(ctx.app)
      .post('/api/auth/register')
      .send({
        email: 'not-a-domain@localhost',
        name: 'Valid Name',
        password: 'StrongPassword123!',
      })
      .expect(400);

    await request(ctx.app)
      .post('/api/auth/register')
      .send({
        email: 'bad..dots@example.com',
        name: 'Valid Name',
        password: 'StrongPassword123!',
      })
      .expect(400);

    // Reject weak passwords
    await request(ctx.app)
      .post('/api/auth/register')
      .send({
        email: 'weak@example.com',
        name: 'Valid Name',
        password: 'password123',
      })
      .expect(400);

    // Valid registration normalizes extra whitespace in name and email casing
    const okRes = await request(ctx.app)
      .post('/api/auth/register')
      .send({
        email: '  Strict.User@Example.COM ',
        name: '  Jane   O\'Connor  ',
        password: 'StrongPassword123!',
      })
      .expect(201);
    expect(okRes.body.user.email).toBe('strict.user@example.com');
    expect(okRes.body.user.name).toBe("Jane O'Connor");

    // Case-variant duplicate rejected
    await request(ctx.app)
      .post('/api/auth/register')
      .send({
        email: 'STRICT.USER@example.com',
        name: 'Jane Two',
        password: 'StrongPassword123!',
      })
      .expect(409);

    // 5 failed login attempts lock the account and log ACCOUNT_LOCKED
    for (let i = 0; i < 4; i++) {
      await request(ctx.app)
        .post('/api/auth/login')
        .send({ email: 'strict.user@example.com', password: 'WrongPassword1!' })
        .expect(401);
    }
    const lockRes = await request(ctx.app)
      .post('/api/auth/login')
      .send({ email: 'strict.user@example.com', password: 'WrongPassword1!' })
      .expect(429);
    expect(lockRes.body.code).toBe('ACCOUNT_LOCKED');

    // Even correct password is refused while locked
    await request(ctx.app)
      .post('/api/auth/login')
      .send({ email: 'strict.user@example.com', password: 'StrongPassword123!' })
      .expect(429);

    // Password reset clears lockout immediately
    const reset = await requestPasswordReset(ctx.db, 'strict.user@example.com');
    await request(ctx.app)
      .post('/api/auth/reset-password')
      .send({ token: reset.rawToken, password: 'BrandNewPassword99!' })
      .expect(200);
    await request(ctx.app)
      .post('/api/auth/login')
      .send({ email: 'strict.user@example.com', password: 'BrandNewPassword99!' })
      .expect(200);

    const logs = await ctx.db.query<{ action: string }>(
      'SELECT action FROM audit_logs ORDER BY seq ASC'
    );
    expect(logs.rows.map((r) => r.action)).toContain('ACCOUNT_LOCKED');
  });

  it('rejects fake/placeholder names, disposable email domains, and fake email local-parts', async () => {
    for (const fakeName of ['Test User', 'Fake Name', 'Admin', 'Qwerty', 'Aaaa']) {
      await request(ctx.app)
        .post('/api/auth/register')
        .send({
          email: 'realperson@company.com',
          name: fakeName,
          password: 'StrongPassword123!',
        })
        .expect(400);
    }

    for (const fakeEmail of [
      'john@mailinator.com',
      'jane@yopmail.com',
      'user@tempmail.com',
      'real@fake.com',
      'fake@gmail.com',
      'dummy@company.com',
    ]) {
      await request(ctx.app)
        .post('/api/auth/register')
        .send({
          email: fakeEmail,
          name: 'Koteswara Rao',
          password: 'StrongPassword123!',
        })
        .expect(400);
    }

    // Genuine original email IDs and real names are accepted
    const realRes = await request(ctx.app)
      .post('/api/auth/register')
      .send({
        email: 'koteswararao.p@gmail.com',
        name: 'Koteswara Rao',
        password: 'StrongPassword123!',
      })
      .expect(201);
    expect(realRes.body.user.email).toBe('koteswararao.p@gmail.com');
  });
});
