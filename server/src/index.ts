import { createApp } from './app.js';
import { loadConfig } from './config/env.js';
import { runMigrations } from './db/migrate.js';
import { createPgPool } from './db/pool.js';

const config = loadConfig();
const db = createPgPool(config.databaseUrl, config.pgSsl);

await runMigrations(db);

const app = createApp(db, config);

const server = app.listen(config.port, () => {
  console.log(`VaultNexa server listening on http://localhost:${config.port}`);
});

async function shutdown(signal: string): Promise<void> {
  console.log(`Received ${signal}, shutting down gracefully...`);
  server.close(async () => {
    await db.close();
    process.exit(0);
  });
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
