import { useEffect } from 'react';
import { Link, useLocation } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { useT } from '../i18n';

export function HomePage() {
  const { state, reload } = useAuth();
  const { t } = useT();
  const deleted = (useLocation().state as { accountDeleted?: boolean } | null)?.accountDeleted;
  const signedIn = state.status === 'authenticated';
  // Arrived from deleting the account: the session is gone, so catch up.
  useEffect(() => {
    if (deleted && signedIn) void reload().catch(() => undefined);
  }, [deleted, signedIn, reload]);
  return (
    <>
      {deleted && (
        <p className="success-panel" role="status">
          {t('home.deleted')}
        </p>
      )}
      <section className="hero">
        <h1>{t('home.title')}</h1>
        <p className="muted">{t('home.lead')}</p>
        <div className="hero-actions">
          <Link to="/events" className="button">
            {t('common.browseEvents')}
          </Link>
          <Link to={signedIn ? '/orgs' : '/register'} className="button button--ghost">
            {signedIn ? t('home.goToOrgs') : t('home.startSelling')}
          </Link>
        </div>
      </section>
    </>
  );
}
