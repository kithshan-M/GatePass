import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../api/client';
import type { Org, Role } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { Field } from '../components/Field';
import { useFormError } from '../components/useFormError';

export function OrgsPage() {
  const { state, reload } = useAuth();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const formError = useFormError();

  if (state.status !== 'authenticated') return null;

  async function onCreate(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    formError.clear();
    try {
      const { org } = await api<{ org: Org; role: Role }>('/orgs', {
        method: 'POST',
        body: { name },
      });
      await reload();
      navigate(`/orgs/${org.id}`);
    } catch (err) {
      formError.setError(err);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <div className="page-title">
        <h1>Your organizations</h1>
        <p className="muted">Each organization has its own events, venues, team and payouts.</p>
      </div>
      {state.memberships.length === 0 ? (
        <p className="muted">
          You are not part of any organization yet. Create one to start selling tickets.
        </p>
      ) : (
        <ul className="org-grid">
          {state.memberships.map(({ org, role }) => (
            <li key={org.id} className="org-card">
              <span className="org-avatar" aria-hidden="true">
                {org.name
                  .trim()
                  .split(/\s+/)
                  .slice(0, 2)
                  .map((w) => w[0]?.toUpperCase())
                  .join('')}
              </span>
              <div className="org-card-text">
                <Link to={`/orgs/${org.id}`}>{org.name}</Link>
                <span className="muted small">/{org.slug}</span>
              </div>
              <span className={`badge badge--${role}`}>{role}</span>
            </li>
          ))}
        </ul>
      )}

      <section className="card">
        <h2>New organization</h2>
        <form onSubmit={onCreate} className="inline-form" noValidate>
          <Field
            label="Name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            error={formError.field('name')}
            placeholder="e.g. Colombo Jazz Fest"
          />
          <button type="submit" className="button" disabled={submitting}>
            Create
          </button>
        </form>
        {formError.message && (
          <p className="alert" role="alert">
            {formError.message}
          </p>
        )}
      </section>
    </>
  );
}
