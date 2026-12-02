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
      <h1>Your organizations</h1>
      {state.memberships.length === 0 ? (
        <p className="muted">
          You are not part of any organization yet. Create one to start selling tickets.
        </p>
      ) : (
        <ul className="list">
          {state.memberships.map(({ org, role }) => (
            <li key={org.id}>
              <Link to={`/orgs/${org.id}`}>{org.name}</Link>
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
