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
    setSubmitting(true);
    try {
      const res = await api.register({ name, email, password });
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
      title="Provision your private vault"
      subtitle="Create your account to upload confidential documents, grant scoped access, and monitor audit trails."
    >
      {error && <div className="alert alert-error">{error}</div>}

      <form onSubmit={handleSubmit} className="form">
        <label className="field">
          <span>Full Name</span>
          <input
            type="text"
            required
            minLength={2}
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Jane Doe"
          />
        </label>

        <label className="field">
          <span>Work Email</span>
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
              className="password-toggle"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
            >
              {showPassword ? 'Hide' : 'Show'}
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
                Upper &amp; lowercase letters
              </li>
              <li className={strength.checks.numberOrSymbol ? 'is-met' : ''}>
                Number or symbol
              </li>
            </ul>
          </div>
        )}

        <button type="submit" className="btn btn-primary btn-lg" disabled={submitting}>
          {submitting ? 'Provisioning account…' : 'Create Secure Account'}
        </button>
      </form>

      <p className="auth-footer">
        Already registered? <Link to="/login">&larr; Sign in instead</Link>
      </p>
    </AuthShowcase>
  );
}
