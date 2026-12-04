import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { ApiError, api } from '../api/client';
import type { CheckInStats, OrgEvent, ScanEntry, ScanOutcome } from '../api/types';
import { canManage, useOrg } from '../api/useOrg';
import { Scanner } from '../checkin/Scanner';
import { useCheckInLive } from '../checkin/useCheckInLive';
import type { OfflineDecision } from '../checkin/offline';
import { useOfflineDoor } from '../checkin/useOfflineDoor';
import { formatTimeInZone } from '../lib/time';

/** Which colour, symbol and headline each scan result gets at the door. */
const LOOK: Record<
  ScanOutcome['result'],
  { tone: 'ok' | 'warn' | 'bad'; headline: string; icon: string }
> = {
  admitted: { tone: 'ok', headline: 'Admit', icon: '✓' },
  already_checked_in: { tone: 'warn', headline: 'Already checked in', icon: '!' },
  void: { tone: 'bad', headline: 'Void ticket', icon: '✕' },
  wrong_event: { tone: 'bad', headline: 'Wrong event', icon: '✕' },
  not_found: { tone: 'bad', headline: 'Not found', icon: '✕' },
  invalid: { tone: 'bad', headline: 'Not a valid ticket', icon: '✕' },
};

const RECENT_LABEL: Record<ScanEntry['result'], string> = {
  admitted: 'Admitted',
  already_checked_in: 'Repeat scan',
  void: 'Void',
  wrong_event: 'Wrong event',
  not_found: 'Not found',
  invalid: 'Invalid code',
  undone: 'Check-in undone',
};

/** Phones buzz on every result; a longer pattern for a rejection. */
function buzz(tone: 'ok' | 'warn' | 'bad') {
  navigator.vibrate?.(tone === 'ok' ? 80 : [120, 80, 120]);
}

export function CheckInPage() {
  const { orgId = '', eventId = '' } = useParams();
  const org = useOrg(orgId);
  const [event, setEvent] = useState<OrgEvent | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<ScanOutcome | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  /** The last result was decided on this device, without the server. */
  const [decidedOffline, setDecidedOffline] = useState(false);
  const live = useCheckInLive(orgId, eventId);
  const { applyLocal } = live;
  const offline = useOfflineDoor(orgId, eventId, (stats) => applyLocal({ stats }));
  const { scanOffline } = offline;

  useEffect(() => {
    let cancelled = false;
    api<{ event: OrgEvent }>(`/orgs/${orgId}/events/${eventId}`).then(
      (res) => !cancelled && setEvent(res.event),
      (err: unknown) =>
        !cancelled &&
        setLoadError(err instanceof ApiError ? err.message : 'Could not load this event.'),
    );
    return () => {
      cancelled = true;
    };
  }, [orgId, eventId]);

  const submit = useCallback(
    async (body: { qr: string } | { code: string }) => {
      setScanError(null);
      // No connection: decide from the door list on this device.
      const offlineScan = async () => {
        const decision = await scanOffline(body);
        if (!decision) {
          setOutcome(null);
          setScanError(
            "Can't reach the server, and this device has no door list for offline use yet. Connect once to download it.",
          );
          buzz('bad');
          return;
        }
        const res = fromOffline(decision, live.stats);
        setOutcome(res);
        setDecidedOffline(true);
        if (decision.result === 'admitted') applyLocal({ stats: res.stats });
        buzz(LOOK[res.result].tone);
      };
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return offlineScan();
      try {
        const res = await api<ScanOutcome>(`/orgs/${orgId}/events/${eventId}/check-in/scan`, {
          method: 'POST',
          body,
        });
        setOutcome(res);
        setDecidedOffline(false);
        applyLocal({ stats: res.stats });
        buzz(LOOK[res.result].tone);
      } catch (err) {
        // The server couldn't be reached at all (not a refusal): go offline.
        if (!(err instanceof ApiError)) return offlineScan();
        setOutcome(null);
        setScanError(
          err instanceof ApiError ? err.message : 'Could not reach the server. Try again.',
        );
        buzz('bad');
      }
    },
    [orgId, eventId, applyLocal, scanOffline, live.stats],
  );

  // Without a connection, the stored door list stands in for the event and org.
  const stored = offline.door?.event;
  const unreachable = org.status === 'error' || loadError !== null;
  if (unreachable && !stored)
    return (
      <p className="alert" role="alert">
        {org.status === 'error' ? org.message : loadError}
      </p>
    );
  if (!unreachable && (org.status === 'loading' || !event)) {
    return <p className="muted">Loading…</p>;
  }

  const title = event?.title ?? stored!.title;
  const venueName = event?.venue.name ?? stored?.venue ?? '';
  const tz = event?.venue.timezone ?? stored!.timezone;
  const status = event?.status ?? 'published';
  const isAdmin = org.status === 'ready' && canManage(org.role);

  async function undo(ticketId: string) {
    if (!window.confirm('Undo this check-in? The ticket can then be scanned again.')) return;
    try {
      const res = await api<{ stats: CheckInStats }>(
        `/orgs/${orgId}/events/${eventId}/check-in/${ticketId}/undo`,
        { method: 'POST' },
      );
      applyLocal(res);
    } catch (err) {
      setScanError(err instanceof ApiError ? err.message : 'Could not undo the check-in.');
    }
  }

  return (
    <div className="checkin">
      <p className="breadcrumb">
        <Link to={`/orgs/${orgId}/events/${eventId}`}>← {title}</Link>
      </p>
      <div className="page-header">
        <div>
          <h1>Check-in</h1>
          <p className="muted">
            {title}
            {venueName && ` · ${venueName}`}
          </p>
        </div>
        <span
          className={`live-status live-status--${live.status === 'offline' ? 'unavailable' : live.status}`}
        >
          {live.status === 'live'
            ? 'Live'
            : live.status === 'offline'
              ? 'Live updates unavailable'
              : 'Connecting…'}
        </span>
      </div>

      <OfflineBar offline={offline} timeZone={tz} />

      {status !== 'published' ? (
        <p className="alert">
          {status === 'cancelled' ? 'This event is cancelled.' : 'This event is not published yet.'}{' '}
          Tickets cannot be checked in.
        </p>
      ) : (
        <div className="checkin-grid">
          <section className="card" aria-label="Scan tickets">
            <Scanner onScan={(qr) => submit({ qr })} />
            <ManualEntry onSubmit={(code) => submit({ code })} />
          </section>

          <section aria-label="Result and counts">
            <ResultCard
              outcome={outcome}
              error={scanError}
              timeZone={tz}
              offline={decidedOffline}
            />
            <Counter stats={live.stats} />
          </section>
        </div>
      )}

      <section className="card" aria-labelledby="recent-heading">
        <h2 id="recent-heading">Recent scans</h2>
        {live.recent.length === 0 ? (
          <p className="muted">No scans yet.</p>
        ) : (
          <ul className="list compact recent-scans">
            {live.recent.map((s) => (
              <li key={s.id}>
                <span>
                  <span className={`scan-dot scan-dot--${s.result}`} aria-hidden="true" />
                  {RECENT_LABEL[s.result]}
                  {s.ticket && <> · {s.ticket.label}</>}
                  <span className="muted small">
                    {' '}
                    · {formatTimeInZone(s.at, tz)} · {s.by}
                  </span>
                </span>
                {isAdmin && s.result === 'admitted' && s.ticket && (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => void undo(s.ticket!.id)}
                  >
                    Undo
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function ManualEntry({ onSubmit }: { onSubmit: (code: string) => Promise<void> }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!code.trim()) return;
    setBusy(true);
    await onSubmit(code);
    setBusy(false);
    setCode('');
  }

  return (
    <form className="inline-form manual-entry" onSubmit={submit}>
      <div className="field">
        <label htmlFor="ticket-code">Or type a ticket code</label>
        <input
          id="ticket-code"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="T-7KQ2M9XD3P"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
        />
      </div>
      <button type="submit" className="button" disabled={busy || !code.trim()}>
        Check in
      </button>
    </form>
  );
}

function ResultCard({
  outcome,
  error,
  timeZone,
  offline,
}: {
  outcome: ScanOutcome | null;
  error: string | null;
  timeZone: string;
  offline: boolean;
}) {
  if (error) {
    return (
      <div className="scan-result scan-result--bad" role="alert">
        <span className="scan-icon" aria-hidden="true">
          ✕
        </span>
        <p className="scan-headline">Scan failed</p>
        <p>{error}</p>
      </div>
    );
  }
  if (!outcome) {
    return (
      <div className="scan-result scan-result--idle" aria-live="polite">
        <p className="scan-headline">Ready to scan</p>
        <p className="muted">Point the camera at a ticket&apos;s QR code.</p>
      </div>
    );
  }
  const look = LOOK[outcome.result];
  const t = outcome.ticket;
  return (
    <div className={`scan-result scan-result--${look.tone}`} role="status" aria-live="assertive">
      <span className="scan-icon" aria-hidden="true">
        {look.icon}
      </span>
      <p className="scan-headline">{look.headline}</p>
      {offline && <p className="scan-offline">Offline · will sync when back online</p>}
      {t && (
        <>
          <p className="scan-seat">{t.label}</p>
          <p>
            {t.holderName}
            {t.tierName ? ` · ${t.tierName}` : ''} · <span className="ticket-code">{t.code}</span>
          </p>
        </>
      )}
      {outcome.result === 'already_checked_in' && t?.checkedInAt && (
        <p>
          First checked in at {formatTimeInZone(t.checkedInAt, timeZone)}
          {t.checkedInBy ? ` by ${t.checkedInBy}` : ''}.
        </p>
      )}
      {outcome.result !== 'admitted' && outcome.result !== 'already_checked_in' && (
        <p>{outcome.message}</p>
      )}
    </div>
  );
}

function Counter({ stats }: { stats: CheckInStats | null }) {
  if (!stats) return null;
  const pct = stats.total === 0 ? 0 : Math.round((stats.checkedIn / stats.total) * 100);
  return (
    <div className="card checkin-counter">
      <p>
        <strong className="counter-number">{stats.checkedIn.toLocaleString()}</strong>
        <span className="muted"> / {stats.total.toLocaleString()} checked in</span>
      </p>
      <div
        className="progress"
        role="progressbar"
        aria-label="Checked in"
        aria-valuemin={0}
        aria-valuemax={stats.total}
        aria-valuenow={stats.checkedIn}
      >
        <span style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/** A result decided on the device, shaped like the server's. */
function fromOffline(d: OfflineDecision, stats: CheckInStats | null): ScanOutcome {
  const counts = stats ?? { total: 0, checkedIn: 0 };
  return {
    result: d.result,
    message:
      d.result === 'not_found'
        ? "Not on this event's door list"
        : d.result === 'already_checked_in'
          ? 'Already checked in'
          : 'Admit',
    ticket: d.ticket && {
      id: d.ticket.id,
      code: d.ticket.code,
      label: d.ticket.label,
      tierName: d.ticket.tierName,
      holderName: d.ticket.holderName,
      checkedInAt: d.checkedInAt,
      checkedInBy: null,
    },
    stats: d.result === 'admitted' ? { ...counts, checkedIn: counts.checkedIn + 1 } : counts,
  };
}

/** Whether this device can scan offline, what's waiting to sync, and problems found when it did. */
function OfflineBar({
  offline,
  timeZone,
}: {
  offline: ReturnType<typeof useOfflineDoor>;
  timeZone: string;
}) {
  const { door, queue, conflicts, syncing } = offline;
  return (
    <section className="offline-bar" aria-label="Offline scanning">
      <p>
        {door ? (
          <>
            <span className="badge badge--ok">Ready offline</span>{' '}
            {door.tickets.length.toLocaleString()} tickets on this device, list from{' '}
            {formatTimeInZone(door.generatedAt, timeZone)}.
          </>
        ) : (
          <span className="muted">Downloading the door list for offline use…</span>
        )}
      </p>
      {queue.length > 0 && (
        <p role="status">
          <strong>
            {queue.length} {queue.length === 1 ? 'scan' : 'scans'} waiting to sync
          </strong>{' '}
          <button
            type="button"
            className="link-button"
            disabled={syncing}
            onClick={() => void offline.sync()}
          >
            {syncing ? 'Syncing…' : 'Sync now'}
          </button>
        </p>
      )}
      {conflicts.length > 0 && (
        <div className="alert" role="alert">
          <p>
            <strong>Check these offline admissions:</strong>
          </p>
          <ul>
            {conflicts.map((c) => (
              <li key={c.clientId}>
                {c.ticket ? `${c.ticket.label} (${c.ticket.holderName}): ` : ''}
                {c.message} · {formatTimeInZone(c.scannedAt, timeZone)}
              </li>
            ))}
          </ul>
          <button type="button" className="link-button" onClick={offline.dismissConflicts}>
            Dismiss
          </button>
        </div>
      )}
    </section>
  );
}
