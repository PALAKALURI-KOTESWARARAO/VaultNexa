import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import { AuthShowcase } from '../components/AuthShowcase';

export function ResetPasswordPage() {
  const [searchParams] = useSearchParams();
  const initialToken = searchParams.get('token') ?? '';

  const [token, setToken] = useState(initialToken);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (
      password.length < 8 ||
      !/[a-z]/.test(password) ||
      !/[A-Z]/.test(password) ||
      !/[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]/.test(password)
    ) {
      setError(
        'Password must be at least 8 characters and include uppercase, lowercase, and a number or symbol.'
      );
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.resetPassword({ token, password });
      setSuccessMsg(res.message);
      setPassword('');
      setConfirmPassword('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to reset password');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthShowcase
      mode="login"
      title="Choose a new password"
      subtitle="Completing a reset immediately invalidates all prior sessions across your account."
    >
      {error && <div className="alert alert-error">{error}</div>}
      {successMsg && (
        <div className="alert alert-success">
          {successMsg}{' '}
          <Link to="/login" className="doc-link">
            Sign in now &rarr;
          </Link>
        </div>
      )}

      {!successMsg && (
        <form onSubmit={handleSubmit} className="form">
          {!initialToken && (
            <label className="field">
              <span>Reset Token</span>
              <input
                type="text"
                required
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="Paste your reset token"
              />
            </label>
          )}

          <label className="field">
            <span>New Password (min 8 characters)</span>
            <div className="password-input-wrap">
              <input
                type={showPassword ? 'text' : 'password'}
                required
                minLength={8}
                maxLength={128}
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter a strong password"
              />
              <button
                type="button"
                className="password-toggle-icon"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? 'Hide' : 'Show'}
              </button>
            </div>
          </label>

          <label className="field">
            <span>Confirm New Password</span>
            <input
              type={showPassword ? 'text' : 'password'}
              required
              minLength={8}
              maxLength={128}
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Re-enter your new password"
            />
          </label>

          <button type="submit" className="btn btn-primary btn-lg" disabled={submitting}>
            {submitting ? 'Updating password…' : 'Update Password'}
          </button>
        </form>
      )}

      <p className="auth-footer">
        <Link to="/login">&larr; Back to Sign In</Link>
      </p>
    </AuthShowcase>
  );
}
