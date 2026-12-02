import { emptySeatMap, type SeatMap } from '@gatepass/seatmap';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SeatMapEditor } from './SeatMapEditor';

afterEach(cleanup);

function setup() {
  const onSave = vi.fn(async (map: SeatMap) => map);
  render(<SeatMapEditor initialMap={emptySeatMap()} onSave={onSave} onReload={() => {}} />);
  return { onSave };
}

const capacity = () => screen.getByText('capacity').parentElement!.textContent;

describe('SeatMapEditor', () => {
  it('adds sections, updates capacity and saves', async () => {
    const { onSave } = setup();
    const save = screen.getByRole('button', { name: 'Save seat map' });
    expect((save as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '+ Seated section' }));
    fireEvent.click(screen.getByRole('button', { name: '+ Standing area' }));
    expect(capacity()).toContain('250 capacity');
    expect(screen.getByText('Unsaved changes')).toBeTruthy();

    fireEvent.click(save);
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0]![0].sections.map((s) => s.kind)).toEqual(['seated', 'ga']);
  });

  it('blocks saving while the layout has problems', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: '+ Seated section' }));
    fireEvent.click(screen.getByRole('button', { name: '+ Seated section' }));

    // Move section 2 onto section 1 with the keyboard.
    const second = screen.getByRole('button', { name: /^Section 2, use arrow keys/ });
    for (let i = 0; i < 20; i++) fireEvent.keyDown(second, { key: 'ArrowLeft', shiftKey: true });
    for (let i = 0; i < 20; i++) fireEvent.keyDown(second, { key: 'ArrowUp', shiftKey: true });

    expect(screen.getByRole('list', { name: 'Problems to fix before saving' }).textContent).toMatch(
      /overlaps/,
    );
    expect(
      (screen.getByRole('button', { name: 'Save seat map' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('edits the selected section from the side panel', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: '+ Seated section' }));
    fireEvent.change(screen.getByLabelText('Rows'), { target: { value: '2' } });
    expect(capacity()).toContain('20 capacity');
  });
});
