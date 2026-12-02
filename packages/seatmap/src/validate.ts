import {
  gridSeats,
  rectsOverlap,
  sectionBounds,
  sectionCapacity,
  stageBounds,
  type Rect,
} from './geometry.js';
import { LIMITS, seatMapShape, type SeatMap } from './schema.js';

export interface LayoutIssue {
  /** Path into the seat map, e.g. ['sections', 2, 'removedSeats']. */
  path: (string | number)[];
  message: string;
}

/**
 * Rules the structural schema cannot express: unique ids and names, sections
 * inside the canvas and not overlapping each other or the stage, seat
 * exceptions that point at real seats, and the total seat limit.
 */
export function layoutIssues(map: SeatMap): LayoutIssue[] {
  const issues: LayoutIssue[] = [];
  const ids = new Map<string, number>();
  const names = new Map<string, number>();
  const bounds: Rect[] = [];
  let seated = 0;

  map.sections.forEach((section, i) => {
    const at = (...rest: (string | number)[]) => ['sections', i, ...rest];

    const firstId = ids.get(section.id);
    if (firstId !== undefined)
      issues.push({ path: at('id'), message: `Duplicate section id "${section.id}"` });
    else ids.set(section.id, i);

    const nameKey = section.name.toLowerCase();
    if (names.has(nameKey))
      issues.push({
        path: at('name'),
        message: `Another section is already named "${section.name}"`,
      });
    else names.set(nameKey, i);

    const box = sectionBounds(section);
    bounds.push(box);
    if (box.x + box.width > map.width || box.y + box.height > map.height) {
      issues.push({ path: at(), message: `"${section.name}" extends past the edge of the map` });
    }
    if (map.stage && rectsOverlap(box, stageBounds(map.stage))) {
      issues.push({ path: at(), message: `"${section.name}" overlaps the stage` });
    }
    for (let j = 0; j < i; j++) {
      if (rectsOverlap(box, bounds[j]!)) {
        issues.push({
          path: at(),
          message: `"${section.name}" overlaps "${map.sections[j]!.name}"`,
        });
      }
    }

    if (section.kind === 'seated') {
      const valid = new Set(gridSeats(section).map((seat) => seat.key));
      const unknown = [...section.removedSeats, ...section.accessibleSeats].filter(
        (key) => !valid.has(key),
      );
      if (unknown.length > 0) {
        issues.push({
          path: at('removedSeats'),
          message: `"${section.name}" lists seats that are not in the grid: ${unknown.slice(0, 5).join(', ')}${unknown.length > 5 ? '…' : ''}`,
        });
      }
      seated += sectionCapacity(section);
    }
  });

  if (map.stage) {
    const s = stageBounds(map.stage);
    if (s.x + s.width > map.width || s.y + s.height > map.height) {
      issues.push({ path: ['stage'], message: 'The stage extends past the edge of the map' });
    }
  }

  if (seated > LIMITS.seats) {
    issues.push({
      path: ['sections'],
      message: `A venue can have at most ${LIMITS.seats.toLocaleString('en')} seats`,
    });
  }

  return issues;
}

/** Full validation: structure plus layout rules. Use with `.parse` / `.safeParse`. */
export const seatMapSchema = seatMapShape.superRefine((map, ctx) => {
  for (const issue of layoutIssues(map)) {
    ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
  }
});

export type ValidationResult =
  { success: true; data: SeatMap } | { success: false; issues: LayoutIssue[] };

/** Convenience wrapper returning plain issues, for UIs. */
export function validateSeatMap(input: unknown): ValidationResult {
  const result = seatMapSchema.safeParse(input);
  if (result.success) return { success: true, data: result.data };
  return {
    success: false,
    issues: result.error.issues.map((issue) => ({
      path: issue.path.map((p) => (typeof p === 'symbol' ? String(p) : p)),
      message: issue.message,
    })),
  };
}
