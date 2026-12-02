import { NavLink } from 'react-router';

export function OrgNav({ orgId, orgName }: { orgId: string; orgName: string }) {
  return (
    <nav className="org-nav" aria-label={orgName}>
      <NavLink to={`/orgs/${orgId}`} end>
        Overview
      </NavLink>
      <NavLink to={`/orgs/${orgId}/events`}>Events</NavLink>
      <NavLink to={`/orgs/${orgId}/venues`}>Venues</NavLink>
    </nav>
  );
}
