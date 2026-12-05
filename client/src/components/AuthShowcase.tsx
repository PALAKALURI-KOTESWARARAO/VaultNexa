import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

interface AuthShowcaseProps {
  mode: 'login' | 'register';
  title: string;
  subtitle: string;
  children: ReactNode;
}

const SECURITY_PILLARS = [
  {
    id: 'g1',
    tag: 'G1 · Zero Trust',
    title: 'Private by Default',
    desc: 'Every uploaded file is sealed behind UUIDv4 IDs and PostgreSQL BYTEA storage—unreachable without server-verified ownership or an active share.',
  },
  {
    id: 'g2',
    tag: 'G2 · Instant Cut-off',
    title: 'Immediate Revocation',
    desc: 'Revoking access invalidates both document endpoints and previously issued share links in the same database transaction.',
  },
  {
    id: 'g3',
    tag: 'G3 · Scoped Access',
    title: 'View vs. Download',
    desc: 'View-only recipients get sandboxed inline previews with no-store headers; download routes enforce explicit permission on the server.',
  },
  {
    id: 'g5',
    tag: 'G5 · Tamper-Evident',
    title: 'Hash-Chained Audit',
    desc: 'Every login, share, view, download, and revoke is locked by a PostgreSQL BEFORE UPDATE/DELETE trigger and SHA-256 chain.',
  },
];

export function AuthShowcase({ mode, title, subtitle, children }: AuthShowcaseProps) {
  const [activePillar, setActivePillar] = useState(0);
  const current = SECURITY_PILLARS[activePillar];

  return (
    <div className="auth-stage">
      <div className="auth-split">
        <aside className="auth-showcase" aria-label="VaultNexa Security Architecture">
          <div className="auth-showcase-glow" aria-hidden="true" />

          <div className="showcase-top">
            <div className="vault-emblem">
              <svg
                viewBox="0 0 48 48"
                width="32"
                height="32"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M24 4L8 10.5V22.5C8 33.1 14.8 42.3 24 45C33.2 42.3 40 33.1 40 22.5V10.5L24 4Z"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinejoin="round"
                />
                <circle cx="24" cy="23" r="6" stroke="currentColor" strokeWidth="2.3" />
                <path
                  d="M24 26V31"
                  stroke="currentColor"
                  strokeWidth="2.3"
                  strokeLinecap="round"
                />
              </svg>
            </div>
            <div>
              <div className="showcase-kicker">VaultNexa Security Gateway</div>
              <h2 className="showcase-headline">
                Confidential sharing where access control cannot be faked.
              </h2>
            </div>
          </div>

          <div className="pillar-tabs" role="tablist" aria-label="Security Guarantees">
            {SECURITY_PILLARS.map((pillar, idx) => (
              <button
                key={pillar.id}
                type="button"
                role="tab"
                aria-selected={idx === activePillar}
                className={`pillar-tab ${idx === activePillar ? 'is-active' : ''}`}
                onClick={() => setActivePillar(idx)}
              >
                <span className="pillar-tag">{pillar.tag}</span>
                <span className="pillar-name">{pillar.title}</span>
              </button>
            ))}
          </div>

          <div className="pillar-detail" role="tabpanel">
            <div className="pillar-detail-badge">{current.tag}</div>
            <h3>{current.title}</h3>
            <p>{current.desc}</p>
          </div>

          <div className="crypto-specs">
            <div className="spec-chip">
              <span className="spec-dot" />
              scrypt Passwords
            </div>
            <div className="spec-chip">
              <span className="spec-dot" />
              256-bit HttpOnly Sessions
            </div>
            <div className="spec-chip">
              <span className="spec-dot" />
              Append-Only Ledger
            </div>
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
            Server-side sessions &middot; Self-registration provisions standard <code>user</code> access
          </div>
        </section>
      </div>
    </div>
  );
}
