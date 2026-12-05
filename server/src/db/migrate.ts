import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../config/env.js';
import { createPgPool, type DbPool } from './pool.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const candidateDirs = [
  path.join(__dirname, 'migrations'),
  path.resolve(__dirname, '../../src/db/migrations'),
];
const MIGRATIONS_DIR =
  candidateDirs.find((dir) => fsSync.existsSync(dir)) ?? candidateDirs[0];

export async function runMigrations(db: DbPool): Promise<string[]> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const files = (await fs.readdir(MIGRATIONS_DIR))
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const appliedResult = await db.query<{ id: string }>('SELECT id FROM schema_migrations');
  const appliedSet = new Set(appliedResult.rows.map((r) => r.id));

  const newlyApplied: string[] = [];
  for (const file of files) {
    if (appliedSet.has(file)) {
      continue;
    }
    const sql = await fs.readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
    await db.withTransaction(async (tx) => {
      if (tx.execScript) {
        await tx.execScript(sql);
      } else {
        await tx.query(sql);
      }
      await tx.query('INSERT INTO schema_migrations (id) VALUES ($1) ON CONFLICT DO NOTHING', [
        file,
      ]);
    });
    newlyApplied.push(file);
  }

  return newlyApplied;
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const config = loadConfig();
  const db = createPgPool(config.databaseUrl, config.pgSsl);
  try {
    const applied = await runMigrations(db);
    if (applied.length === 0) {
      console.log('No pending migrations.');
    } else {
      console.log('Applied migrations:', applied.join(', '));
    }
  } finally {
    await db.close();
  }
}
