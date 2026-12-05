import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { ProfileModal } from './ProfileModal';
import { UserAvatar } from './UserAvatar';

export function Navbar() {
  const { user, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const [profileOpen, setProfileOpen] = useState(false);

  async function handleLogout() {
    await logout();
    navigate('/login');
  }

  return (
    <>
      <header className="navbar">
        <div className="navbar-inner">
          <Link to="/" className="brand">
            <span className="brand-mark" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none">
                <path
                  d="M12 2.5L4.5 5.5V11.5C4.5 16.6 7.7 21 12 22.5C16.3 21 19.5 16.6 19.5 11.5V5.5L12 2.5Z"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinejoin="round"
                />
                <circle cx="12" cy="11.5" r="2.5" stroke="currentColor" strokeWidth="1.8" />
              </svg>
            </span>
            <span className="brand-text">
              VaultNexa <small className="brand-sub">TrustVault Security</small>
            </span>
          </Link>

          <div className="nav-right-group">
            <button
              type="button"
              className="theme-toggle-btn"
              onClick={toggleTheme}
              aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
              title={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
            >
              {theme === 'light' ? (
                <>
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" aria-hidden="true">
                    <path
                      d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"
                      stroke="currentColor"
                      strokeWidth="1.9"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <span>Dark</span>
                </>
              ) : (
                <>
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" aria-hidden="true">
                    <circle cx="12" cy="12" r="4" stroke="currentColor" strokeWidth="1.9" />
                    <path
                      d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4m11.4-11.4 1.4-1.4"
                      stroke="currentColor"
                      strokeWidth="1.9"
                      strokeLinecap="round"
                    />
                  </svg>
                  <span>Light</span>
                </>
              )}
            </button>

            {user ? (
              <nav className="nav-links" aria-label="Main navigation">
                <Link
                  to="/"
                  className={`nav-link ${location.pathname === '/' ? 'is-active' : ''}`}
                >
                  My Documents
                </Link>
                <Link
                  to="/audit"
                  className={`nav-link ${location.pathname === '/audit' ? 'is-active' : ''}`}
                >
                  Audit Trail
                </Link>
                {user.role === 'admin' && (
                  <Link
                    to="/admin/audit"
                    className={`nav-link ${location.pathname === '/admin/audit' ? 'is-active' : ''}`}
                  >
                    Global Audit
                  </Link>
                )}
                <button
                  type="button"
                  className="user-pill user-pill-btn"
                  onClick={() => setProfileOpen(true)}
                  title="Open profile & avatar settings"
                >
                  <UserAvatar
                    userId={user.id}
                    name={user.name}
                    size="sm"
                    preferImage={Boolean(user.hasAvatar)}
                  />
                  <span className="user-name">{user.name}</span>
                  <span className={`badge badge-${user.role}`}>{user.role}</span>
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={handleLogout}>
                  Log out
                </button>
              </nav>
            ) : (
              <div className="nav-guest-badge">
                <span className="spec-dot" aria-hidden="true" />
                <span>Server-Side Access Control</span>
              </div>
            )}
          </div>
        </div>
      </header>

      {profileOpen && <ProfileModal onClose={() => setProfileOpen(false)} />}
    </>
  );
}
