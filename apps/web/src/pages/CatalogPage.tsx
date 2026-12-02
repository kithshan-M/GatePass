import { useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { ApiError, api } from '../api/client';
import { CATEGORIES, type CatalogResult } from '../api/types';
import { EventCard } from '../components/events';

type State =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; result: CatalogResult };

/** Public event listing. Search, filters and page live in the URL so results can be shared. */
export function CatalogPage() {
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
          message: err instanceof ApiError ? err.message : 'Could not load events.',
        }),
    );
    return () => {
      cancelled = true;
    };
  }, [query]);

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
      <h1>Upcoming events</h1>
      <form className="catalog-filters" role="search" onSubmit={onSearch}>
        <div className="field">
          <label htmlFor="catalog-q">Search</label>
          <input
            id="catalog-q"
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Artist, event or venue"
          />
        </div>
        <div className="field">
          <label htmlFor="catalog-city">City</label>
          <input
            id="catalog-city"
            value={city}
            onChange={(e) => setCity(e.target.value)}
            placeholder="Any city"
          />
        </div>
        <div className="field">
          <label htmlFor="catalog-category">Category</label>
          <select
            id="catalog-category"
            value={category}
            onChange={(e) => update({ category: e.target.value })}
          >
            <option value="">All categories</option>
            {Object.entries(CATEGORIES).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" className="button">
          Search
        </button>
      </form>

      {state.status === 'loading' && <p className="muted">Loading events…</p>}
      {state.status === 'error' && (
        <p className="alert" role="alert">
          {state.message}
        </p>
      )}
      {state.status === 'ready' && (
        <>
          <p className="muted small" aria-live="polite">
            {state.result.total === 0
              ? 'No events match.'
              : `${state.result.total.toLocaleString()} ${state.result.total === 1 ? 'event' : 'events'}`}
          </p>
          <div className="event-grid">
            {state.result.events.map((event) => (
              <EventCard key={event.id} event={event} />
            ))}
          </div>
          {state.result.totalPages > 1 && (
            <nav className="pagination" aria-label="Pages">
              <button
                type="button"
                className="button button--ghost button--small"
                disabled={state.result.page <= 1}
                onClick={() => update({ page: String(state.result.page - 1) })}
              >
                Previous
              </button>
              <span className="muted">
                Page {state.result.page} of {state.result.totalPages}
              </span>
              <button
                type="button"
                className="button button--ghost button--small"
                disabled={state.result.page >= state.result.totalPages}
                onClick={() => update({ page: String(state.result.page + 1) })}
              >
                Next
              </button>
            </nav>
          )}
        </>
      )}
    </>
  );
}
