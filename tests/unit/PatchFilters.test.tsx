import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { PatchPicker, type PatchPickerFilters } from '@/components/PatchPicker';
import { blockModelOptions, effectIdsNamed, type PatchGear } from '@/core/patchGear';

const names = Array.from({ length: 256 }, (_unused, slot) => `Patch ${slot}`);
const AMP = 3;

/** Gear with the AMP block on (or off) holding the named model. */
function gearWith(model: string, on = true): PatchGear {
  const ids = new Array<number>(11).fill(0);
  ids[AMP] = effectIdsNamed(model)[0];
  return { ids, on: on ? 1 << AMP : 0 };
}

const [ampA, ampB] = blockModelOptions(AMP).map((o) => o.name);

function filtersWith(extra: Partial<PatchPickerFilters> = {}): PatchPickerFilters {
  const gear = new Array<PatchGear | null>(256).fill(null);
  gear[0] = gearWith(ampA);
  gear[1] = gearWith(ampB);
  gear[2] = gearWith(ampA, false);
  gear[5] = gearWith(ampA);
  return {
    favourites: new Set([1, 5]),
    lists: [{ id: 'L1', name: 'Gig', slots: new Set([5, 9]) }],
    gear,
    onToggleFavourite: vi.fn(),
    ...extra,
  };
}

function setup(filters = filtersWith()) {
  const onSelect = vi.fn();
  const utils = render(
    <PatchPicker
      presetNames={names}
      namesLoadProgress={256}
      currentSlot={0}
      selected={null}
      onSelect={onSelect}
      filters={filters}
    />,
  );
  const shownSlots = () => [...utils.container.querySelectorAll<HTMLElement>('.pp-row')].map((r) => Number(r.dataset.slot));
  return { onSelect, filters, shownSlots, ...utils };
}

function openFilters() {
  const toggle = screen.getByRole('button', { name: /^FILTERS/ });
  if (toggle.getAttribute('aria-expanded') !== 'true') fireEvent.click(toggle);
}
function addGear(block: string, model: string) {
  openFilters();
  fireEvent.change(screen.getByLabelText('Gear block'), { target: { value: String(['PRE', 'WAH', 'DST', 'AMP'].indexOf(block)) } });
  fireEvent.change(screen.getByLabelText('Gear model'), { target: { value: model } });
  fireEvent.click(screen.getByRole('button', { name: 'ADD' }));
}

afterEach(cleanup);

describe('PatchPicker filters', () => {
  it('shows every patch and "256 of 256" until a filter is on', () => {
    const { shownSlots } = setup();
    expect(shownSlots()).toHaveLength(256);
    expect(screen.getByText('256 of 256')).toBeTruthy();
  });

  it('narrows live by the favourites toggle', () => {
    const { shownSlots } = setup();
    fireEvent.click(screen.getByRole('button', { name: /FAVOURITES/ }));
    expect(shownSlots()).toEqual([1, 5]);
    expect(screen.getByText('2 of 256')).toBeTruthy();
  });

  it('combines text, favourite and gear clauses', () => {
    const { shownSlots } = setup();
    addGear('AMP', ampA);
    expect(shownSlots()).toEqual([0, 5]); // slot 2 has the amp switched off
    fireEvent.click(screen.getByRole('button', { name: /FAVOURITES/ }));
    expect(shownSlots()).toEqual([5]);
    fireEvent.change(screen.getByLabelText('Search patches'), { target: { value: 'Patch 5' } });
    expect(shownSlots()).toEqual([5]);
    fireEvent.change(screen.getByLabelText('Search patches'), { target: { value: 'Patch 0' } });
    expect(shownSlots()).toEqual([]);
    expect(screen.getByText('No patches match these filters.')).toBeTruthy();
  });

  it('counts a switched-off block only when asked', () => {
    const { shownSlots } = setup();
    addGear('AMP', ampA);
    fireEvent.click(screen.getByLabelText('include switched-off blocks'));
    expect(shownSlots()).toEqual([0, 2, 5]);
  });

  it('filters by set list and says how many patches are not read yet', () => {
    const { shownSlots } = setup();
    openFilters();
    fireEvent.change(screen.getByLabelText('IN SET LIST'), { target: { value: 'L1' } });
    expect(shownSlots()).toEqual([5, 9]);
    fireEvent.change(screen.getByLabelText('IN SET LIST'), { target: { value: 'any' } });
    expect(shownSlots()).toEqual([5, 9]);
    addGear('AMP', '');
    expect(shownSlots()).toEqual([5]);
    expect(screen.getByText('252 patches not read yet')).toBeTruthy();
  });

  it('removes a clause through its chip and everything through CLEAR FILTERS', () => {
    const { shownSlots } = setup();
    addGear('AMP', ampB);
    expect(shownSlots()).toEqual([1]);
    fireEvent.click(screen.getByRole('button', { name: `Remove filter AMP: ${ampB}` }));
    expect(shownSlots()).toHaveLength(256);
    fireEvent.click(screen.getByRole('button', { name: /FAVOURITES/ }));
    fireEvent.change(screen.getByLabelText('Search patches'), { target: { value: 'zzz' } });
    fireEvent.click(screen.getByRole('button', { name: 'CLEAR FILTERS' }));
    expect(shownSlots()).toHaveLength(256);
    expect((screen.getByLabelText('Search patches') as HTMLInputElement).value).toBe('');
  });

  it('composes with the bank rail, and a search still overrides the rail', () => {
    const { shownSlots } = setup();
    fireEvent.click(screen.getByRole('button', { name: /FAVOURITES/ }));
    fireEvent.click(screen.getByRole('button', { name: /BANK 02/ })); // slots 4-7: only 5 is a favourite
    expect(shownSlots()).toEqual([5]);
    fireEvent.change(screen.getByLabelText('Search patches'), { target: { value: 'Patch' } });
    expect(shownSlots()).toEqual([1, 5]);
  });

  it('shows no heading for a bank without a visible row', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: /FAVOURITES/ }));
    const headings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(headings).toEqual(['BANK 01', 'BANK 02']);
  });
});

describe('PatchPicker stars', () => {
  it('has one star per row, labelled by state', () => {
    setup();
    expect(screen.getAllByRole('button', { name: 'Remove favourite' })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Favourite' })).toHaveLength(254);
  });

  it('toggles a favourite without selecting or activating the row', () => {
    const { onSelect, filters } = setup();
    const row = document.querySelector('.pp-row[data-slot="3"]')!.closest('.pp-line') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Favourite' }));
    expect(filters.onToggleFavourite).toHaveBeenCalledWith(3);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('cannot be pressed while the host holds them', () => {
    setup(filtersWith({ starsDisabled: true }));
    const star = screen.getAllByRole('button', { name: 'Favourite' })[0] as HTMLButtonElement;
    expect(star.disabled).toBe(true);
  });

  it('does not appear without the filters prop', () => {
    render(<PatchPicker presetNames={names} namesLoadProgress={256} currentSlot={0} selected={null} onSelect={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Favourite' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Patch filters' })).toBeNull();
  });
});

describe('PatchPicker gear search', () => {
  const search = (value: string) => fireEvent.change(screen.getByLabelText('Search patches'), { target: { value } });

  it('lists gear-only matches in their own group after the name matches, with a tag', () => {
    const { shownSlots, container } = setup();
    search(ampB);
    expect(shownSlots()).toEqual([1]);
    expect(screen.getByRole('heading', { name: `USES “${ampB}”` })).toBeTruthy();
    expect(container.querySelector('.pp-gear-tag')?.textContent).toContain(`AMP · ${ampB}`);
  });

  it('keeps a patch that matches by name in the name group, before the gear group', () => {
    const own = [...names];
    own[7] = `${ampB} Lead`;
    const filters = filtersWith();
    const utils = render(
      <PatchPicker presetNames={own} namesLoadProgress={256} currentSlot={0} selected={null} onSelect={vi.fn()} filters={filters} />,
    );
    search(ampB);
    const slots = [...utils.container.querySelectorAll<HTMLElement>('.pp-row')].map((r) => Number(r.dataset.slot));
    expect(slots).toEqual([7, 1]);
    expect(utils.container.querySelectorAll('.pp-gear-tag')).toHaveLength(1);
  });

  it('does not search gear with fewer than 3 characters, and still matches slot labels', () => {
    const { shownSlots } = setup();
    search('am');
    expect(shownSlots()).toEqual([]);
    search('63b');
    expect(shownSlots()).toEqual([249]);
  });

  it('says unread patches are not searched', () => {
    setup();
    search(ampA);
    expect(screen.getByText('252 patches not read yet')).toBeTruthy();
    search('ab');
    expect(screen.queryByText(/not read yet/)).toBeNull();
  });

  it('applies an incoming gear request as a chip that CLEAR FILTERS removes', () => {
    const request = { block: AMP, model: ampA, nonce: 1 };
    const { shownSlots, rerender } = setup();
    rerender(
      <PatchPicker
        presetNames={names} namesLoadProgress={256} currentSlot={0} selected={null} onSelect={vi.fn()}
        filters={filtersWith()} incomingGear={request}
      />,
    );
    expect(screen.getByRole('button', { name: `Remove filter AMP: ${ampA}` })).toBeTruthy();
    expect(shownSlots()).toEqual([0, 5]);
    fireEvent.click(screen.getByRole('button', { name: 'CLEAR FILTERS' }));
    expect(shownSlots()).toHaveLength(256);
    rerender(
      <PatchPicker
        presetNames={names} namesLoadProgress={256} currentSlot={0} selected={null} onSelect={vi.fn()}
        filters={filtersWith()} incomingGear={{ ...request, nonce: 2 }}
      />,
    );
    expect(shownSlots()).toEqual([0, 5]);
  });
});
