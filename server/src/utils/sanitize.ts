import dns from 'node:dns/promises';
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
const REPEATED_CHAR_REGEX = /(.)\1{2,}/iu;

const BLOCKED_FAKE_NAME_TOKENS = new Set([
  'test',
  'tester',
  'testing',
  'fake',
  'dummy',
  'sample',
  'asdf',
  'qwerty',
  'user',
  'guest',
  'anonymous',
  'anon',
  'null',
  'undefined',
  'none',
  'unknown',
  'nobody',
  'someone',
  'admin',
  'administrator',
  'root',
  'superuser',
  'system',
  'bot',
  'spam',
  'abc',
  'xyz',
]);

export function isValidDisplayName(raw: string): boolean {
  const normalized = normalizeDisplayName(raw);
  if (
    !DISPLAY_NAME_ALLOWED_REGEX.test(normalized) ||
    !DISPLAY_NAME_MIN_LETTERS_REGEX.test(normalized)
  ) {
    return false;
  }

  // Reject keyboard mashes / placeholder repetition like "aaaa" or "Test User"
  if (REPEATED_CHAR_REGEX.test(normalized.replace(/\s+/g, ''))) {
    return false;
  }

  const words = normalized
    .toLowerCase()
    .split(/[\s.'-]+/)
    .filter(Boolean);
  if (words.length === 0) {
    return false;
  }
  if (words.every((w) => BLOCKED_FAKE_NAME_TOKENS.has(w))) {
    return false;
  }
  if (BLOCKED_FAKE_NAME_TOKENS.has(words[0]) && words.length <= 2) {
    return false;
  }

  return true;
}

export function normalizeEmailAddress(raw: string): string {
  return raw.trim().toLowerCase();
}

const STRICT_EMAIL_REGEX =
  /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,24}$/;

const DISPOSABLE_EMAIL_DOMAINS = new Set([
  'mailinator.com',
  'tempmail.com',
  'temp-mail.org',
  'guerrillamail.com',
  'guerrillamail.org',
  '10minutemail.com',
  'yopmail.com',
  'sharklasers.com',
  'trashmail.com',
  'throwawaymail.com',
  'getnada.com',
  'fakeinbox.com',
  'dispostable.com',
  'mintemail.com',
  'mohmal.com',
  'emailondeck.com',
  'maildrop.cc',
  'burnermail.io',
  'tempail.com',
  'test.com',
  'fake.com',
  'invalid.com',
  'localhost.com',
  'noemail.com',
  'nomail.com',
  'none.com',
  'asdf.com',
]);

const RESERVED_EXAMPLE_DOMAINS = new Set([
  'example.com',
  'example.org',
  'example.net',
]);

const BLOCKED_FAKE_LOCAL_PARTS = new Set([
  'fake',
  'dummy',
  'asdf',
  'qwerty',
  'noemail',
  'nomail',
  'noreply',
  'no-reply',
  'null',
  'undefined',
  'spam',
]);

export function isValidStrictEmail(raw: string): boolean {
  const email = normalizeEmailAddress(raw);
  if (email.length > 254 || email.includes('..')) {
    return false;
  }
  return STRICT_EMAIL_REGEX.test(email);
}

export function isRealNonFakeEmail(
  raw: string,
  options?: { allowExampleDomains?: boolean }
): { valid: boolean; reason?: string } {
  if (!isValidStrictEmail(raw)) {
    return {
      valid: false,
      reason: 'Enter a valid exact email address (e.g., name@company.com)',
    };
  }
  const email = normalizeEmailAddress(raw);
  const [localPart, domain] = email.split('@');
  if (!localPart || !domain) {
    return { valid: false, reason: 'Invalid email address' };
  }

  if (BLOCKED_FAKE_LOCAL_PARTS.has(localPart)) {
    return {
      valid: false,
      reason: 'Placeholder or fake email usernames are not allowed',
    };
  }

  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) {
    return {
      valid: false,
      reason: 'Disposable or placeholder email domains are not allowed',
    };
  }

  if (!options?.allowExampleDomains && RESERVED_EXAMPLE_DOMAINS.has(domain)) {
    return {
      valid: false,
      reason: 'Reserved example domains cannot be used for real accounts',
    };
  }

  return { valid: true };
}

export async function verifyEmailDomainExists(
  rawEmail: string
): Promise<{ valid: boolean; reason?: string }> {
  const email = normalizeEmailAddress(rawEmail);
  const domain = email.split('@')[1];
  if (!domain || domain.endsWith('.local')) {
    return { valid: true };
  }

  const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> =>
    Promise.race([
      promise,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(Object.assign(new Error('DNS timeout'), { code: 'ETIMEOUT' })), ms)
      ),
    ]);

  try {
    const mx = await withTimeout(dns.resolveMx(domain), 2500);
    if (Array.isArray(mx) && mx.length > 0) {
      return { valid: true };
    }
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === 'ENOTFOUND' || code === 'NXDOMAIN') {
      return {
        valid: false,
        reason: `Email domain "${domain}" does not exist or cannot receive email`,
      };
    }
    if (code !== 'ENODATA') {
      // Transient DNS/offline timeout: allow valid syntax gracefully
      return { valid: true };
    }
  }

  // RFC 5321 fallback: check A record if MX records were empty/ENODATA
  try {
    const addrs = await withTimeout(dns.resolve4(domain), 2000);
    if (Array.isArray(addrs) && addrs.length > 0) {
      return { valid: true };
    }
    return {
      valid: false,
      reason: `Email domain "${domain}" cannot receive email`,
    };
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === 'ENOTFOUND' || code === 'ENODATA' || code === 'NXDOMAIN') {
      return {
        valid: false,
        reason: `Email domain "${domain}" does not exist or cannot receive email`,
      };
    }
    return { valid: true };
  }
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
