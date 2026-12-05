import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

export function Navbar() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  async function handleLogout() {
    await logout();
    navigate('/login');
  }

  return (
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
            VaultNexa <small className="brand-sub">Secure Document Vault</small>
          </span>
        </Link>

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
            <div className="user-pill">
              <span className="user-name">{user.name}</span>
              <span className={`badge badge-${user.role}`}>{user.role}</span>
            </div>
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
    </header>
  );
}
