import pg from 'pg';

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number | null;
}

export interface DbQueryable {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<QueryResult<T>>;
}

export interface DbPool extends DbQueryable {
  withTransaction<T>(fn: (client: DbQueryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function createPgPool(databaseUrl: string, ssl: boolean): DbPool {
  if (!databaseUrl) {
    throw new Error(
      'DATABASE_URL is required. Copy .env.example to .env and provide a PostgreSQL connection string.'
    );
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
