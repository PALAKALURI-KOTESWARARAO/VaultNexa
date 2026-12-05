const BLOCKED_FAKE_NAMES = new Set([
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

const DISPOSABLE_OR_FAKE_DOMAINS = new Set([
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
  'example.com',
  'example.org',
  'example.net',
  'invalid.com',
  'localhost.com',
  'noemail.com',
  'nomail.com',
  'none.com',
  'asdf.com',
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

export function validateRealFullName(raw: string): { valid: boolean; clean: string; error?: string } {
  const clean = raw.trim().replace(/\s+/g, ' ');
  if (!/^[\p{L} .'-]{2,80}$/u.test(clean) || !/\p{L}.*\p{L}/u.test(clean)) {
    return {
      valid: false,
      clean,
      error:
        'Full name must be 2–80 characters using letters, spaces, periods, hyphens, or apostrophes only.',
    };
  }
  if (/(.)\1{2,}/iu.test(clean.replace(/\s+/g, ''))) {
    return {
      valid: false,
      clean,
      error: 'Placeholder or repeated-character names are not allowed.',
    };
  }
  const words = clean
    .toLowerCase()
    .split(/[\s.'-]+/)
    .filter(Boolean);
  if (
    words.length === 0 ||
    words.every((w) => BLOCKED_FAKE_NAMES.has(w)) ||
    (BLOCKED_FAKE_NAMES.has(words[0]) && words.length <= 2)
  ) {
    return {
      valid: false,
      clean,
      error: 'Please enter your real name — fake or placeholder names are not allowed.',
    };
  }
  return { valid: true, clean };
}

export function validateRealEmail(raw: string): { valid: boolean; clean: string; error?: string } {
  const clean = raw.trim().toLowerCase();
  if (
    clean.includes('..') ||
    !/^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,24}$/.test(
      clean
    )
  ) {
    return {
      valid: false,
      clean,
      error: 'Enter a valid exact email address (for example, jane@company.com).',
    };
  }

  const [localPart, domain] = clean.split('@');
  if (BLOCKED_FAKE_LOCAL_PARTS.has(localPart)) {
    return {
      valid: false,
      clean,
      error: 'Placeholder or fake email usernames are not allowed.',
    };
  }
  if (DISPOSABLE_OR_FAKE_DOMAINS.has(domain)) {
    return {
      valid: false,
      clean,
      error: 'Disposable or placeholder email domains are not allowed.',
    };
  }
  return { valid: true, clean };
}
