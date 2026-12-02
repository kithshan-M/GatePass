import { emptySeatMap, validateSeatMap, type SeatedSection } from '@gatepass/seatmap';
import { describe, expect, it } from 'vitest';
import { editorReducer, newGaSection, newSeatedSection } from './editorState';

describe('seat map editor state', () => {
  it('places new sections in free space so the map stays valid', () => {
    let map = emptySeatMap();
    for (let i = 0; i < 4; i++) {
      map = editorReducer(map, { type: 'addSection', section: newSeatedSection(map) });
    }
    map = editorReducer(map, { type: 'addSection', section: newGaSection(map) });

    expect(map.sections.map((s) => s.id)).toEqual([
      'section-1',
      'section-2',
      'section-3',
      'section-4',
      'ga-5',
    ]);
    expect(validateSeatMap(map)).toMatchObject({ success: true });
  });

  it('never reuses an id after a section is deleted', () => {
    let map = emptySeatMap();
    map = editorReducer(map, { type: 'addSection', section: newSeatedSection(map) });
    map = editorReducer(map, { type: 'addSection', section: newSeatedSection(map) });
    map = editorReducer(map, { type: 'deleteSection', id: 'section-1' });
    expect(newSeatedSection(map).id).toBe('section-3');
  });

  it('snaps moved sections to the grid', () => {
    let map = emptySeatMap();
    map = editorReducer(map, { type: 'addSection', section: newSeatedSection(map) });
    map = editorReducer(map, { type: 'moveSection', id: 'section-1', x: 123, y: 456 });
    expect(map.sections[0]).toMatchObject({ x: 120, y: 460 });
  });

  it('keeps removed and accessible seats mutually exclusive', () => {
    let map = emptySeatMap();
    map = editorReducer(map, { type: 'addSection', section: newSeatedSection(map) });
    const seat = { type: 'setSeat', sectionId: 'section-1', key: 'A-1' } as const;

    map = editorReducer(map, { ...seat, tool: 'accessible', on: true });
    map = editorReducer(map, { ...seat, tool: 'remove', on: true });
    let section = map.sections[0] as SeatedSection;
    expect(section.removedSeats).toEqual(['A-1']);
    expect(section.accessibleSeats).toEqual([]);

    // Removed seats can't be made accessible until restored.
    map = editorReducer(map, { ...seat, tool: 'accessible', on: true });
    section = map.sections[0] as SeatedSection;
    expect(section.accessibleSeats).toEqual([]);
  });

  it('drops seat exceptions that fall outside a shrunk grid', () => {
    let map = emptySeatMap();
    map = editorReducer(map, { type: 'addSection', section: newSeatedSection(map) });
    for (const key of ['A-1', 'E-10']) {
      map = editorReducer(map, {
        type: 'setSeat',
        sectionId: 'section-1',
        key,
        tool: 'remove',
        on: true,
      });
    }
    map = editorReducer(map, { type: 'updateSection', id: 'section-1', patch: { rows: 2 } });
    expect((map.sections[0] as SeatedSection).removedSeats).toEqual(['A-1']);
    expect(validateSeatMap(map)).toMatchObject({ success: true });
  });
});
