import { sectionCapacity } from '@gatepass/seatmap';
import { useMemo, useState } from 'react';
import { ApiError, api } from '../api/client';
import type { OrgEvent } from '../api/types';
import { tierColor } from '../components/events';
import { minorToInput, parseMoney } from '../lib/money';
import { SeatMapCanvas } from './SeatMapCanvas';

interface Row {
  id: string;
  name: string;
  description: string;
  price: string;
  sectionIds: string[];
}

const toRows = (event: OrgEvent): Row[] =>
  event.tiers.map((t) => ({
    id: t.id,
    name: t.name,
    description: t.description ?? '',
    price: minorToInput(t.price, event.currency),
    sectionIds: t.sectionIds,
  }));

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
  /** Last saved state, for detecting unsaved changes. */
  const [baseline, setBaseline] = useState<Row[]>(rows);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<ApiError | string | null>(null);
  const [saved, setSaved] = useState(false);

  const sections = event.seatMap.sections;
  const owner = useMemo(() => {
    const map = new Map<string, number>();
    rows.forEach((row, i) => row.sectionIds.forEach((id) => map.set(id, i)));
    return map;
  }, [rows]);
  const dirty = JSON.stringify(rows) !== JSON.stringify(baseline);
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
      tiers.push({
        id: row.id,
        name: row.name,
        description: row.description,
        price,
        sectionIds: row.sectionIds,
      });
    }
    setSaving(true);
    try {
      const res = await api<{ event: OrgEvent }>(`/orgs/${orgId}/events/${event.id}`, {
        method: 'PATCH',
        body: { tiers },
      });
      const savedRows = toRows(res.event);
      setRows(savedRows);
      setBaseline(savedRows);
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
        <p className="muted small">Ticket tiers are locked once an event is published.</p>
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
          <li key={row.id} className="tier-row">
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
                  // The first tier gets every section; later ones start empty.
                  sectionIds: rs.length === 0 ? sections.map((s) => s.id) : [],
                },
              ])
            }
          >
            + Add tier
          </button>
          <button type="button" className="button" disabled={!dirty || saving} onClick={save}>
            {saving ? 'Saving…' : 'Save tiers'}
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
