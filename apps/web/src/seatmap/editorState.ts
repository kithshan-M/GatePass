import {
  gridSeats,
  rectsOverlap,
  sectionBounds,
  stageBounds,
  type GaSection,
  type Rect,
  type SeatMap,
  type SeatedSection,
  type Section,
  type Stage,
} from '@gatepass/seatmap';

/** How clicks on seats behave in the editor. */
export type Tool = 'select' | 'remove' | 'accessible';

export type EditorAction =
  | { type: 'reset'; map: SeatMap }
  | { type: 'addSection'; section: Section }
  | { type: 'updateSection'; id: string; patch: Partial<SeatedSection> | Partial<GaSection> }
  | { type: 'deleteSection'; id: string }
  | { type: 'moveSection'; id: string; x: number; y: number }
  | { type: 'setSeat'; sectionId: string; key: string; tool: 'remove' | 'accessible'; on: boolean }
  | { type: 'setStage'; stage: Stage | null }
  | { type: 'setCanvas'; width: number; height: number };

const SNAP = 10;
export const snap = (value: number) => Math.max(0, Math.round(value / SNAP) * SNAP);

const toggleIn = (list: string[], key: string, on: boolean) =>
  on ? (list.includes(key) ? list : [...list, key]) : list.filter((k) => k !== key);

export function editorReducer(map: SeatMap, action: EditorAction): SeatMap {
  switch (action.type) {
    case 'reset':
      return action.map;
    case 'addSection':
      return { ...map, sections: [...map.sections, action.section] };
    case 'updateSection':
      return {
        ...map,
        sections: map.sections.map((s) =>
          s.id === action.id ? pruneSeatLists({ ...s, ...action.patch } as Section) : s,
        ),
      };
    case 'deleteSection':
      return { ...map, sections: map.sections.filter((s) => s.id !== action.id) };
    case 'moveSection':
      return {
        ...map,
        sections: map.sections.map((s) =>
          s.id === action.id ? { ...s, x: snap(action.x), y: snap(action.y) } : s,
        ),
      };
    case 'setSeat':
      return {
        ...map,
        sections: map.sections.map((s) => {
          if (s.id !== action.sectionId || s.kind !== 'seated') return s;
          if (action.tool === 'remove') {
            // A removed seat cannot also be accessible.
            return {
              ...s,
              removedSeats: toggleIn(s.removedSeats, action.key, action.on),
              accessibleSeats: action.on
                ? s.accessibleSeats.filter((k) => k !== action.key)
                : s.accessibleSeats,
            };
          }
          if (s.removedSeats.includes(action.key)) return s;
          return { ...s, accessibleSeats: toggleIn(s.accessibleSeats, action.key, action.on) };
        }),
      };
    case 'setStage':
      return { ...map, stage: action.stage };
    case 'setCanvas':
      return { ...map, width: action.width, height: action.height };
  }
}

/**
 * After a grid change (fewer rows, different labels), drop removed/accessible
 * entries that no longer match a seat so the map stays valid.
 */
function pruneSeatLists(section: Section): Section {
  if (section.kind !== 'seated') return section;
  const valid = new Set(gridSeats(section).map((seat) => seat.key));
  return {
    ...section,
    removedSeats: section.removedSeats.filter((key) => valid.has(key)),
    accessibleSeats: section.accessibleSeats.filter((key) => valid.has(key)),
  };
}

/** A section id not used yet, derived from a base like "section" → "section-3". */
export function nextSectionId(map: SeatMap, base: string): string {
  const used = new Set(map.sections.map((s) => s.id));
  for (let n = map.sections.length + 1; ; n++) {
    const id = `${base}-${n}`;
    if (!used.has(id)) return id;
  }
}

export function nextSectionName(map: SeatMap, base: string): string {
  const used = new Set(map.sections.map((s) => s.name.toLowerCase()));
  for (let n = map.sections.length + 1; ; n++) {
    const name = `${base} ${n}`;
    if (!used.has(name.toLowerCase())) return name;
  }
}

/**
 * First free position (scanning rows top to bottom) where the section fits
 * inside the canvas without touching the stage or another section.
 */
export function findFreeSpot(map: SeatMap, section: Section): { x: number; y: number } {
  const occupied: Rect[] = map.sections.map(sectionBounds);
  if (map.stage) occupied.push(stageBounds(map.stage));
  const gap = 20;
  const padded = (r: Rect): Rect => ({
    x: r.x - gap,
    y: r.y - gap,
    width: r.width + gap * 2,
    height: r.height + gap * 2,
  });

  for (let y = gap; y < map.height; y += SNAP * 2) {
    for (let x = gap; x < map.width; x += SNAP * 2) {
      const box = sectionBounds({ ...section, x, y });
      if (box.x + box.width > map.width || box.y + box.height > map.height) continue;
      if (!occupied.some((r) => rectsOverlap(box, padded(r)))) return { x, y };
    }
  }
  return { x: 0, y: 0 };
}

export function newSeatedSection(map: SeatMap): SeatedSection {
  const section: SeatedSection = {
    kind: 'seated',
    id: nextSectionId(map, 'section'),
    name: nextSectionName(map, 'Section'),
    x: 0,
    y: 0,
    rows: 5,
    seatsPerRow: 10,
    rowLabels: 'alpha',
    firstRow: 1,
    firstSeat: 1,
    seatOrder: 'ltr',
    removedSeats: [],
    accessibleSeats: [],
  };
  return { ...section, ...findFreeSpot(map, section) };
}

export function newGaSection(map: SeatMap): GaSection {
  const section: GaSection = {
    kind: 'ga',
    id: nextSectionId(map, 'ga'),
    name: nextSectionName(map, 'Standing'),
    x: 0,
    y: 0,
    width: 200,
    height: 120,
    capacity: 200,
  };
  return { ...section, ...findFreeSpot(map, section) };
}
