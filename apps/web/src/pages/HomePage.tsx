import { Link, Navigate } from 'react-router';
import { useAuth } from '../auth/AuthContext';

export function HomePage() {
  const { state } = useAuth();
  if (state.status === 'authenticated') return <Navigate to="/orgs" replace />;
  return (
    <section className="hero">
      <h1>Sell out your next event.</h1>
      <p className="muted">
        Seat maps, real-time booking, secure payments and QR check-in for organizers of any size.
      </p>
      <Link to="/register" className="button">
        Get started
      </Link>
    </section>
  );
}
