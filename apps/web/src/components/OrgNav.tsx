import type { ReactNode } from 'react';
import { NavLink } from 'react-router';
import type { Role } from '../api/types';

const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('') || '?';

/**
 * The top of every organization page: who the organization is, your role in
 * it, and the tabs between its sections. Renders the page's h1 (the org name).
 */
export function OrgNav({
  orgId,
  orgName,
  role,
  subtitle,
  actions,
}: {
  orgId: string;
  orgName: string;
  role?: Role;
  /** Extra text under the name, e.g. the org's address on GatePass. */
  subtitle?: ReactNode;
  /** Buttons on the right of the header. */
  actions?: ReactNode;
}) {
  return (
    <header className="org-header">
      <div className="org-identity">
        <span className="org-avatar" aria-hidden="true">
          {initials(orgName)}
        </span>
        <div className="org-identity-text">
          <h1>{orgName}</h1>
          <p className="muted">
            {subtitle}
            {subtitle && role && ' · '}
            {role && (
              <>
                your role: <span className={`badge badge--${role}`}>{role}</span>
              </>
            )}
          </p>
        </div>
        {actions && <div className="org-actions">{actions}</div>}
      </div>
      <nav className="org-nav" aria-label={orgName}>
        <NavLink to={`/orgs/${orgId}`} end>
          Overview
        </NavLink>
        <NavLink to={`/orgs/${orgId}/events`}>Events</NavLink>
        <NavLink to={`/orgs/${orgId}/venues`}>Venues</NavLink>
        {/* Money and attendee data: admins and owners only (the API enforces it too). */}
        {(role === 'owner' || role === 'admin') && (
          <>
            <NavLink to={`/orgs/${orgId}/reports`}>Reports</NavLink>
            <NavLink to={`/orgs/${orgId}/promo-codes`}>Promo codes</NavLink>
            <NavLink to={`/orgs/${orgId}/payouts`}>Payouts</NavLink>
            <NavLink to={`/orgs/${orgId}/audit`}>Audit log</NavLink>
          </>
        )}
      </nav>
    </header>
  );
}
