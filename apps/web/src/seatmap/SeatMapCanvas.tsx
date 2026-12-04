import {
  SEAT_RADIUS,
  SEAT_SPACING,
  SECTION_LABEL_HEIGHT,
  gridSeats,
  rowLabel,
  sectionBounds,
  type Seat,
  type SeatMap,
  type Section,
} from '@gatepass/seatmap';
import { memo, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { Tool } from './editorState';

interface CanvasProps {
  map: SeatMap;
  /** When false the map is a read-only preview. */
  editable?: boolean;
  tool?: Tool;
  selectedId?: string | null;
  invalidIds?: Set<string>;
  /**
   * Palette index for each section (e.g. by price tier). null renders the
   * section as unassigned. Defaults to one colour per section.
   */
  sectionColor?: (section: Section, index: number) => number | null;
  onSelect?: (id: string | null) => void;
  onMove?: (id: string, x: number, y: number) => void;
  onSeat?: (sectionId: string, key: string, tool: 'remove' | 'accessible', on: boolean) => void;
  /** Booking mode: the live status of each seat. */
  seatStatus?: (seatId: string) => SeatStatus;
  /** Booking mode: called when an available (or your own) seat is clicked. */
  onSeatPick?: (seatId: string) => void;
  /** Change when seat statuses change, so memoised sections re-render. */
  statusVersion?: number | string;
  /** Booking mode: standing places left per standing section. */
  standingLeft?: Record<string, number>;
}

export type SeatStatus = 'available' | 'held' | 'mine' | 'sold';

const STATUS_LABEL: Record<SeatStatus, string> = {
  available: 'Available',
  held: 'Taken',
  mine: 'Your seat',
  sold: 'Sold',
};

type Drag = { id: string; dx: number; dy: number; pointerId: number };
type Paint = { sectionId: string; tool: 'remove' | 'accessible'; on: boolean };

const PALETTE_SIZE = 6;

export function SeatMapCanvas({
  map,
  editable = false,
  tool = 'select',
  selectedId = null,
  invalidIds,
  sectionColor,
  onSelect,
  onMove,
  onSeat,
  seatStatus,
  onSeatPick,
  statusVersion = 0,
  standingLeft,
}: CanvasProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<Drag | null>(null);
  const paint = useRef<Paint | null>(null);

  /** Converts a pointer position to seat-map coordinates. */
  function toMap(event: PointerEvent): { x: number; y: number } {
    const svg = svgRef.current!;
    const matrix = svg.getScreenCTM()!.inverse();
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix);
    return { x: point.x, y: point.y };
  }

  function startDrag(event: PointerEvent, section: Section) {
    if (!editable || tool !== 'select' || event.button !== 0) return;
    event.stopPropagation();
    onSelect?.(section.id);
    const p = toMap(event);
    drag.current = {
      id: section.id,
      dx: p.x - section.x,
      dy: p.y - section.y,
      pointerId: event.pointerId,
    };
    svgRef.current!.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event: PointerEvent) {
    const d = drag.current;
    if (!d || d.pointerId !== event.pointerId) return;
    const p = toMap(event);
    onMove?.(d.id, p.x - d.dx, p.y - d.dy);
  }

  function endPointer() {
    drag.current = null;
    paint.current = null;
  }

  function seatDown(event: PointerEvent, sectionId: string, key: string, state: SeatState) {
    if (!editable || tool === 'select' || event.button !== 0) return;
    event.stopPropagation();
    const on = tool === 'remove' ? state !== 'removed' : state !== 'accessible';
    paint.current = { sectionId, tool, on };
    onSeat?.(sectionId, key, tool, on);
  }

  function seatEnter(event: PointerEvent, sectionId: string, key: string) {
    const p = paint.current;
    if (!p || event.buttons !== 1 || p.sectionId !== sectionId) return;
    onSeat?.(sectionId, key, p.tool, p.on);
  }

  function onSectionKey(event: KeyboardEvent, section: Section) {
    if (!editable) return;
    const step = event.shiftKey ? 50 : 10;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const move = moves[event.key];
    if (move) {
      event.preventDefault();
      onSelect?.(section.id);
      onMove?.(section.id, section.x + move[0], section.y + move[1]);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onSelect?.(section.id);
    }
  }

  return (
    <svg
      ref={svgRef}
      className={`seatmap seatmap--${editable ? `edit-${tool}` : 'view'}`}
      viewBox={`0 0 ${map.width} ${map.height}`}
      role="img"
      aria-label="Seat map"
      onPointerMove={onPointerMove}
      onPointerUp={endPointer}
      onPointerCancel={endPointer}
      onPointerLeave={() => (paint.current = null)}
      onPointerDown={() => editable && tool === 'select' && onSelect?.(null)}
    >
      <rect className="seatmap-bg" x={0} y={0} width={map.width} height={map.height} />
      {map.stage && (
        <g className="seatmap-stage">
          <rect
            x={map.stage.x}
            y={map.stage.y}
            width={map.stage.width}
            height={map.stage.height}
            rx={6}
          />
          <text x={map.stage.x + map.stage.width / 2} y={map.stage.y + map.stage.height / 2}>
            {map.stage.label}
          </text>
        </g>
      )}
      {map.sections.map((section, index) => (
        <SectionShape
          key={section.id}
          section={section}
          colorIndex={sectionColor ? sectionColor(section, index) : index % PALETTE_SIZE}
          selected={section.id === selectedId}
          invalid={invalidIds?.has(section.id) ?? false}
          editable={editable}
          onPointerDown={startDrag}
          onKeyDown={onSectionKey}
          onSeatDown={seatDown}
          onSeatEnter={seatEnter}
          seatStatus={seatStatus}
          onSeatPick={onSeatPick}
          statusVersion={statusVersion}
          standingLeft={standingLeft?.[section.id]}
        />
      ))}
    </svg>
  );
}

type SeatState = 'normal' | 'removed' | 'accessible';

interface SectionShapeProps {
  section: Section;
  colorIndex: number | null;
  selected: boolean;
  invalid: boolean;
  editable: boolean;
  onPointerDown: (event: PointerEvent, section: Section) => void;
  onKeyDown: (event: KeyboardEvent, section: Section) => void;
  onSeatDown: (event: PointerEvent, sectionId: string, key: string, state: SeatState) => void;
  onSeatEnter: (event: PointerEvent, sectionId: string, key: string) => void;
  seatStatus?: (seatId: string) => SeatStatus;
  onSeatPick?: (seatId: string) => void;
  /** Not read; changes when statuses change so the memo re-renders. */
  statusVersion: number | string;
  standingLeft?: number;
}

const SectionShape = memo(function SectionShape({
  section,
  colorIndex,
  selected,
  invalid,
  editable,
  onPointerDown,
  onKeyDown,
  onSeatDown,
  onSeatEnter,
  seatStatus,
  onSeatPick,
  standingLeft,
}: SectionShapeProps) {
  const box = sectionBounds(section);
  const seats = useMemo(() => (section.kind === 'seated' ? gridSeats(section) : []), [section]);
  const removed = useMemo(
    () => new Set(section.kind === 'seated' ? section.removedSeats : []),
    [section],
  );

  // Keyboard seat picking. The section is a single Tab stop (roving tabindex):
  // arrow keys move between seats as they appear on screen, Home/End jump to
  // the ends of the row, Enter or Space picks.
  const keyboard = onSeatPick !== undefined && !editable;
  const grid = useMemo(() => {
    const rows = new Map<string, Seat[]>();
    for (const seat of seats) {
      if (removed.has(seat.key)) continue;
      rows.set(seat.row, [...(rows.get(seat.row) ?? []), seat]);
    }
    return [...rows.values()].map((row) => row.sort((a, b) => a.x - b.x));
  }, [seats, removed]);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const tabKey = focusKey ?? grid[0]?.[0]?.key ?? null;

  function onSeatKeyDown(event: KeyboardEvent, seat: Seat, pickable: boolean) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      event.stopPropagation();
      if (pickable) onSeatPick?.(seat.id);
      return;
    }
    const r = grid.findIndex((row) => row.some((s) => s.key === seat.key));
    if (r < 0) return;
    const c = grid[r]!.findIndex((s) => s.key === seat.key);
    // Up/down keep roughly the same horizontal position in rows of different lengths.
    const nearest = (row: Seat[]) =>
      row.reduce(
        (best, s) => (Math.abs(s.x - seat.x) < Math.abs(best.x - seat.x) ? s : best),
        row[0]!,
      );
    const target = {
      ArrowLeft: grid[r]![c - 1],
      ArrowRight: grid[r]![c + 1],
      ArrowUp: grid[r - 1] ? nearest(grid[r - 1]!) : undefined,
      ArrowDown: grid[r + 1] ? nearest(grid[r + 1]!) : undefined,
      Home: grid[r]![0],
      End: grid[r]!.at(-1),
    }[event.key];
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    setFocusKey(target.key);
    const svg = (event.currentTarget as SVGElement).ownerSVGElement;
    svg?.querySelector<SVGElement>(`[data-seat-id="${target.id}"]`)?.focus();
  }

  const className = [
    'seatmap-section',
    `seatmap-color-${colorIndex === null ? 'none' : colorIndex % PALETTE_SIZE}`,
    selected && 'is-selected',
    invalid && 'is-invalid',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <g
      className={className}
      tabIndex={editable ? 0 : undefined}
      role={editable ? 'button' : keyboard && section.kind === 'seated' ? 'group' : undefined}
      aria-label={
        editable
          ? `${section.name}, use arrow keys to move`
          : keyboard && section.kind === 'seated'
            ? `${section.name} seats. Use the arrow keys to move between seats and Enter to pick one.`
            : undefined
      }
      aria-pressed={editable ? selected : undefined}
      onKeyDown={(e) => onKeyDown(e, section)}
      // On the group so a section can be grabbed by its seats too; seat
      // handlers stop propagation when a painting tool is active.
      onPointerDown={(e) => onPointerDown(e, section)}
    >
      <rect
        className="seatmap-section-hit"
        x={box.x}
        y={box.y}
        width={box.width}
        height={box.height}
        rx={4}
      />
      <text
        className="seatmap-section-label"
        x={box.x + box.width / 2}
        y={box.y + SECTION_LABEL_HEIGHT / 2 + 1}
      >
        {section.name}
      </text>

      {section.kind === 'ga' ? (
        <g pointerEvents="none">
          <rect
            className="seatmap-ga"
            x={section.x}
            y={section.y + SECTION_LABEL_HEIGHT}
            width={section.width}
            height={section.height}
            rx={6}
          />
          <text
            className="seatmap-ga-label"
            x={section.x + section.width / 2}
            y={section.y + SECTION_LABEL_HEIGHT + section.height / 2}
          >
            {standingLeft === undefined
              ? `${section.capacity.toLocaleString()} standing`
              : standingLeft === 0
                ? 'Sold out'
                : `${standingLeft.toLocaleString()} left`}
          </text>
        </g>
      ) : (
        <>
          {Array.from({ length: section.rows }, (_, r) => (
            <text
              key={r}
              className="seatmap-row-label"
              x={section.x + SEAT_SPACING / 2}
              y={section.y + SECTION_LABEL_HEIGHT + r * SEAT_SPACING + SEAT_SPACING / 2}
              pointerEvents="none"
            >
              {rowLabel(section, r)}
            </text>
          ))}
          {seats.map((seat) => {
            const state: SeatState = removed.has(seat.key)
              ? 'removed'
              : seat.accessible
                ? 'accessible'
                : 'normal';
            if (state === 'removed' && !editable) return null;
            const status = seatStatus?.(seat.id);
            const pickable =
              onSeatPick !== undefined && (status === 'available' || status === 'mine');
            return (
              <circle
                key={seat.key}
                className={[
                  'seat',
                  `seat--${state}`,
                  status && `status--${status}`,
                  pickable && 'is-pickable',
                ]
                  .filter(Boolean)
                  .join(' ')}
                cx={seat.x}
                cy={seat.y}
                r={SEAT_RADIUS}
                data-seat-id={seat.id}
                onPointerDown={(e) => onSeatDown(e, section.id, seat.key, state)}
                onPointerEnter={(e) => onSeatEnter(e, section.id, seat.key)}
                onClick={pickable ? () => onSeatPick(seat.id) : undefined}
                {...(keyboard && {
                  role: 'button',
                  tabIndex: seat.key === tabKey ? 0 : -1,
                  'aria-label': `Row ${seat.row}, seat ${seat.number}${seat.accessible ? ', accessible' : ''}, ${status ? STATUS_LABEL[status].toLowerCase() : 'available'}`,
                  'aria-pressed': status === 'mine',
                  'aria-disabled': !pickable,
                  onKeyDown: (e: KeyboardEvent) => onSeatKeyDown(e, seat, pickable),
                  onFocus: () => setFocusKey(seat.key),
                })}
              >
                <title>{`${section.name} · Row ${seat.row} · Seat ${seat.number}${state === 'accessible' ? ' · Accessible' : ''}${state === 'removed' ? ' · Removed' : ''}${status ? ` · ${STATUS_LABEL[status]}` : ''}`}</title>
              </circle>
            );
          })}
        </>
      )}
    </g>
  );
});
