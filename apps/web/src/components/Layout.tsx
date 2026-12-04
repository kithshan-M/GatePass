import { Link, NavLink, Outlet, useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { LanguagePicker, useT } from '../i18n';
import { DemoBanner } from './DemoBanner';
import { VerifyEmailBanner } from './VerifyEmailBanner';

/** The logo: a ticket on the brand gradient. */
export function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M3 9a3 3 0 0 0 0 6v2a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2Z" />
        <path d="M14 5v2M14 11v2M14 17v2" />
      </svg>
    </span>
  );
}

const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');

export function Layout() {
  const { state, logout } = useAuth();
  const { t } = useT();
  const navigate = useNavigate();

  return (
    <>
      <DemoBanner />
      <header className="topbar">
        <Link to="/" className="brand">
          <BrandMark />
          GatePass
        </Link>
        <nav>
          <NavLink to="/events">{t('nav.events')}</NavLink>
          {state.status === 'authenticated' ? (
            <>
              <NavLink to="/tickets">{t('nav.myTickets')}</NavLink>
              <NavLink to="/orgs">{t('nav.orgs')}</NavLink>
              {state.platformAdmin && <NavLink to="/admin/payouts">Admin</NavLink>}
              <NavLink
                to="/account"
                className="account-chip"
                aria-label={t('nav.account', { name: state.user.name })}
              >
                <span className="avatar" aria-hidden="true">
                  {initials(state.user.name)}
                </span>
                {state.user.name}
              </NavLink>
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
              <NavLink to="/login">{t('nav.signIn')}</NavLink>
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
      <footer className="site-footer">
        <div className="site-footer-inner">
          <span className="brand">
            <BrandMark />
            GatePass
          </span>
          <p className="footer-tagline">{t('footer.tagline')}</p>
        </div>
      </footer>
    </>
  );
}
