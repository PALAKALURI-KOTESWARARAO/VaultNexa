import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestContext, type TestContext } from './helpers/testApp.js';

describe('Fast Sharing & Document Messaging Access Control', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await createTestContext();
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('allows owner and authorized recipient to exchange unlimited messages with pagination', async () => {
    const owner = await ctx.registerAndLogin({ email: 'owner@example.com', name: 'Owner' });
    const colleague = await ctx.registerAndLogin({
      email: 'colleague@example.com',
      name: 'Colleague',
    });

    const docRes = await owner.agent
      .post('/api/documents')
      .field('title', 'Design Spec')
      .attach('file', Buffer.from('Spec v1'), 'spec.txt')
      .expect(201);
    const docId = docRes.body.document.id as string;

    await owner.agent
      .post(`/api/documents/${docId}/shares`)
      .send({ email: 'colleague@example.com', permission: 'view' })
      .expect(201);

    // Exchange 5 rapid messages
    await owner.agent.post(`/api/documents/${docId}/messages`).send({ body: 'Msg 1' }).expect(201);
    await colleague.agent
      .post(`/api/documents/${docId}/messages`)
      .send({ body: 'Msg 2' })
      .expect(201);
    await colleague.agent
      .post(`/api/documents/${docId}/messages`)
      .send({ body: 'Msg 3' })
      .expect(201);
    await owner.agent.post(`/api/documents/${docId}/messages`).send({ body: 'Msg 4' }).expect(201);
    await colleague.agent
      .post(`/api/documents/${docId}/messages`)
      .send({ body: 'Msg 5' })
      .expect(201);

    // Fetch latest page of 3
    const page1 = await colleague.agent
      .get(`/api/documents/${docId}/messages?limit=3`)
      .expect(200);
    expect(page1.body.totalCount).toBe(5);
    expect(page1.body.hasMore).toBe(true);
    expect((page1.body.messages as Array<{ body: string }>).map((m) => m.body)).toEqual([
      'Msg 3',
      'Msg 4',
      'Msg 5',
    ]);

    // Fetch older page using beforeSeq
    const firstSeq = page1.body.messages[0].seq as string;
    const page2 = await owner.agent
      .get(`/api/documents/${docId}/messages?limit=3&beforeSeq=${firstSeq}`)
      .expect(200);
    expect(page2.body.hasMore).toBe(false);
    expect((page2.body.messages as Array<{ body: string }>).map((m) => m.body)).toEqual([
      'Msg 1',
      'Msg 2',
    ]);
  });

  it('blocks unshared outsiders and revoked recipients from reading or sending messages (G1, G2)', async () => {
    const owner = await ctx.registerAndLogin({ email: 'owner@example.com', name: 'Owner' });
    const colleague = await ctx.registerAndLogin({
      email: 'colleague@example.com',
      name: 'Colleague',
    });
    const outsider = await ctx.registerAndLogin({ email: 'outsider@example.com', name: 'Outsider' });

    const docRes = await owner.agent
      .post('/api/documents')
      .field('title', 'Board Notes')
      .attach('file', Buffer.from('Secret notes'), 'notes.txt')
      .expect(201);
    const docId = docRes.body.document.id as string;

    // Outsider denied
    await outsider.agent.get(`/api/documents/${docId}/messages`).expect(403);
    await outsider.agent
      .post(`/api/documents/${docId}/messages`)
      .send({ body: 'Trying to inject message' })
      .expect(403);

    // Share then send message, then revoke
    await owner.agent
      .post(`/api/documents/${docId}/shares`)
      .send({ email: 'colleague@example.com', permission: 'view' })
      .expect(201);
    await colleague.agent
      .post(`/api/documents/${docId}/messages`)
      .send({ body: 'Reviewed section 2' })
      .expect(201);

    await owner.agent.delete(`/api/documents/${docId}/shares/${colleague.userId}`).expect(200);

    // Revoked colleague immediately denied on both GET and POST messages
    await colleague.agent.get(`/api/documents/${docId}/messages`).expect(403);
    await colleague.agent
      .post(`/api/documents/${docId}/messages`)
      .send({ body: 'Post-revoke message' })
      .expect(403);
  });

  it('supports authenticated colleague lookup for fast sharing and blocks anonymous access', async () => {
    await request(ctx.app).get('/api/auth/colleagues').expect(401);

    const alice = await ctx.registerAndLogin({ email: 'alice@example.com', name: 'Alice' });
    await ctx.registerAndLogin({ email: 'bob@example.com', name: 'Bob Builder' });
    await ctx.registerAndLogin({ email: 'carol@example.com', name: 'Carol' });

    const res = await alice.agent.get('/api/auth/colleagues?q=bob').expect(200);
    expect(res.body.colleagues).toHaveLength(1);
    expect(res.body.colleagues[0].email).toBe('bob@example.com');
  });
});
