import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { verifyAuditChain } from '../src/services/auditService.js';
import { createTestContext, type TestContext } from './helpers/testApp.js';

describe('TrustVault Core Guarantees (G1 - G5)', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await createTestContext();
  });

  afterEach(async () => {
    await ctx.close();
  });

  async function uploadSample(
    agent: ReturnType<typeof request.agent>,
    title = 'Secret Roadmap',
    content = 'Q4 confidential strategy'
  ) {
    const res = await agent
      .post('/api/documents')
      .field('title', title)
      .attach('file', Buffer.from(content, 'utf8'), {
        filename: 'roadmap.txt',
        contentType: 'text/plain',
      })
      .expect(201);
    return res.body.document as { id: string; title: string };
  }

  it('G1: Private by default — unshared users cannot reach metadata, view, download, or audit', async () => {
    const owner = await ctx.registerAndLogin({ email: 'owner@example.com', name: 'Owner' });
    const outsider = await ctx.registerAndLogin({ email: 'outsider@example.com', name: 'Outsider' });

    const doc = await uploadSample(owner.agent);

    // Unauthenticated access blocked
    await request(ctx.app).get(`/api/documents/${doc.id}`).expect(401);
    await request(ctx.app).get(`/api/documents/${doc.id}/view`).expect(401);
    await request(ctx.app).get(`/api/documents/${doc.id}/download`).expect(401);

    // Authenticated outsider access blocked on every endpoint
    const metaRes = await outsider.agent.get(`/api/documents/${doc.id}`).expect(403);
    expect(metaRes.body.document).toBeUndefined();
    await outsider.agent.get(`/api/documents/${doc.id}/view`).expect(403);
    await outsider.agent.get(`/api/documents/${doc.id}/download`).expect(403);
    await outsider.agent.get(`/api/audit/documents/${doc.id}`).expect(403);

    // Outsider's shared list is empty
    const sharedList = await outsider.agent.get('/api/documents/shared').expect(200);
    expect(sharedList.body.documents).toEqual([]);
  });

  it('G2: Immediate revocation — direct IDs and previously issued share tokens stop working immediately', async () => {
    const owner = await ctx.registerAndLogin({ email: 'owner@example.com', name: 'Owner' });
    const colleague = await ctx.registerAndLogin({ email: 'colleague@example.com', name: 'Colleague' });

    const doc = await uploadSample(owner.agent, 'Acquisition Memo', 'Confidential offer terms');

    const shareRes = await owner.agent
      .post(`/api/documents/${doc.id}/shares`)
      .send({ email: 'colleague@example.com', permission: 'download' })
      .expect(201);

    const shareToken = shareRes.body.share.shareToken as string;

    // Works before revocation via both document ID and share token
    await colleague.agent.get(`/api/documents/${doc.id}/view`).expect(200);
    await colleague.agent.get(`/api/documents/${doc.id}/download`).expect(200);
    await colleague.agent.get(`/api/documents/shared-token/${shareToken}/download`).expect(200);

    // Owner revokes access
    await owner.agent.delete(`/api/documents/${doc.id}/shares/${colleague.userId}`).expect(200);

    // Every previously working path fails immediately with 403
    await colleague.agent.get(`/api/documents/${doc.id}`).expect(403);
    await colleague.agent.get(`/api/documents/${doc.id}/view`).expect(403);
    await colleague.agent.get(`/api/documents/${doc.id}/download`).expect(403);
    await colleague.agent.get(`/api/documents/shared-token/${shareToken}/view`).expect(403);
    await colleague.agent.get(`/api/documents/shared-token/${shareToken}/download`).expect(403);
  });

  it('G3: Permission levels enforced server-side — view-only cannot download or re-share', async () => {
    const owner = await ctx.registerAndLogin({ email: 'owner@example.com', name: 'Owner' });
    const viewer = await ctx.registerAndLogin({ email: 'viewer@example.com', name: 'Viewer' });
    const thirdParty = await ctx.registerAndLogin({ email: 'third@example.com', name: 'Third' });

    const doc = await uploadSample(owner.agent, 'Board Deck', 'View-only content');

    const shareRes = await owner.agent
      .post(`/api/documents/${doc.id}/shares`)
      .send({ email: 'viewer@example.com', permission: 'view' })
      .expect(201);

    const shareToken = shareRes.body.share.shareToken as string;

    // View succeeds
    const viewRes = await viewer.agent.get(`/api/documents/${doc.id}/view`).expect(200);
    expect(viewRes.text).toBe('View-only content');
    expect(viewRes.headers['content-disposition']).toContain('inline');

    // Download via ID or share token is refused with 403
    await viewer.agent.get(`/api/documents/${doc.id}/download`).expect(403);
    await viewer.agent.get(`/api/documents/shared-token/${shareToken}/download`).expect(403);

    // Viewer cannot escalate or share with anyone else
    await viewer.agent
      .post(`/api/documents/${doc.id}/shares`)
      .send({ email: 'third@example.com', permission: 'view' })
      .expect(403);
  });

  it('G4: Owners (or admin) only can share, revoke, or delete a document', async () => {
    const owner = await ctx.registerAndLogin({ email: 'owner@example.com', name: 'Owner' });
    const downloader = await ctx.registerAndLogin({
      email: 'downloader@example.com',
      name: 'Downloader',
    });
    const outsider = await ctx.registerAndLogin({ email: 'outsider@example.com', name: 'Outsider' });
    const admin = await ctx.createAdminAndLogin({ email: 'admin@example.com', name: 'Admin' });

    const doc = await uploadSample(owner.agent);

    await owner.agent
      .post(`/api/documents/${doc.id}/shares`)
      .send({ email: 'downloader@example.com', permission: 'download' })
      .expect(201);

    // Even a user with 'download' permission cannot share, revoke, delete, or read audit log
    await downloader.agent
      .post(`/api/documents/${doc.id}/shares`)
      .send({ email: 'outsider@example.com', permission: 'view' })
      .expect(403);
    await downloader.agent
      .delete(`/api/documents/${doc.id}/shares/${downloader.userId}`)
      .expect(403);
    await downloader.agent.delete(`/api/documents/${doc.id}`).expect(403);
    await downloader.agent.get(`/api/audit/documents/${doc.id}`).expect(403);

    // Outsider cannot share, revoke, or delete
    await outsider.agent
      .post(`/api/documents/${doc.id}/shares`)
      .send({ email: 'outsider@example.com', permission: 'download' })
      .expect(403);
    await outsider.agent.delete(`/api/documents/${doc.id}`).expect(403);

    // Admin CAN view audit log and revoke/delete per G4
    await admin.agent.get(`/api/audit/documents/${doc.id}`).expect(200);
    await admin.agent.delete(`/api/documents/${doc.id}`).expect(200);
  });

  it('G5: Audit trail writes exactly one entry per action, survives doc deletion, and is DB-immutable', async () => {
    const owner = await ctx.registerAndLogin({ email: 'owner@example.com', name: 'Owner' });
    const colleague = await ctx.registerAndLogin({ email: 'colleague@example.com', name: 'Colleague' });

    const doc = await uploadSample(owner.agent, 'Compliance Report', 'Audit me');
    await owner.agent
      .post(`/api/documents/${doc.id}/shares`)
      .send({ email: 'colleague@example.com', permission: 'download' })
      .expect(201);
    await colleague.agent.get(`/api/documents/${doc.id}/view`).expect(200);
    await colleague.agent.get(`/api/documents/${doc.id}/download`).expect(200);
    await owner.agent.delete(`/api/documents/${doc.id}/shares/${colleague.userId}`).expect(200);
    await owner.agent.delete(`/api/documents/${doc.id}`).expect(200);

    // Owner can still read audit trail even after document deletion
    const auditRes = await owner.agent.get(`/api/audit/documents/${doc.id}`).expect(200);
    const actions = (auditRes.body.logs as Array<{ action: string }>).map((l) => l.action);
    // Ordered DESC by seq
    expect(actions).toEqual(['DELETE', 'REVOKE', 'DOWNLOAD', 'VIEW', 'SHARE', 'UPLOAD']);
    expect(auditRes.body.verification.valid).toBe(true);

    // Database trigger rejects UPDATE and DELETE on audit_logs
    await expect(
      ctx.db.query("UPDATE audit_logs SET action = 'VIEW' WHERE seq = 1")
    ).rejects.toThrow(/append-only/i);
    await expect(ctx.db.query('DELETE FROM audit_logs WHERE seq = 1')).rejects.toThrow(
      /append-only/i
    );

    // Hash chain remains valid across all events
    const verify = await verifyAuditChain(ctx.db);
    expect(verify.valid).toBe(true);
    expect(verify.totalEntries).toBe(8); // 2 REGISTER + 6 document events
  });

  it('G5 (multi-digit sequences): hash chain verification and ordering remain numeric past seq >= 10', async () => {
    const owner = await ctx.registerAndLogin({ email: 'owner@example.com', name: 'Owner' });
    const admin = await ctx.createAdminAndLogin({ email: 'admin@example.com', name: 'Admin' });
    const doc = await uploadSample(owner.agent, 'Multi-View Doc', 'Test 12+ views');

    // Generate 12 sequential VIEW events so seq crosses 10..15
    for (let i = 0; i < 12; i++) {
      await owner.agent.get(`/api/documents/${doc.id}/view`).expect(200);
    }

    const auditRes = await admin.agent.get('/api/audit').expect(200);
    expect(auditRes.body.verification.valid).toBe(true);
    expect(auditRes.body.verification.totalEntries).toBeGreaterThanOrEqual(15);
    const seqs = (auditRes.body.logs as Array<{ seq: string }>).map((l) => Number(l.seq));
    expect(seqs[0]).toBeGreaterThan(10);
    expect(seqs).toEqual([...seqs].sort((a, b) => b - a));
  });

  it('Owner audit summary and share-token metadata respect ownership and revocation', async () => {
    const owner = await ctx.registerAndLogin({ email: 'owner@example.com', name: 'Owner' });
    const recipient = await ctx.registerAndLogin({
      email: 'recipient@example.com',
      name: 'Recipient',
    });

    const doc = await uploadSample(owner.agent, 'Owner Only Trail', 'Hello');
    const shareRes = await owner.agent
      .post(`/api/documents/${doc.id}/shares`)
      .send({ email: 'recipient@example.com', permission: 'view' })
      .expect(201);
    const token = shareRes.body.share.shareToken as string;

    // Recipient can fetch share-token metadata while active
    const metaRes = await recipient.agent.get(`/api/documents/shared-token/${token}`).expect(200);
    expect(metaRes.body.document.title).toBe('Owner Only Trail');
    expect(metaRes.body.document.myPermission).toBe('view');

    // Owner audit summary includes their document events; recipient sees none for docs they do not own
    const ownerTrail = await owner.agent.get('/api/audit/my-documents').expect(200);
    expect(ownerTrail.body.verification.valid).toBe(true);
    expect(ownerTrail.body.logs).toHaveLength(2); // SHARE + UPLOAD

    const recipientTrail = await recipient.agent.get('/api/audit/my-documents').expect(200);
    expect(recipientTrail.body.logs).toHaveLength(0);

    // After revoke, share-token metadata fails immediately
    await owner.agent.delete(`/api/documents/${doc.id}/shares/${recipient.userId}`).expect(200);
    await recipient.agent.get(`/api/documents/shared-token/${token}`).expect(403);
  });
});
