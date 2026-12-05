import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

interface AuthShowcaseProps {
  mode: 'login' | 'register';
  title: string;
  subtitle: string;
  children: ReactNode;
}

export function AuthShowcase({ mode, title, subtitle, children }: AuthShowcaseProps) {
  return (
    <div className="auth-stage">
      <div className="auth-split">
        <aside className="auth-showcase" aria-label="TrustVault Security Overview">
          <div className="showcase-brand-block">
            <div className="showcase-pill">TrustVault · Enterprise Governance</div>
            <div className="showcase-hero-visual">
              <img
                src="/trustvault-model.jpg"
                alt="TrustVault Zero-Trust Security Model"
                className="trustvault-model-img"
              />
              <div>
                <h2 className="showcase-headline">
                  Secure document sharing with provable access control.
                </h2>
                <p className="showcase-lead">
                  Strict server-side permissions, instant revocation, and an immutable record of every
                  access.
                </p>
              </div>
            </div>
          </div>

          <ul className="showcase-features">
            <li className="showcase-feature">
              <span className="feature-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none">
                  <rect
                    x="5"
                    y="11"
                    width="14"
                    height="10"
                    rx="2"
                    stroke="currentColor"
                    strokeWidth="2"
                  />
                  <path
                    d="M8 11V7a4 4 0 0 1 8 0v4"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
              </span>
              <div>
                <strong>Private by default</strong>
                <p>
                  Uploaded documents stay isolated behind UUIDv4 IDs and server-verified permissions.
                </p>
              </div>
            </li>

            <li className="showcase-feature">
              <span className="feature-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none">
                  <path
                    d="M12 2.5L4.5 5.5V11.5C4.5 16.6 7.7 21 12 22.5C16.3 21 19.5 16.6 19.5 11.5V5.5L12 2.5Z"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M9 12l2 2 4-4"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
              <div>
                <strong>Instant revocation &amp; scoped access</strong>
                <p>
                  Enforce view-only vs. download on the server and cut off revoked links immediately.
                </p>
              </div>
            </li>

            <li className="showcase-feature">
              <span className="feature-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none">
                  <path
                    d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"
                    stroke="currentColor"
                    strokeWidth="2"
                  />
                  <rect
                    x="9"
                    y="3"
                    width="6"
                    height="4"
                    rx="1"
                    stroke="currentColor"
                    strokeWidth="2"
                  />
                  <path
                    d="M9 12h6M9 16h4"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
              </span>
              <div>
                <strong>Tamper-evident audit ledger</strong>
                <p>
                  Every login, share, view, download, and revoke is locked by a PostgreSQL trigger and
                  SHA-256 chain.
                </p>
              </div>
            </li>
          </ul>

          <div className="showcase-footer-bar">
            <span className="spec-dot" aria-hidden="true" />
            <span>scrypt Hashing &middot; HttpOnly Sessions &middot; Append-Only Audit</span>
          </div>
        </aside>

        <section className="auth-panel">
          <div className="auth-mode-switch" role="navigation" aria-label="Authentication mode">
            <Link
              to="/login"
              className={`auth-mode-link ${mode === 'login' ? 'is-active' : ''}`}
            >
              Sign In
            </Link>
            <Link
              to="/register"
              className={`auth-mode-link ${mode === 'register' ? 'is-active' : ''}`}
            >
              Create Account
            </Link>
          </div>

          <div className="auth-panel-header">
            <h1>{title}</h1>
            <p className="muted">{subtitle}</p>
          </div>

          <div className="auth-panel-body" key={mode}>
            {children}
          </div>

          <div className="auth-security-note">
            Protected by server-side session cookies &middot; New accounts receive standard{' '}
            <code>user</code> privileges
          </div>
        </section>
      </div>
    </div>
  );
}
