import { Link } from 'react-router';
import { useAuth } from '../auth/AuthContext';

export function HomePage() {
  const { state } = useAuth();
  const signedIn = state.status === 'authenticated';
  return (
    <section className="hero">
      <h1>Sell out your next event.</h1>
      <p className="muted">
        Seat maps, real-time booking, secure payments and QR check-in for organizers of any size.
      </p>
      <div className="hero-actions">
        <Link to="/events" className="button">
          Browse events
        </Link>
        <Link to={signedIn ? '/orgs' : '/register'} className="button button--ghost">
          {signedIn ? 'Go to your organizations' : 'Start selling tickets'}
        </Link>
      </div>
    </section>
  );
}
