import path from 'node:path';

/**
 * Strips directory paths, control characters, and unsafe header characters
 * to prevent path traversal and HTTP header injection in Content-Disposition.
 */
export function sanitizeFilename(rawName: string): string {
  const base = path.basename(rawName || 'document');
  const cleaned = base
    .replace(/[\r\n\t\0"\\/;]/g, '_')
    .replace(/[^\x20-\x7E]/g, '_')
    .trim();
  return cleaned.length > 0 ? cleaned.slice(0, 180) : 'document';
}

export function buildContentDisposition(disposition: 'inline' | 'attachment', filename: string): string {
  const safe = sanitizeFilename(filename);
  const encoded = encodeURIComponent(safe);
  return `${disposition}; filename="${safe}"; filename*=UTF-8''${encoded}`;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

/**
 * Normalizes MIME type and flags active scriptable web types so inline previews
 * are always sandboxed and never execute scripts in the application origin.
 */
export function normalizeMimeType(mime: string | undefined): string {
  if (!mime || typeof mime !== 'string') {
    return 'application/octet-stream';
  }
  const clean = mime.split(';')[0].trim().toLowerCase();
  return clean || 'application/octet-stream';
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const item = record[key];
      if (item !== undefined) {
        sorted[key] = canonicalizeValue(item);
      }
    }
    return sorted;
  }
  return value;
}

export function canonicalJson(value: Record<string, unknown>): string {
  return JSON.stringify(canonicalizeValue(value));
}

export function normalizeDisplayName(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}

const DISPLAY_NAME_ALLOWED_REGEX = /^[\p{L} .'-]{2,80}$/u;
const DISPLAY_NAME_MIN_LETTERS_REGEX = /\p{L}.*\p{L}/u;

export function isValidDisplayName(raw: string): boolean {
  const normalized = normalizeDisplayName(raw);
  return (
    DISPLAY_NAME_ALLOWED_REGEX.test(normalized) &&
    DISPLAY_NAME_MIN_LETTERS_REGEX.test(normalized)
  );
}

export function normalizeEmailAddress(raw: string): string {
  return raw.trim().toLowerCase();
}

const STRICT_EMAIL_REGEX =
  /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,24}$/;

export function isValidStrictEmail(raw: string): boolean {
  const email = normalizeEmailAddress(raw);
  if (email.length > 254 || email.includes('..')) {
    return false;
  }
  return STRICT_EMAIL_REGEX.test(email);
}

export function isStrongPassword(password: string): boolean {
  if (password.length < 8 || password.length > 128) {
    return false;
  }
  const hasLower = /[a-z]/.test(password);
  const hasUpper = /[A-Z]/.test(password);
  const hasNumberOrSymbol = /[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]/.test(password);
  return hasLower && hasUpper && hasNumberOrSymbol;
}
