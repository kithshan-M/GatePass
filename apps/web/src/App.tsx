import { useEffect, useState } from 'react';

type ApiStatus = 'checking' | 'online' | 'offline';

export function App() {
  const [status, setStatus] = useState<ApiStatus>('checking');

  useEffect(() => {
    const controller = new AbortController();
    fetch('/health/ready', { signal: controller.signal })
      .then((res) => setStatus(res.ok ? 'online' : 'offline'))
      .catch((err: unknown) => {
        if (!(err instanceof DOMException && err.name === 'AbortError')) setStatus('offline');
      });
    return () => controller.abort();
  }, []);

  return (
    <main className="shell">
      <h1>GatePass</h1>
      <p>Event ticketing, real-time seat booking and QR check-in.</p>
      <p className={`status status--${status}`} role="status">
        API: {status}
      </p>
    </main>
  );
}
