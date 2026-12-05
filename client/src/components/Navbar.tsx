import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

export function Navbar() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  async function handleLogout() {
    await logout();
    navigate('/login');
  }

  return (
    <header className="navbar">
      <div className="navbar-inner">
        <Link to="/" className="brand">
          <span className="brand-mark">VN</span>
          <span>
            VaultNexa <small className="brand-sub">Zero-Trust Document Vault</small>
          </span>
        </Link>

        {user && (
          <nav className="nav-links">
            <Link to="/" className="nav-link">
              My Documents
            </Link>
            {user.role === 'admin' && (
              <Link to="/admin/audit" className="nav-link">
                Global Audit Trail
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
        )}
      </div>
    </header>
  );
}
