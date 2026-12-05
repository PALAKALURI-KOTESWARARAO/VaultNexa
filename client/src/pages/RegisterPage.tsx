import { useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import { AuthShowcase } from '../components/AuthShowcase';
import { useAuth } from '../context/AuthContext';

interface PasswordStrength {
  score: number;
  label: string;
  tone: 'weak' | 'fair' | 'strong';
  checks: {
    length: boolean;
    mixedCase: boolean;
    numberOrSymbol: boolean;
  };
}

function evaluatePassword(pw: string): PasswordStrength {
  const checks = {
    length: pw.length >= 8,
    mixedCase: /[a-z]/.test(pw) && /[A-Z]/.test(pw),
    numberOrSymbol: /[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/.test(pw),
  };

  let score = 0;
  if (checks.length) score += 1;
  if (checks.mixedCase) score += 1;
  if (checks.numberOrSymbol) score += 1;
  if (pw.length >= 12) score += 1;

  if (score <= 1) return { score, label: 'Weak', tone: 'weak', checks };
  if (score <= 2) return { score, label: 'Fair', tone: 'fair', checks };
  return { score, label: 'Strong', tone: 'strong', checks };
}

export function RegisterPage() {
  const { setUser } = useAuth();
  const navigate = useNavigate();

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const strength = useMemo(() => evaluatePassword(password), [password]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    const cleanName = name.trim().replace(/\s+/g, ' ');
    if (!/^[\p{L} .'-]{2,80}$/u.test(cleanName) || !/\p{L}.*\p{L}/u.test(cleanName)) {
      setError(
        'Full name must be 2–80 characters using letters, spaces, periods, hyphens, or apostrophes only.'
      );
      return;
    }

    const cleanEmail = email.trim().toLowerCase();
    if (
      cleanEmail.includes('..') ||
      !/^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,24}$/.test(
        cleanEmail
      )
    ) {
      setError('Enter a valid exact email address (for example, jane@company.com).');
      return;
    }

    if (!strength.checks.length || !strength.checks.mixedCase || !strength.checks.numberOrSymbol) {
      setError(
        'Password must be at least 8 characters and include uppercase, lowercase, and a number or symbol.'
      );
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.register({ name: cleanName, email: cleanEmail, password });
      setUser(res.user);
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to create account');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthShowcase
      mode="register"
      title="Create your workspace account"
      subtitle="Get started in seconds with private-by-default document storage and sharing."
    >
      {error && <div className="alert alert-error">{error}</div>}

      <form onSubmit={handleSubmit} className="form">
        <label className="field">
          <span>Full Name</span>
          <input
            type="text"
            required
            minLength={2}
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Jane Doe"
          />
          <small className="muted small">
            Exact full name (letters, spaces, hyphens, apostrophes, or periods)
          </small>
        </label>

        <label className="field">
          <span>Exact Email Address</span>
          <input
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="jane@company.com"
          />
        </label>

        <label className="field">
          <span>Password</span>
          <div className="password-input-wrap">
            <input
              type={showPassword ? 'text' : 'password'}
              required
              minLength={8}
              maxLength={128}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimum 8 characters"
            />
            <button
              type="button"
              className="password-toggle-icon"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              title={showPassword ? 'Hide password' : 'Show password'}
            >
              {showPassword ? (
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" aria-hidden="true">
                  <path
                    d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.1A10.4 10.4 0 0 1 12 5c5 0 9.3 3.1 11 7-1 2.2-2.6 4.1-4.6 5.4M6.6 6.6C4.6 7.9 3 9.8 2 12c1.7 3.9 6 7 10 7 1.6 0 3.1-.4 4.5-1"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" aria-hidden="true">
                  <path
                    d="M2 12s3.8-7 10-7 10 7 10 7-3.8 7-10 7-10-7-10-7Z"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinejoin="round"
                  />
                  <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.8" />
                </svg>
              )}
            </button>
          </div>
        </label>

        {password.length > 0 && (
          <div className="strength-box" aria-live="polite">
            <div className="strength-header">
              <span className="small muted">Password strength</span>
              <span className={`strength-label strength-${strength.tone}`}>
                {strength.label}
              </span>
            </div>
            <div className="strength-bars">
              {[1, 2, 3, 4].map((step) => (
                <span
                  key={step}
                  className={`strength-bar ${
                    strength.score >= step ? `is-filled strength-bg-${strength.tone}` : ''
                  }`}
                />
              ))}
            </div>
            <ul className="strength-checklist">
              <li className={strength.checks.length ? 'is-met' : ''}>
                8+ characters (required)
              </li>
              <li className={strength.checks.mixedCase ? 'is-met' : ''}>
                Upper &amp; lowercase
              </li>
              <li className={strength.checks.numberOrSymbol ? 'is-met' : ''}>
                Number or symbol
              </li>
            </ul>
          </div>
        )}

        <button type="submit" className="btn btn-primary btn-lg" disabled={submitting}>
          {submitting ? 'Creating account…' : 'Create Account'}
        </button>
      </form>

      <p className="auth-footer">
        Already have an account? <Link to="/login">Sign in</Link>
      </p>
    </AuthShowcase>
  );
}
