import { Link, Outlet, useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { LanguagePicker, useT } from '../i18n';
import { DemoBanner } from './DemoBanner';
import { VerifyEmailBanner } from './VerifyEmailBanner';

export function Layout() {
  const { state, logout } = useAuth();
  const { t } = useT();
  const navigate = useNavigate();

  return (
    <>
      <DemoBanner />
      <header className="topbar">
        <Link to="/" className="brand">
          GatePass
        </Link>
        <nav>
          <Link to="/events">{t('nav.events')}</Link>
          {state.status === 'authenticated' ? (
            <>
              <Link to="/tickets">{t('nav.myTickets')}</Link>
              <Link to="/orgs">{t('nav.orgs')}</Link>
              {state.platformAdmin && <Link to="/admin/payouts">Admin</Link>}
              <Link
                to="/account"
                className="muted"
                aria-label={t('nav.account', { name: state.user.name })}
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
                {t('nav.signOut')}
              </button>
            </>
          ) : state.status === 'anonymous' ? (
            <>
              <Link to="/login">{t('nav.signIn')}</Link>
              <Link to="/register" className="button button--small">
                {t('nav.createAccount')}
              </Link>
            </>
          ) : null}
          <LanguagePicker />
        </nav>
      </header>
      <main className="shell">
        <VerifyEmailBanner />
        <Outlet />
      </main>
    </>
  );
}
