import { sectionCapacity } from '@gatepass/seatmap';
import { useMemo, useState } from 'react';
import { ApiError, api } from '../api/client';
import type { OrgEvent } from '../api/types';
import { tierColor } from '../components/events';
import { minorToInput, parseMoney } from '../lib/money';
import { isoToZonedInput, zonedInputToIso } from '../lib/time';
import { SeatMapCanvas } from './SeatMapCanvas';

interface Row {
  id: string;
  name: string;
  description: string;
  price: string;
  sectionIds: string[];
  /** Early-bird price and its end, in the venue's time zone; both empty for none. */
  earlyPrice: string;
  earlyEnds: string;
}

/** Event-wide extras, edited and locked with the tiers. */
interface Extras {
  bookingFee: string;
  taxName: string;
  /** Percent, e.g. "15" or "7.5"; empty for no tax. */
  taxRate: string;
  taxInclusive: boolean;
}

const toRows = (event: OrgEvent): Row[] =>
  event.tiers.map((t) => ({
    id: t.id,
    name: t.name,
    description: t.description ?? '',
    price: minorToInput(t.price, event.currency),
    sectionIds: t.sectionIds,
    earlyPrice: t.earlyBird ? minorToInput(t.earlyBird.price, event.currency) : '',
    earlyEnds: t.earlyBird ? isoToZonedInput(t.earlyBird.endsAt, event.venue.timezone) : '',
  }));

const toExtras = (event: OrgEvent): Extras => ({
  bookingFee: event.bookingFee ? minorToInput(event.bookingFee, event.currency) : '',
  taxName: event.tax?.name ?? '',
  taxRate: event.tax ? String(event.tax.rateBps / 100) : '',
  taxInclusive: event.tax?.inclusive ?? false,
});

function nextTierId(rows: Row[]): string {
  const used = new Set(rows.map((r) => r.id));
  for (let n = rows.length + 1; ; n++) if (!used.has(`tier-${n}`)) return `tier-${n}`;
}

interface Props {
  event: OrgEvent;
  orgId: string;
  /** False once published, or for staff. */
  editable: boolean;
  onSaved: (event: OrgEvent) => void;
}

export function TierEditor({ event, orgId, editable, onSaved }: Props) {
  const [rows, setRows] = useState<Row[]>(() => toRows(event));
  const [extras, setExtras] = useState<Extras>(() => toExtras(event));
  /** Last saved state, for detecting unsaved changes. */
  const [baseline, setBaseline] = useState(() => JSON.stringify([rows, extras]));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<ApiError | string | null>(null);
  const [saved, setSaved] = useState(false);

  const sections = event.seatMap.sections;
  const owner = useMemo(() => {
    const map = new Map<string, number>();
    rows.forEach((row, i) => row.sectionIds.forEach((id) => map.set(id, i)));
    return map;
  }, [rows]);
  const dirty = JSON.stringify([rows, extras]) !== baseline;
  const zone = event.venue.timezone;
  const setExtra = (patch: Partial<Extras>) => {
    setSaved(false);
    setExtras((x) => ({ ...x, ...patch }));
  };
  const unassigned = sections.filter((s) => !owner.has(s.id));

  const update = (i: number, patch: Partial<Row>) => {
    setSaved(false);
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  };

  function toggleSection(i: number, sectionId: string) {
    const row = rows[i]!;
    update(i, {
      sectionIds: row.sectionIds.includes(sectionId)
        ? row.sectionIds.filter((id) => id !== sectionId)
        : [...row.sectionIds, sectionId],
    });
  }

  async function save() {
    setError(null);
    const tiers = [];
    for (const row of rows) {
      const price = parseMoney(row.price, event.currency);
      if (price === null) {
        setError(
          `"${row.name || 'Untitled'}" needs a valid price in ${event.currency}, e.g. 2500 or 2500.50.`,
        );
        return;
      }
      let earlyBird = null;
      if (row.earlyPrice.trim() || row.earlyEnds) {
        const earlyPrice = parseMoney(row.earlyPrice, event.currency);
        const endsAt = row.earlyEnds ? zonedInputToIso(row.earlyEnds, zone) : null;
        if (earlyPrice === null || !endsAt) {
          setError(`"${row.name || 'Untitled'}" needs both an early-bird price and when it ends.`);
          return;
        }
        earlyBird = { price: earlyPrice, endsAt };
      }
      tiers.push({
        id: row.id,
        name: row.name,
        description: row.description,
        price,
        sectionIds: row.sectionIds,
        earlyBird,
      });
    }
    const bookingFee = extras.bookingFee.trim() ? parseMoney(extras.bookingFee, event.currency) : 0;
    if (bookingFee === null) {
      setError(`The booking fee needs a valid amount in ${event.currency}.`);
      return;
    }
    let tax = null;
    if (extras.taxRate.trim()) {
      const rate = Number(extras.taxRate);
      if (!Number.isFinite(rate) || rate <= 0 || rate > 50) {
        setError('The tax rate must be a percentage between 0 and 50.');
        return;
      }
      tax = {
        name: extras.taxName.trim() || 'Tax',
        rateBps: Math.round(rate * 100),
        inclusive: extras.taxInclusive,
      };
    }
    setSaving(true);
    try {
      const res = await api<{ event: OrgEvent }>(`/orgs/${orgId}/events/${event.id}`, {
        method: 'PATCH',
        body: { tiers, bookingFee, tax },
      });
      const savedRows = toRows(res.event);
      const savedExtras = toExtras(res.event);
      setRows(savedRows);
      setExtras(savedExtras);
      setBaseline(JSON.stringify([savedRows, savedExtras]));
      setSaved(true);
      onSaved(res.event);
    } catch (err) {
      setError(err instanceof ApiError ? err : 'Could not save the tiers.');
    } finally {
      setSaving(false);
    }
  }

  const rowError = (i: number, field: string) =>
    error instanceof ApiError ? error.issue(`tiers.${i}.${field}`) : undefined;

  return (
    <section className="card">
      <h2>Tickets</h2>
      {!editable && event.status !== 'draft' && (
        <p className="muted small">Prices, fees and tax are locked once an event is published.</p>
      )}

      <div className="editor-canvas">
        <SeatMapCanvas map={event.seatMap} sectionColor={tierColor(rows)} />
      </div>
      {unassigned.length > 0 && (
        <p className="muted small">
          Not in a tier yet (grey on the map): {unassigned.map((s) => s.name).join(', ')}
        </p>
      )}

      <ol className="tier-list">
        {rows.map((row, i) => (
          <li key={row.id} className={`tier-row seatmap-color-${i % 6}`}>
            <span className={`swatch seatmap-color-${i % 6}`} aria-hidden="true" />
            <div className="tier-fields">
              <div className="field-pair">
                <div className="field">
                  <label htmlFor={`${row.id}-name`}>Tier name</label>
                  <input
                    id={`${row.id}-name`}
                    value={row.name}
                    maxLength={60}
                    disabled={!editable}
                    aria-invalid={rowError(i, 'name') ? true : undefined}
                    onChange={(e) => update(i, { name: e.target.value })}
                  />
                  {rowError(i, 'name') && <p className="field-error">{rowError(i, 'name')}</p>}
                </div>
                <div className="field">
                  <label htmlFor={`${row.id}-price`}>Price ({event.currency})</label>
                  <input
                    id={`${row.id}-price`}
                    inputMode="decimal"
                    value={row.price}
                    disabled={!editable}
                    aria-invalid={
                      row.price !== '' && parseMoney(row.price, event.currency) === null
                        ? true
                        : undefined
                    }
                    onChange={(e) => update(i, { price: e.target.value })}
                  />
                </div>
              </div>
              <div className="field-pair">
                <div className="field">
                  <label htmlFor={`${row.id}-early`}>Early-bird price (optional)</label>
                  <input
                    id={`${row.id}-early`}
                    inputMode="decimal"
                    value={row.earlyPrice}
                    disabled={!editable}
                    aria-invalid={rowError(i, 'earlyBird.price') ? true : undefined}
                    onChange={(e) => update(i, { earlyPrice: e.target.value })}
                  />
                  {rowError(i, 'earlyBird.price') && (
                    <p className="field-error">{rowError(i, 'earlyBird.price')}</p>
                  )}
                </div>
                <div className="field">
                  <label htmlFor={`${row.id}-early-ends`}>Early bird ends</label>
                  <input
                    id={`${row.id}-early-ends`}
                    type="datetime-local"
                    value={row.earlyEnds}
                    disabled={!editable}
                    onChange={(e) => update(i, { earlyEnds: e.target.value })}
                  />
                </div>
              </div>
              <div className="field">
                <label htmlFor={`${row.id}-desc`}>Description (optional)</label>
                <input
                  id={`${row.id}-desc`}
                  value={row.description}
                  maxLength={200}
                  disabled={!editable}
                  placeholder="e.g. Includes a welcome drink"
                  onChange={(e) => update(i, { description: e.target.value })}
                />
              </div>
              <fieldset className="chips" disabled={!editable}>
                <legend>Sections</legend>
                {sections.map((section) => {
                  const other = owner.get(section.id);
                  const takenBy =
                    other !== undefined && other !== i ? rows[other]!.name || 'another tier' : null;
                  const selected = row.sectionIds.includes(section.id);
                  return (
                    <button
                      key={section.id}
                      type="button"
                      className="chip"
                      aria-pressed={selected}
                      disabled={takenBy !== null}
                      title={takenBy ? `Already in ${takenBy}` : undefined}
                      onClick={() => toggleSection(i, section.id)}
                    >
                      {section.name}
                      <span className="muted"> · {sectionCapacity(section).toLocaleString()}</span>
                    </button>
                  );
                })}
              </fieldset>
              {rowError(i, 'sectionIds') && (
                <p className="field-error">{rowError(i, 'sectionIds')}</p>
              )}
              {editable && (
                <button
                  type="button"
                  className="link-button danger"
                  onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}
                >
                  Remove tier
                </button>
              )}
            </div>
          </li>
        ))}
      </ol>

      <fieldset className="fees-fieldset" disabled={!editable}>
        <legend>Fees and tax</legend>
        <p className="muted small">
          Shown to buyers before they pay. The booking fee is added to each paid ticket and is
          yours, like the ticket price.
        </p>
        <div className="field-pair">
          <div className="field">
            <label htmlFor="booking-fee">Booking fee per ticket ({event.currency})</label>
            <input
              id="booking-fee"
              inputMode="decimal"
              placeholder="0"
              value={extras.bookingFee}
              onChange={(e) => setExtra({ bookingFee: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="tax-rate">Tax rate % (optional)</label>
            <input
              id="tax-rate"
              inputMode="decimal"
              placeholder="e.g. 15"
              value={extras.taxRate}
              onChange={(e) => setExtra({ taxRate: e.target.value })}
            />
          </div>
        </div>
        {extras.taxRate.trim() !== '' && (
          <div className="field-pair">
            <div className="field">
              <label htmlFor="tax-name">Tax name</label>
              <input
                id="tax-name"
                maxLength={30}
                placeholder="e.g. VAT"
                value={extras.taxName}
                onChange={(e) => setExtra({ taxName: e.target.value })}
              />
            </div>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={extras.taxInclusive}
                onChange={(e) => setExtra({ taxInclusive: e.target.checked })}
              />{' '}
              Prices already include this tax
            </label>
          </div>
        )}
      </fieldset>

      {editable && (
        <div className="form-actions">
          <button
            type="button"
            className="button button--ghost"
            onClick={() =>
              setRows((rs) => [
                ...rs,
                {
                  id: nextTierId(rs),
                  name: rs.length === 0 ? 'General admission' : `Tier ${rs.length + 1}`,
                  description: '',
                  price: '',
                  earlyPrice: '',
                  earlyEnds: '',
                  // The first tier gets every section; later ones start empty.
                  sectionIds: rs.length === 0 ? sections.map((s) => s.id) : [],
                },
              ])
            }
          >
            + Add tier
          </button>
          <button type="button" className="button" disabled={!dirty || saving} onClick={save}>
            {saving ? 'Saving…' : 'Save tickets'}
          </button>
          {saved && !dirty && (
            <span className="success" role="status">
              Saved.
            </span>
          )}
        </div>
      )}
      {error && (
        <p className="alert" role="alert">
          {typeof error === 'string'
            ? error
            : error.details?.issues
              ? 'Fix the highlighted tiers.'
              : error.message}
        </p>
      )}
    </section>
  );
}
