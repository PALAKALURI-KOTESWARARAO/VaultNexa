import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number | null;
}

export interface DbQueryable {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<QueryResult<T>>;
  execScript?(sql: string): Promise<void>;
}

export interface DbPool extends DbQueryable {
  withTransaction<T>(fn: (client: DbQueryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

function createPgliteAdapter(dataDir?: string): DbPool {
  let resolvedDir = dataDir;
  if (resolvedDir) {
    // Keep local embedded Postgres data outside OneDrive/workspace sync locks when relative
    resolvedDir = path.isAbsolute(resolvedDir)
      ? resolvedDir
      : path.join(os.tmpdir(), resolvedDir.replace(/^\.+[\\/]/, ''));
    fs.mkdirSync(resolvedDir, { recursive: true });
    for (const stale of ['postmaster.pid', '.s.PGSQL.5432.lock.out', '.s.PGSQL.5432.lock']) {
      const stalePath = path.join(resolvedDir, stale);
      if (fs.existsSync(stalePath)) {
        try {
          fs.unlinkSync(stalePath);
        } catch {
          // Ignore if another process genuinely holds lock
        }
      }
    }
  }

  const client = resolvedDir ? new PGlite(resolvedDir) : new PGlite();

  const wrap = (runner: {
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[]; affectedRows?: number }>;
    exec: (sql: string) => Promise<unknown>;
  }): DbQueryable => ({
    async query<T = Record<string, unknown>>(
      text: string,
      params?: unknown[]
    ): Promise<QueryResult<T>> {
      await client.waitReady;
      const res = await runner.query<T>(text, params);
      return {
        rows: res.rows,
        rowCount: res.affectedRows ?? res.rows.length,
      };
    },
    async execScript(sql: string): Promise<void> {
      await client.waitReady;
      await runner.exec(sql);
    },
  });

  return {
    ...wrap(client),
    async withTransaction<T>(fn: (txClient: DbQueryable) => Promise<T>): Promise<T> {
      await client.waitReady;
      return client.transaction(async (tx) => fn(wrap(tx)));
    },
    async close(): Promise<void> {
      await client.close();
    },
  };
}

export function createPgPool(databaseUrl: string, ssl: boolean): DbPool {
  if (!databaseUrl) {
    throw new Error(
      'DATABASE_URL is required. Copy .env.example to .env and provide a PostgreSQL connection string.'
    );
  }

  if (databaseUrl.startsWith('pglite://')) {
    const target = databaseUrl.slice('pglite://'.length).trim();
    return createPgliteAdapter(target || undefined);
  }

  const pool = new pg.Pool({
    connectionString: databaseUrl,
    ssl: ssl ? { rejectUnauthorized: false } : undefined,
    max: 15,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });

  return {
    async query<T = Record<string, unknown>>(text: string, params?: unknown[]) {
      const res = await pool.query(text, params);
      return {
        rows: res.rows as T[],
        rowCount: res.rowCount,
      };
    },
    async execScript(sql: string): Promise<void> {
      await pool.query(sql);
    },
    async withTransaction<T>(fn: (client: DbQueryable) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn({
          async query<R = Record<string, unknown>>(text: string, params?: unknown[]) {
            const res = await client.query(text, params);
            return {
              rows: res.rows as R[],
              rowCount: res.rowCount,
            };
          },
          async execScript(sql: string): Promise<void> {
            await client.query(sql);
          },
        });
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
}
