import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApiError, api } from '../api/client';
import { ROLES, type Member, type Org, type Role } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { Field } from '../components/Field';
import { OrgNav } from '../components/OrgNav';
import { useFormError } from '../components/useFormError';

const isManager = (role: Role) => role === 'owner' || role === 'admin';

type OrgData =
  { org: Org; role: Role; restrictedFrom?: Role; members: Member[] } | { error: string };

async function fetchOrgData(orgId: string): Promise<OrgData> {
  try {
    const { org, role, restrictedFrom } = await api<{
      org: Org;
      role: Role;
      restrictedFrom?: Role;
    }>(`/orgs/${orgId}`);
    const members = isManager(role)
      ? (await api<{ members: Member[] }>(`/orgs/${orgId}/members`)).members
      : [];
    return { org, role, restrictedFrom, members };
  } catch (err) {
    return { error: err instanceof ApiError ? err.message : 'Could not load this organization.' };
  }
}

export function OrgPage() {
  const { orgId = '' } = useParams();
  const { state, reload: reloadMe } = useAuth();
  const navigate = useNavigate();
  const me = state.status === 'authenticated' ? state.user : null;

  const [org, setOrg] = useState<Org | null>(null);
  const [role, setRole] = useState<Role | null>(null);
  const [restrictedFrom, setRestrictedFrom] = useState<Role | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const apply = useCallback((result: OrgData) => {
    if ('error' in result) {
      setLoadError(result.error);
      return;
    }
    setLoadError(null);
    setOrg(result.org);
    setRole(result.role);
    setRestrictedFrom(result.restrictedFrom ?? null);
    setMembers(result.members);
  }, []);

  const load = useCallback(async () => apply(await fetchOrgData(orgId)), [apply, orgId]);

  useEffect(() => {
    let cancelled = false;
    void fetchOrgData(orgId).then((result) => {
      if (!cancelled) apply(result);
    });
    return () => {
      cancelled = true;
    };
  }, [apply, orgId]);

  async function run(action: () => Promise<unknown>) {
    setActionError(null);
    try {
      await action();
      await load();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Something went wrong.');
    }
  }

  if (loadError)
    return (
      <p className="alert" role="alert">
        {loadError}
      </p>
    );
  if (!org || !role || !me) return <p className="muted">Loading…</p>;

  const canChangeRole = (target: Member) =>
    isManager(role) && (role === 'owner' || target.role !== 'owner');
  const canRemove = (target: Member) =>
    target.user.id !== me.id && isManager(role) && (role === 'owner' || target.role !== 'owner');

  async function leave() {
    if (!window.confirm(`Leave ${org!.name}?`)) return;
    setActionError(null);
    try {
      await api(`/orgs/${orgId}/members/${me!.id}`, { method: 'DELETE' });
      await reloadMe();
      navigate('/orgs');
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Something went wrong.');
    }
  }

  return (
    <>
      <div className="page-header">
        <div>
          <h1>{org.name}</h1>
          <p className="muted">
            /{org.slug} · your role: <span className={`badge badge--${role}`}>{role}</span>
          </p>
        </div>
        <button type="button" className="button button--ghost" onClick={leave}>
          Leave organization
        </button>
      </div>

      <OrgNav orgId={orgId} orgName={org.name} role={role} />

      {actionError && (
        <p className="alert" role="alert">
          {actionError}
        </p>
      )}

      {restrictedFrom && (
        <div className="notice" role="status">
          <p>
            <strong>{org.name} requires two-step sign-in for owners and admins.</strong> Until you
            turn it on, you can only do what staff can (such as checking people in).
          </p>
          <p>
            <Link to="/account" className="button button--small">
              Turn on two-step sign-in
            </Link>
          </p>
        </div>
      )}

      {isManager(role) ? (
        <>
          <RenameOrg
            org={org}
            onSaved={async (updated) => {
              setOrg(updated);
              await reloadMe();
            }}
          />

          <section className="card">
            <h2>Members</h2>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Email</th>
                  <th scope="col">Role</th>
                  <th scope="col">Two-step sign-in</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {members.map((member) => (
                  <tr key={member.user.id}>
                    <td>
                      {member.user.name}
                      {member.user.id === me.id && <span className="muted"> (you)</span>}
                    </td>
                    <td>{member.user.email}</td>
                    <td>
                      <select
                        aria-label={`Role for ${member.user.name}`}
                        value={member.role}
                        disabled={!canChangeRole(member)}
                        onChange={(e) =>
                          run(() =>
                            api(`/orgs/${orgId}/members/${member.user.id}`, {
                              method: 'PATCH',
                              body: { role: e.target.value },
                            }),
                          )
                        }
                      >
                        {ROLES.filter(
                          (r) => role === 'owner' || r !== 'owner' || member.role === 'owner',
                        ).map((r) => (
                          <option key={r} value={r}>
                            {r}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      {member.twoFactor ? (
                        <span className="badge badge--ok">On</span>
                      ) : (
                        <span
                          className={`badge${org.requireTwoFactor && member.role !== 'staff' ? ' badge--warn' : ''}`}
                        >
                          Off
                        </span>
                      )}
                    </td>
                    <td className="actions">
                      {canRemove(member) && (
                        <button
                          type="button"
                          className="link-button danger"
                          onClick={() => {
                            if (window.confirm(`Remove ${member.user.name}?`)) {
                              void run(() =>
                                api(`/orgs/${orgId}/members/${member.user.id}`, {
                                  method: 'DELETE',
                                }),
                              );
                            }
                          }}
                        >
                          Remove
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <AddMember orgId={orgId} actorRole={role} onAdded={load} />
          </section>

          {role === 'owner' && (
            <TwoFactorRule
              org={org}
              ownerHasTwoFactor={Boolean(me.twoFactorEnabled)}
              onSaved={(updated) => setOrg(updated)}
            />
          )}
        </>
      ) : restrictedFrom ? null : (
        <p className="muted">You are staff here. Event check-in tools will appear on this page.</p>
      )}
    </>
  );
}

/** Owners only: require two-step sign-in from every owner and admin. */
function TwoFactorRule({
  org,
  ownerHasTwoFactor,
  onSaved,
}: {
  org: Org;
  ownerHasTwoFactor: boolean;
  onSaved: (org: Org) => void;
}) {
  const [saving, setSaving] = useState(false);
  const formError = useFormError();
  const on = Boolean(org.requireTwoFactor);

  async function toggle(next: boolean) {
    setSaving(true);
    formError.clear();
    try {
      const res = await api<{ org: Org }>(`/orgs/${org.id}`, {
        method: 'PATCH',
        body: { requireTwoFactor: next },
      });
      onSaved(res.org);
    } catch (err) {
      formError.setError(err);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card" aria-labelledby="security-heading">
      <h2 id="security-heading">Security</h2>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={on}
          disabled={saving || (!on && !ownerHasTwoFactor)}
          onChange={(e) => void toggle(e.target.checked)}
        />{' '}
        Require two-step sign-in for owners and admins
      </label>
      <p className="hint">
        Owners and admins without it can only do what staff can until they turn it on. Staff are not
        affected.
      </p>
      {!on && !ownerHasTwoFactor && (
        <p className="muted small">
          <Link to="/account">Turn on two-step sign-in for your own account</Link> first.
        </p>
      )}
      {(formError.message || formError.field('requireTwoFactor')) && (
        <p className="alert" role="alert">
          {formError.message ?? formError.field('requireTwoFactor')}
        </p>
      )}
    </section>
  );
}

function RenameOrg({ org, onSaved }: { org: Org; onSaved: (org: Org) => Promise<void> }) {
  const [name, setName] = useState(org.name);
  const [saved, setSaved] = useState(false);
  const formError = useFormError();

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    formError.clear();
    setSaved(false);
    try {
      const res = await api<{ org: Org }>(`/orgs/${org.id}`, { method: 'PATCH', body: { name } });
      await onSaved(res.org);
      setSaved(true);
    } catch (err) {
      formError.setError(err);
    }
  }

  return (
    <section className="card">
      <h2>Settings</h2>
      <form onSubmit={onSubmit} className="inline-form" noValidate>
        <Field
          label="Organization name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={formError.field('name')}
        />
        <button type="submit" className="button" disabled={name.trim() === org.name}>
          Save
        </button>
      </form>
      {saved && (
        <p className="success" role="status">
          Saved.
        </p>
      )}
      {formError.message && (
        <p className="alert" role="alert">
          {formError.message}
        </p>
      )}
    </section>
  );
}

function AddMember({
  orgId,
  actorRole,
  onAdded,
}: {
  orgId: string;
  actorRole: Role;
  onAdded: () => Promise<void>;
}) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('staff');
  const formError = useFormError();

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    formError.clear();
    try {
      await api(`/orgs/${orgId}/members`, { method: 'POST', body: { email, role } });
      setEmail('');
      await onAdded();
    } catch (err) {
      formError.setError(err);
    }
  }

  return (
    <form onSubmit={onSubmit} className="inline-form add-member" noValidate>
      <Field
        label="Add a member by email"
        type="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        error={formError.field('email')}
        placeholder="They need a GatePass account"
      />
      <div className="field">
        <label htmlFor="new-member-role">Role</label>
        <select id="new-member-role" value={role} onChange={(e) => setRole(e.target.value as Role)}>
          {ROLES.filter((r) => actorRole === 'owner' || r !== 'owner').map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
      </div>
      <button type="submit" className="button">
        Add
      </button>
      {formError.message && (
        <p className="alert" role="alert">
          {formError.message}
        </p>
      )}
    </form>
  );
}
