import { NavLink } from 'react-router';
import type { Role } from '../api/types';

export function OrgNav({ orgId, orgName, role }: { orgId: string; orgName: string; role?: Role }) {
  return (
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
  );
}
