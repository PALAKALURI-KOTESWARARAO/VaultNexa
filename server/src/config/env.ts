import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Load root .env if present (works when running from root or server/)
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config();

export interface AppConfig {
  port: number;
  nodeEnv: string;
  isProd: boolean;
  databaseUrl: string;
  pgSsl: boolean;
  clientOrigin: string;
  sessionTtlHours: number;
  maxUploadBytes: number;
  devShowResetLink: boolean;
}

export function loadConfig(): AppConfig {
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const port = Number(process.env.PORT ?? 4000);
  const sessionTtlHours = Number(process.env.SESSION_TTL_HOURS ?? 24);
  const databaseUrl = process.env.DATABASE_URL ?? '';

  if (!Number.isFinite(port) || port <= 0) {
    throw new Error(`Invalid PORT: ${process.env.PORT}`);
  }
  if (!Number.isFinite(sessionTtlHours) || sessionTtlHours <= 0) {
    throw new Error(`Invalid SESSION_TTL_HOURS: ${process.env.SESSION_TTL_HOURS}`);
  }

  return {
    port,
    nodeEnv,
    isProd: nodeEnv === 'production',
    databaseUrl,
    pgSsl: process.env.PG_SSL === 'true',
    clientOrigin:
      process.env.CLIENT_ORIGIN ?? process.env.RENDER_EXTERNAL_URL ?? 'http://localhost:5173',
    sessionTtlHours,
    maxUploadBytes: 25 * 1024 * 1024, // 25 MiB hard limit
    devShowResetLink: nodeEnv !== 'production' && process.env.DEV_SHOW_RESET_LINK === 'true',
  };
}
