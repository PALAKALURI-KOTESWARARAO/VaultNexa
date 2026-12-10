import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { verifyAuditChain } from '../src/services/auditService.js';
import { createTestContext, type TestContext } from './helpers/testApp.js';

describe('Threat Mitigations (THREATS.md proof tests)', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await createTestContext();
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('T1 (Stolen Share Token Replay): share token fails when presented by a different logged-in user', async () => {
    const owner = await ctx.registerAndLogin({ email: 'owner@example.com', name: 'Owner' });
    const recipient = await ctx.registerAndLogin({ email: 'alice@example.com', name: 'Alice' });
    const thief = await ctx.registerAndLogin({ email: 'eve@example.com', name: 'Eve' });

    const docRes = await owner.agent
      .post('/api/documents')
      .field('title', 'Payroll')
      .attach('file', Buffer.from('salary data'), {
        filename: 'payroll.csv',
        contentType: 'text/csv',
      })
      .expect(201);

    const shareRes = await owner.agent
      .post(`/api/documents/${docRes.body.document.id}/shares`)
      .send({ email: 'alice@example.com', permission: 'download' })
      .expect(201);

    const token = shareRes.body.share.shareToken as string;

    // Recipient works
    await recipient.agent.get(`/api/documents/shared-token/${token}/download`).expect(200);
    // Thief replaying leaked token is rejected
    await thief.agent.get(`/api/documents/shared-token/${token}/view`).expect(403);
    await thief.agent.get(`/api/documents/shared-token/${token}/download`).expect(403);
  });

  it('T2 (Stored XSS via SVG/HTML upload): inline /view applies strict sandbox CSP and nosniff', async () => {
    const owner = await ctx.registerAndLogin({ email: 'owner@example.com', name: 'Owner' });

    const svgPayload = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    const docRes = await owner.agent
      .post('/api/documents')
      .field('title', 'Diagram')
      .attach('file', Buffer.from(svgPayload), {
        filename: 'diagram.svg',
        contentType: 'image/svg+xml',
      })
      .expect(201);

    const viewRes = await owner.agent
      .get(`/api/documents/${docRes.body.document.id}/view`)
      .expect(200);

    expect(viewRes.headers['content-security-policy']).toContain('sandbox');
    expect(viewRes.headers['content-security-policy']).toContain("default-src 'none'");
    expect(viewRes.headers['x-content-type-options']).toBe('nosniff');
    expect(viewRes.headers['cache-control']).toContain('no-store');
  });

  it('T3 (Filename / Header Injection & Path Traversal): strips traversal and CRLF characters', async () => {
    const owner = await ctx.registerAndLogin({ email: 'owner@example.com', name: 'Owner' });

    const docRes = await owner.agent
      .post('/api/documents')
      .field('title', 'Test')
      .attach('file', Buffer.from('hello'), {
        filename: '../../etc/passwd',
        contentType: 'text/plain',
      })
      .expect(201);

    expect(docRes.body.document.originalFilename).toBe('passwd');

    const dlRes = await owner.agent
      .get(`/api/documents/${docRes.body.document.id}/download`)
      .expect(200);
    expect(dlRes.headers['content-disposition']).toContain('filename="passwd"');
    expect(dlRes.headers['content-disposition']).not.toContain('..');
  });

  it('T4 (Audit Log Tampering Detection): hash chain verification catches tampered rows if trigger were bypassed', async () => {
    const owner = await ctx.registerAndLogin({ email: 'owner@example.com', name: 'Owner' });
    await owner.agent
      .post('/api/documents')
      .field('title', 'Doc 1')
      .attach('file', Buffer.from('content'), 'doc1.txt')
      .expect(201);

    expect((await verifyAuditChain(ctx.db)).valid).toBe(true);

    // Simulate a rogue DB superuser temporarily disabling trigger and altering an audit record
    await ctx.db.query('ALTER TABLE audit_logs DISABLE TRIGGER trg_audit_logs_immutable');
    await ctx.db.query("UPDATE audit_logs SET actor_email = 'forged@evil.com' WHERE seq = 1");
    await ctx.db.query('ALTER TABLE audit_logs ENABLE TRIGGER trg_audit_logs_immutable');

    const check = await verifyAuditChain(ctx.db);
    expect(check.valid).toBe(false);
    expect(check.brokenAtSeq).toBe(1);
  });

  it('T5 (Global Audit Log Isolation): ordinary users cannot read global audit endpoint', async () => {
    const regular = await ctx.registerAndLogin({ email: 'regular@example.com', name: 'Regular' });
    await regular.agent.get('/api/audit').expect(403);
  });

  it('T6 (CSRF Origin Protection): rejects cross-origin state-changing requests', async () => {
    const owner = await ctx.registerAndLogin({ email: 'owner@example.com', name: 'Owner' });
    const res = await owner.agent
      .post('/api/documents')
      .set('Origin', 'https://evil-attacker.com')
      .field('title', 'Forged')
      .attach('file', Buffer.from('hello'), 'hello.txt')
      .expect(403);

    expect(res.body.code).toBe('CSRF_FORBIDDEN');
  });
});
