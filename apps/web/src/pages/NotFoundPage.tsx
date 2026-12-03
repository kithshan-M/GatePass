import { Link } from 'react-router';
import { useT } from '../i18n';

export function NotFoundPage() {
  const { t } = useT();
  return (
    <section>
      <h1>{t('notFound.title')}</h1>
      <Link to="/">{t('notFound.home')}</Link>
    </section>
  );
}
