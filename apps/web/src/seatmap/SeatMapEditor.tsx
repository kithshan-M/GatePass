import { seatMapCapacity, validateSeatMap, type SeatMap } from '@gatepass/seatmap';
import { useEffect, useMemo, useReducer, useState, type ReactNode } from 'react';
import { ApiError } from '../api/client';
import { MapSettingsPanel } from './MapSettingsPanel';
import { SeatMapCanvas } from './SeatMapCanvas';
import { SectionPanel } from './SectionPanel';
import { editorReducer, newGaSection, newSeatedSection, type Tool } from './editorState';

interface Props {
  initialMap: SeatMap;
  /** Persists the map. Should throw ApiError on failure (409 = someone else saved). */
  onSave: (map: SeatMap) => Promise<SeatMap>;
  onReload: () => void;
}

/** Small line icons for the tools (decorative: each button is named by its text). */
const TOOL_ICONS: Record<Tool, ReactNode> = {
  select: <path d="M5 3l14 7-6 2-2 6z" />,
  remove: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M8 8l8 8" />
    </>
  ),
  accessible: (
    <>
      <circle cx="12" cy="4.5" r="1.8" />
      <path d="M12 7v6h5l2 5M12 10h5" />
      <path d="M9 11.5a5 5 0 1 0 6.5 6.5" />
    </>
  ),
};

const TOOLS: { id: Tool; label: string; hint: string }[] = [
  { id: 'select', label: 'Move', hint: 'Select and drag sections' },
  {
    id: 'remove',
    label: 'Remove seats',
    hint: 'Click or drag across seats to remove or restore them',
  },
  {
    id: 'accessible',
    label: 'Accessible seats',
    hint: 'Click or drag across seats to mark them accessible',
  },
];

export function SeatMapEditor({ initialMap, onSave, onReload }: Props) {
  const [map, dispatch] = useReducer(editorReducer, initialMap);
  const [saved, setSaved] = useState(initialMap);
  const [tool, setTool] = useState<Tool>('select');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<{ message: string; conflict: boolean } | null>(null);
  const [justSaved, setJustSaved] = useState(false);

  const dirty = map !== saved && JSON.stringify(map) !== JSON.stringify(saved);
  const validation = useMemo(() => validateSeatMap(map), [map]);
  const capacity = useMemo(() => seatMapCapacity(map), [map]);
  const issues = useMemo(() => (validation.success ? [] : validation.issues), [validation]);
  const invalidIds = useMemo(() => {
    const ids = new Set<string>();
    for (const issue of issues) {
      const [root, index] = issue.path;
      if (root === 'sections' && typeof index === 'number') {
        const section = map.sections[index];
        if (section) ids.add(section.id);
      }
    }
    return ids;
  }, [issues, map.sections]);

  const selected = map.sections.find((s) => s.id === selectedId) ?? null;

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  async function save() {
    if (!validation.success) return;
    setSaving(true);
    setSaveError(null);
    setJustSaved(false);
    try {
      const stored = await onSave(validation.data);
      dispatch({ type: 'reset', map: stored });
      setSaved(stored);
      setJustSaved(true);
    } catch (err) {
      setSaveError({
        message: err instanceof ApiError ? err.message : 'Could not save the seat map.',
        conflict: err instanceof ApiError && err.status === 409,
      });
    } finally {
      setSaving(false);
    }
  }

  function add(kind: 'seated' | 'ga') {
    const section = kind === 'seated' ? newSeatedSection(map) : newGaSection(map);
    dispatch({ type: 'addSection', section });
    setSelectedId(section.id);
    setTool('select');
  }

  return (
    <section className="editor" aria-label="Seat map editor">
      <div className="editor-toolbar">
        <div className="segmented" role="radiogroup" aria-label="Tool">
          {TOOLS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="radio"
              aria-checked={tool === t.id}
              title={t.hint}
              className={tool === t.id ? 'is-active' : undefined}
              onClick={() => setTool(t.id)}
            >
              <svg
                className="tool-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                {TOOL_ICONS[t.id]}
              </svg>
              {t.label}
            </button>
          ))}
        </div>
        <div className="editor-toolbar-actions">
          <button
            type="button"
            className="button button--ghost button--small"
            onClick={() => add('seated')}
          >
            + Seated section
          </button>
          <button
            type="button"
            className="button button--ghost button--small"
            onClick={() => add('ga')}
          >
            + Standing area
          </button>
        </div>
      </div>
      <p className="muted small editor-hint">{TOOLS.find((t) => t.id === tool)!.hint}.</p>

      <div className="editor-body">
        <div className="editor-canvas">
          <SeatMapCanvas
            map={map}
            editable
            tool={tool}
            selectedId={selectedId}
            invalidIds={invalidIds}
            onSelect={setSelectedId}
            onMove={(id, x, y) => dispatch({ type: 'moveSection', id, x, y })}
            onSeat={(sectionId, key, seatTool, on) =>
              dispatch({ type: 'setSeat', sectionId, key, tool: seatTool, on })
            }
          />
          <Legend />
        </div>

        <aside className="editor-panel">
          {selected ? (
            <SectionPanel
              key={selected.id}
              section={selected}
              dispatch={dispatch}
              onDeleted={() => setSelectedId(null)}
            />
          ) : (
            <MapSettingsPanel map={map} dispatch={dispatch} />
          )}
        </aside>
      </div>

      <div className={`editor-footer${dirty ? ' is-dirty' : ''}`}>
        <p className="capacity" aria-live="polite">
          <strong>{capacity.total.toLocaleString()}</strong> capacity
          <span className="muted">
            {' '}
            ({capacity.seated.toLocaleString()} seated, {capacity.standing.toLocaleString()}{' '}
            standing)
          </span>
        </p>
        {issues.length > 0 && (
          <ul className="issues" aria-label="Problems to fix before saving">
            {issues.slice(0, 6).map((issue, i) => (
              <li key={i}>{issue.message}</li>
            ))}
            {issues.length > 6 && <li>…and {issues.length - 6} more</li>}
          </ul>
        )}
        {saveError && (
          <p className="alert" role="alert">
            {saveError.message}{' '}
            {saveError.conflict && (
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  if (
                    window.confirm('Reload the latest version? Your unsaved changes will be lost.')
                  )
                    onReload();
                }}
              >
                Reload latest
              </button>
            )}
          </p>
        )}
        <div className="editor-footer-actions">
          {justSaved && !dirty && (
            <span className="save-state save-state--saved" role="status">
              Saved.
            </span>
          )}
          {dirty && <span className="save-state save-state--dirty">Unsaved changes</span>}
          <button
            type="button"
            className="button button--ghost"
            disabled={!dirty || saving}
            onClick={() => {
              dispatch({ type: 'reset', map: saved });
              setSelectedId(null);
            }}
          >
            Discard
          </button>
          <button
            type="button"
            className="button"
            disabled={!dirty || saving || issues.length > 0}
            onClick={save}
          >
            {saving ? 'Saving…' : 'Save seat map'}
          </button>
        </div>
      </div>
    </section>
  );
}

export function Legend() {
  return (
    <ul className="legend" aria-label="Legend">
      <li>
        <svg width="14" height="14" aria-hidden="true">
          <circle className="seat seat--normal seatmap-color-0" cx="7" cy="7" r="6" />
        </svg>
        Seat
      </li>
      <li>
        <svg width="14" height="14" aria-hidden="true">
          <circle className="seat seat--accessible" cx="7" cy="7" r="6" />
        </svg>
        Accessible
      </li>
      <li>
        <svg width="14" height="14" aria-hidden="true">
          <circle className="seat seat--removed" cx="7" cy="7" r="6" />
        </svg>
        Removed
      </li>
    </ul>
  );
}
