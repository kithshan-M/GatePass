import type { GaSection, SeatMap, SeatedSection, Section, Stage } from './schema.js';

/** Distance between seat centres, in canvas units. */
export const SEAT_SPACING = 24;
export const SEAT_RADIUS = 9;
/** Height reserved above a section for its name. */
export const SECTION_LABEL_HEIGHT = 20;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Seat {
  /** Globally unique within the seat map: `<sectionId>/<row>-<number>`. */
  id: string;
  sectionId: string;
  /** Unique within the section: `<row>-<number>`. */
  key: string;
  row: string;
  number: number;
  /** Centre point. */
  x: number;
  y: number;
  accessible: boolean;
}

/** 1 → A, 26 → Z, 27 → AA, 28 → AB (spreadsheet-style). */
export function alphaLabel(index: number): string {
  let label = '';
  let n = index;
  while (n > 0) {
    const rem = (n - 1) % 26;
    label = String.fromCharCode(65 + rem) + label;
    n = Math.floor((n - 1) / 26);
  }
  return label;
}

export function rowLabel(section: SeatedSection, rowIndex: number): string {
  const n = section.firstRow + rowIndex;
  return section.rowLabels === 'alpha' ? alphaLabel(n) : String(n);
}

export function seatKey(row: string, number: number): string {
  return `${row}-${number}`;
}

export function seatId(sectionId: string, key: string): string {
  return `${sectionId}/${key}`;
}

/**
 * Bounding box of a section, including its name label above and, for seated
 * sections, one column on the left for row labels.
 */
export function sectionBounds(section: Section): Rect {
  if (section.kind === 'ga') {
    return {
      x: section.x,
      y: section.y,
      width: section.width,
      height: section.height + SECTION_LABEL_HEIGHT,
    };
  }
  return {
    x: section.x,
    y: section.y,
    width: (section.seatsPerRow + 1) * SEAT_SPACING,
    height: section.rows * SEAT_SPACING + SECTION_LABEL_HEIGHT,
  };
}

/** Every position in the grid, including removed seats (for the editor). */
export function gridSeats(section: SeatedSection): Seat[] {
  const accessible = new Set(section.accessibleSeats);
  const seats: Seat[] = [];
  for (let r = 0; r < section.rows; r++) {
    const row = rowLabel(section, r);
    for (let c = 0; c < section.seatsPerRow; c++) {
      const offset = section.seatOrder === 'ltr' ? c : section.seatsPerRow - 1 - c;
      const number = section.firstSeat + offset;
      const key = seatKey(row, number);
      seats.push({
        id: seatId(section.id, key),
        sectionId: section.id,
        key,
        row,
        number,
        x: section.x + (c + 1) * SEAT_SPACING + SEAT_SPACING / 2,
        y: section.y + SECTION_LABEL_HEIGHT + r * SEAT_SPACING + SEAT_SPACING / 2,
        accessible: accessible.has(key),
      });
    }
  }
  return seats;
}

/** The sellable seats of a section (removed seats excluded). */
export function expandSection(section: SeatedSection): Seat[] {
  const removed = new Set(section.removedSeats);
  return gridSeats(section).filter((seat) => !removed.has(seat.key));
}

export function expandSeatMap(map: SeatMap): Seat[] {
  return map.sections.flatMap((section) =>
    section.kind === 'seated' ? expandSection(section) : [],
  );
}

export function sectionCapacity(section: Section): number {
  if (section.kind === 'ga') return section.capacity;
  const grid = section.rows * section.seatsPerRow;
  const valid = new Set(gridSeats(section).map((seat) => seat.key));
  const removed = new Set(section.removedSeats.filter((key) => valid.has(key)));
  return grid - removed.size;
}

export interface CapacitySummary {
  seated: number;
  standing: number;
  total: number;
}

export function seatMapCapacity(map: SeatMap): CapacitySummary {
  let seated = 0;
  let standing = 0;
  for (const section of map.sections) {
    if (section.kind === 'ga') standing += section.capacity;
    else seated += sectionCapacity(section);
  }
  return { seated, standing, total: seated + standing };
}

export function stageBounds(stage: Stage): Rect {
  return { x: stage.x, y: stage.y, width: stage.width, height: stage.height };
}

export function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

export function isGa(section: Section): section is GaSection {
  return section.kind === 'ga';
}
