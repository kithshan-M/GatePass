import { useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { ApiError, api } from '../api/client';
import { CATEGORIES, type CatalogResult, type Category } from '../api/types';
import { EventCard } from '../components/events';
import { useT } from '../i18n';

type State =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; result: CatalogResult };

/** Public event listing. Search, filters and page live in the URL so results can be shared. */
export function CatalogPage() {
  const { t, tn } = useT();
  const [params, setParams] = useSearchParams();
  const query = params.toString();
  const [state, setState] = useState<State>({ status: 'loading' });
  const [q, setQ] = useState(params.get('q') ?? '');
  const [city, setCity] = useState(params.get('city') ?? '');

  useEffect(() => {
    let cancelled = false;
    api<CatalogResult>(`/events${query ? `?${query}` : ''}`).then(
      (result) => !cancelled && setState({ status: 'ready', result }),
      (err: unknown) =>
        !cancelled &&
        setState({
          status: 'error',
          message: err instanceof ApiError ? err.message : t('catalog.error'),
        }),
    );
    return () => {
      cancelled = true;
    };
  }, [query, t]);

  function update(changes: Record<string, string>) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    if (!('page' in changes)) next.delete('page');
    setParams(next);
  }

  function onSearch(event: FormEvent) {
    event.preventDefault();
    update({ q: q.trim(), city: city.trim() });
  }

  const category = params.get('category') ?? '';

  return (
    <>
      <h1>{t('catalog.title')}</h1>
      <form className="catalog-filters" role="search" onSubmit={onSearch}>
        <div className="field">
          <label htmlFor="catalog-q">{t('catalog.search')}</label>
          <input
            id="catalog-q"
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t('catalog.searchPlaceholder')}
          />
        </div>
        <div className="field">
          <label htmlFor="catalog-city">{t('catalog.city')}</label>
          <input
            id="catalog-city"
            value={city}
            onChange={(e) => setCity(e.target.value)}
            placeholder={t('catalog.anyCity')}
          />
        </div>
        <div className="field">
          <label htmlFor="catalog-category">{t('catalog.category')}</label>
          <select
            id="catalog-category"
            value={category}
            onChange={(e) => update({ category: e.target.value })}
          >
            <option value="">{t('catalog.allCategories')}</option>
            {(Object.keys(CATEGORIES) as Category[]).map((value) => (
              <option key={value} value={value}>
                {t(`category.${value}`)}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" className="button">
          {t('catalog.search')}
        </button>
      </form>

      {state.status === 'loading' && <p className="muted">{t('catalog.loading')}</p>}
      {state.status === 'error' && (
        <p className="alert" role="alert">
          {state.message}
        </p>
      )}
      {state.status === 'ready' && (
        <>
          <p className="muted small" aria-live="polite">
            {state.result.total === 0 ? t('catalog.none') : tn('catalog.count', state.result.total)}
          </p>
          <div className="event-grid">
            {state.result.events.map((event) => (
              <EventCard key={event.id} event={event} />
            ))}
          </div>
          {state.result.totalPages > 1 && (
            <nav className="pagination" aria-label={t('catalog.pages')}>
              <button
                type="button"
                className="button button--ghost button--small"
                disabled={state.result.page <= 1}
                onClick={() => update({ page: String(state.result.page - 1) })}
              >
                {t('catalog.previous')}
              </button>
              <span className="muted">
                {t('catalog.pageOf', { page: state.result.page, pages: state.result.totalPages })}
              </span>
              <button
                type="button"
                className="button button--ghost button--small"
                disabled={state.result.page >= state.result.totalPages}
                onClick={() => update({ page: String(state.result.page + 1) })}
              >
                {t('catalog.next')}
              </button>
            </nav>
          )}
        </>
      )}
    </>
  );
}
