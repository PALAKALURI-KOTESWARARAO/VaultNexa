import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import { AuthShowcase } from '../components/AuthShowcase';

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [devResetPath, setDevResetPath] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setDevResetPath(null);
    setSubmitting(true);
    try {
      const res = await api.forgotPassword(email);
      setNotice(res.message);
      if (res.devResetPath) {
        setDevResetPath(res.devResetPath);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to process request');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthShowcase
      mode="login"
      title="Reset your password"
      subtitle="Enter your registered email address to request a single-use 15-minute reset link."
    >
      {error && <div className="alert alert-error">{error}</div>}
      {notice && <div className="alert alert-success">{notice}</div>}

      {devResetPath && (
        <div className="dev-reset-box">
          <div className="small">
            <strong>Local Dev Preview Link</strong> (hidden in production)
          </div>
          <Link to={devResetPath} className="btn btn-sm btn-secondary">
            Open Reset Password Page &rarr;
          </Link>
        </div>
      )}

      <form onSubmit={handleSubmit} className="form">
        <label className="field">
          <span>Work Email Address</span>
          <input
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@company.com"
          />
        </label>

        <button type="submit" className="btn btn-primary btn-lg" disabled={submitting}>
          {submitting ? 'Issuing reset link…' : 'Send Reset Link'}
        </button>
      </form>

      <p className="auth-footer">
        Remembered your password? <Link to="/login">&larr; Back to Sign In</Link>
      </p>
    </AuthShowcase>
  );
}
