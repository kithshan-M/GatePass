import {
  LIMITS,
  sectionCapacity,
  type GaSection,
  type SeatedSection,
  type Section,
} from '@gatepass/seatmap';
import { Field } from '../components/Field';
import { NumberField } from './NumberField';
import type { EditorAction } from './editorState';

interface Props {
  section: Section;
  dispatch: (action: EditorAction) => void;
  onDeleted: () => void;
}

export function SectionPanel({ section, dispatch, onDeleted }: Props) {
  const update = (patch: Partial<SeatedSection> | Partial<GaSection>) =>
    dispatch({ type: 'updateSection', id: section.id, patch });

  return (
    <div className="panel-section">
      <h3>{section.kind === 'ga' ? 'Standing area' : 'Seated section'}</h3>
      <Field
        label="Name"
        value={section.name}
        maxLength={40}
        onChange={(e) => update({ name: e.target.value })}
      />

      {section.kind === 'seated' ? (
        <>
          <div className="field-pair">
            <NumberField
              label="Rows"
              value={section.rows}
              min={1}
              max={LIMITS.rows}
              onChange={(rows) => update({ rows })}
            />
            <NumberField
              label="Seats per row"
              value={section.seatsPerRow}
              min={1}
              max={LIMITS.seatsPerRow}
              onChange={(seatsPerRow) => update({ seatsPerRow })}
            />
          </div>
          <div className="field-pair">
            <div className="field">
              <label htmlFor={`${section.id}-labels`}>Row labels</label>
              <select
                id={`${section.id}-labels`}
                value={section.rowLabels}
                onChange={(e) =>
                  update({ rowLabels: e.target.value as SeatedSection['rowLabels'] })
                }
              >
                <option value="alpha">A, B, C…</option>
                <option value="numeric">1, 2, 3…</option>
              </select>
            </div>
            <NumberField
              label="First row (#)"
              value={section.firstRow}
              min={1}
              max={999}
              onChange={(firstRow) => update({ firstRow })}
            />
          </div>
          <div className="field-pair">
            <NumberField
              label="First seat number"
              value={section.firstSeat}
              min={0}
              max={9000}
              onChange={(firstSeat) => update({ firstSeat })}
            />
            <div className="field">
              <label htmlFor={`${section.id}-order`}>Seat numbers run</label>
              <select
                id={`${section.id}-order`}
                value={section.seatOrder}
                onChange={(e) =>
                  update({ seatOrder: e.target.value as SeatedSection['seatOrder'] })
                }
              >
                <option value="ltr">Left to right</option>
                <option value="rtl">Right to left</option>
              </select>
            </div>
          </div>
          <p className="muted small">
            {sectionCapacity(section).toLocaleString()} seats · {section.removedSeats.length}{' '}
            removed · {section.accessibleSeats.length} accessible
          </p>
          {(section.removedSeats.length > 0 || section.accessibleSeats.length > 0) && (
            <button
              type="button"
              className="link-button"
              onClick={() => update({ removedSeats: [], accessibleSeats: [] })}
            >
              Restore all seats
            </button>
          )}
        </>
      ) : (
        <>
          <NumberField
            label="Capacity"
            value={section.capacity}
            min={1}
            max={LIMITS.gaCapacity}
            onChange={(capacity) => update({ capacity })}
          />
          <div className="field-pair">
            <NumberField
              label="Width"
              value={section.width}
              min={20}
              max={LIMITS.canvas.max}
              onChange={(width) => update({ width })}
            />
            <NumberField
              label="Height"
              value={section.height}
              min={20}
              max={LIMITS.canvas.max}
              onChange={(height) => update({ height })}
            />
          </div>
        </>
      )}

      <p className="muted small">
        Position {section.x}, {section.y}. Drag on the map, or focus the section and use the arrow
        keys (Shift for bigger steps).
      </p>
      <button
        type="button"
        className="button button--ghost button--danger"
        onClick={() => {
          dispatch({ type: 'deleteSection', id: section.id });
          onDeleted();
        }}
      >
        Delete section
      </button>
    </div>
  );
}
