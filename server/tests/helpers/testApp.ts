import crypto from 'node:crypto';
import type express from 'express';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import type { AppConfig } from '../../src/config/env.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createPgPool, type DbPool } from '../../src/db/pool.js';
import { hashPassword } from '../../src/services/cryptoService.js';

export interface TestContext {
  db: DbPool;
  app: express.Express;
  config: AppConfig;
  close(): Promise<void>;
  registerAndLogin(input: {
    email: string;
    name: string;
    password?: string;
  }): Promise<{ agent: ReturnType<typeof request.agent>; userId: string }>;
  createAdminAndLogin(input: {
    email: string;
    name: string;
    password?: string;
  }): Promise<{ agent: ReturnType<typeof request.agent>; userId: string }>;
}

export async function createTestContext(): Promise<TestContext> {
  const db = createPgPool('pglite://', false);
  await runMigrations(db);

  const config: AppConfig = {
    port: 0,
    nodeEnv: 'test',
    isProd: false,
    databaseUrl: 'pglite://memory',
    pgSsl: false,
    clientOrigin: 'http://localhost:5173',
    sessionTtlHours: 24,
    maxUploadBytes: 25 * 1024 * 1024,
    devShowResetLink: false,
  };

  const app = createApp(db, config);

  return {
    db,
    app,
    config,
    close: () => db.close(),
    async registerAndLogin({ email, name, password = 'Password123!' }) {
      const agent = request.agent(app);
      const res = await agent
        .post('/api/auth/register')
        .send({ email, name, password })
        .expect(201);
      return { agent, userId: res.body.user.id as string };
    },
    async createAdminAndLogin({ email, name, password = 'AdminPassword123!' }) {
      const userId = crypto.randomUUID();
      const passwordHash = await hashPassword(password);
      await db.query(
        `INSERT INTO users (id, email, name, password_hash, role)
         VALUES ($1, $2, $3, $4, 'admin')`,
        [userId, email.toLowerCase(), name, passwordHash]
      );
      const agent = request.agent(app);
      await agent.post('/api/auth/login').send({ email, password }).expect(200);
      return { agent, userId };
    },
  };
}
