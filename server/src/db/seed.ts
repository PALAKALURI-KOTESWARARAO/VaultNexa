import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../config/env.js';
import { hashPassword } from '../services/cryptoService.js';
import { runMigrations } from './migrate.js';
import { createPgPool } from './pool.js';

async function seed(): Promise<void> {
  const config = loadConfig();
  const db = createPgPool(config.databaseUrl, config.pgSsl);

  const adminEmail = (process.env.ADMIN_EMAIL ?? 'admin@vaultnexa.local').trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD ?? 'ChangeMeNow_12345!';
  const adminName = (process.env.ADMIN_NAME ?? 'VaultNexa Admin').trim();

  try {
    await runMigrations(db);
    const existing = await db.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [
      adminEmail,
    ]);

    if (existing.rows.length > 0) {
      console.log(`Admin user already exists: ${adminEmail}`);
      return;
    }

    const passwordHash = await hashPassword(adminPassword);
    await db.query(
      `INSERT INTO users (id, email, name, password_hash, role)
       VALUES ($1, $2, $3, $4, 'admin')`,
      [crypto.randomUUID(), adminEmail, adminName, passwordHash]
    );
    console.log(`Seeded admin user: ${adminEmail}`);
  } finally {
    await db.close();
  }
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  await seed();
}
