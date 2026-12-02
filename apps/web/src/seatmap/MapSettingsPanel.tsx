import { LIMITS, type SeatMap } from '@gatepass/seatmap';
import { Field } from '../components/Field';
import { NumberField } from './NumberField';
import type { EditorAction } from './editorState';

export function MapSettingsPanel({
  map,
  dispatch,
}: {
  map: SeatMap;
  dispatch: (a: EditorAction) => void;
}) {
  const { stage } = map;
  return (
    <div className="panel-section">
      <h3>Map</h3>
      <p className="muted small">Select a section on the map to edit it.</p>
      <div className="field-pair">
        <NumberField
          label="Width"
          value={map.width}
          min={LIMITS.canvas.min}
          max={LIMITS.canvas.max}
          onChange={(width) => dispatch({ type: 'setCanvas', width, height: map.height })}
        />
        <NumberField
          label="Height"
          value={map.height}
          min={LIMITS.canvas.min}
          max={LIMITS.canvas.max}
          onChange={(height) => dispatch({ type: 'setCanvas', width: map.width, height })}
        />
      </div>

      <label className="checkbox">
        <input
          type="checkbox"
          checked={stage !== null}
          onChange={(e) =>
            dispatch({
              type: 'setStage',
              stage: e.target.checked
                ? {
                    x: Math.max(0, Math.round((map.width - 300) / 2)),
                    y: 20,
                    width: 300,
                    height: 60,
                    label: 'Stage',
                  }
                : null,
            })
          }
        />
        Show a stage
      </label>

      {stage && (
        <>
          <Field
            label="Stage label"
            value={stage.label}
            maxLength={30}
            onChange={(e) =>
              dispatch({ type: 'setStage', stage: { ...stage, label: e.target.value } })
            }
          />
          <div className="field-pair">
            <NumberField
              label="Stage x"
              value={stage.x}
              min={0}
              max={LIMITS.canvas.max}
              onChange={(x) => dispatch({ type: 'setStage', stage: { ...stage, x } })}
            />
            <NumberField
              label="Stage y"
              value={stage.y}
              min={0}
              max={LIMITS.canvas.max}
              onChange={(y) => dispatch({ type: 'setStage', stage: { ...stage, y } })}
            />
          </div>
          <div className="field-pair">
            <NumberField
              label="Stage width"
              value={stage.width}
              min={20}
              max={LIMITS.canvas.max}
              onChange={(width) => dispatch({ type: 'setStage', stage: { ...stage, width } })}
            />
            <NumberField
              label="Stage height"
              value={stage.height}
              min={20}
              max={LIMITS.canvas.max}
              onChange={(height) => dispatch({ type: 'setStage', stage: { ...stage, height } })}
            />
          </div>
        </>
      )}
    </div>
  );
}
