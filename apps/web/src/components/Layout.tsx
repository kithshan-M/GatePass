import { Link, Outlet, useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { VerifyEmailBanner } from './VerifyEmailBanner';

export function Layout() {
  const { state, logout } = useAuth();
  const navigate = useNavigate();

  return (
    <>
      <header className="topbar">
        <Link to="/" className="brand">
          GatePass
        </Link>
        <nav>
          <Link to="/events">Events</Link>
          {state.status === 'authenticated' ? (
            <>
              <Link to="/tickets">My tickets</Link>
              <Link to="/orgs">Organizations</Link>
              <Link
                to="/account"
                className="muted"
                aria-label={`Your account (${state.user.name})`}
              >
                {state.user.name}
              </Link>
              <button
                type="button"
                className="link-button"
                onClick={async () => {
                  await logout();
                  navigate('/login');
                }}
              >
                Sign out
              </button>
            </>
          ) : state.status === 'anonymous' ? (
            <>
              <Link to="/login">Sign in</Link>
              <Link to="/register" className="button button--small">
                Create account
              </Link>
            </>
          ) : null}
        </nav>
      </header>
      <main className="shell">
        <VerifyEmailBanner />
        <Outlet />
      </main>
    </>
  );
}
