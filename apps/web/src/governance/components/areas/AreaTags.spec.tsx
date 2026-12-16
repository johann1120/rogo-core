// @vitest-environment jsdom

import type { FunctionalArea, RepositoryFunctionalAreas } from '@rogo/api-schemas';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type AreaAssignment, AreaTags } from './AreaTags';

afterEach(cleanup);

const REPO = '0b6f8f6e-1d5c-4f7e-9a39-6f1f7c2a0004';

function area(id: string, name: string, purpose: string): FunctionalArea {
  return {
    id,
    name,
    purpose,
    features: [],
    // Plan step 2.2 (functional-area-hierarchy): every folder naming it, and its former ids.
    dirs: [id],
    parent: null,
    depth: 0,
    crossCutting: false,
    formerly: [],
  };
}

const MAP: RepositoryFunctionalAreas = {
  repositoryId: REPO,
  repositoryName: 'ledgerly',
  hasCodeMap: true,
  areas: [
    area('invoicing', 'Invoices', 'Billing'),
    area('dashboard', 'Dashboard', 'What you are owed'),
    area('reports', 'Reports', 'Monthly statements'),
  ],
  warnings: [],
  refreshedAt: '2026-09-27T10:00:00.000Z',
};

const PRIMARY: AreaAssignment = {
  area: 'invoicing',
  role: 'primary',
  reason: 'where invoices live',
};
const TOUCHED: AreaAssignment = { area: 'dashboard', role: 'touched', reason: 'the total moves' };
const CLASSIFIED: AreaAssignment[] = [PRIMARY, TOUCHED];

function chips(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[data-slot="functional-area-chip"]')];
}

describe('AreaTags', () => {
  it('shows the areas under their human names, primary first', () => {
    render(<AreaTags areas={[TOUCHED, PRIMARY]} repositoryId={REPO} repositories={[MAP]} />);
    const [first, second] = chips();
    expect(first?.textContent).toContain('Invoices');
    expect(first?.dataset['primary']).toBe('true');
    expect(first?.title).toContain('Primary — where invoices live');
    expect(second?.textContent).toBe('Dashboard');
    expect(second?.title).toContain('Touched — the total moves');
  });

  it('falls back to the raw id when the map is unavailable', () => {
    render(<AreaTags areas={CLASSIFIED} repositoryId={REPO} />);
    expect(screen.getByText('invoicing')).toBeTruthy();
    expect(chips().every((chip) => chip.dataset['stale'] === undefined)).toBe(true);
  });

  it('shows the analyst’s `unmapped` by name, not as an area that has gone', () => {
    render(
      <AreaTags
        areas={[{ area: 'unmapped', role: 'primary', reason: 'no map yet' }]}
        repositoryId={REPO}
        repositories={[MAP]}
      />,
    );
    expect(screen.getByText('Unmapped')).toBeTruthy();
    expect(chips()[0]?.dataset['stale']).toBeUndefined();
  });

  it('says so when nothing has classified the request yet', () => {
    render(<AreaTags areas={[]} repositoryId={REPO} />);
    // functional-area-hierarchy 4.5: "functional areas", never "areas" alone.
    expect(screen.getByTestId('area-tags-empty').textContent).toBe(
      'Functional areas: not classified yet',
    );
  });

  // functional-area-hierarchy 4.5: a CR filed at any depth — its chip names it, the hover carries
  // the path from the top of the map; the editor's words say "functional area".
  it('shows a deep functional area by name, its path on hover', async () => {
    const user = userEvent.setup();
    const deep: RepositoryFunctionalAreas = {
      ...MAP,
      areas: [
        ...MAP.areas,
        { ...area('payments', 'Payments', 'Taking money'), parent: 'invoicing', depth: 1 },
        { ...area('refunds', 'Refunds', 'Giving it back'), parent: 'payments', depth: 2 },
      ],
    };
    render(
      <AreaTags
        areas={[{ area: 'refunds', role: 'primary', reason: 'r' }]}
        repositoryId={REPO}
        repositories={[deep]}
        onSave={vi.fn()}
      />,
    );
    const [chip] = chips();
    expect(chip?.textContent).toContain('Refunds');
    expect(chip?.title).toContain('Invoices › Payments › Refunds');
    expect(screen.getByText('Functional areas')).toBeTruthy();
    await user.click(screen.getByTestId('area-tags-edit'));
    expect(screen.getByTestId('area-tags-editor').textContent).toContain(
      'The first functional area is the primary',
    );
  });

  // cr-focus-view-declutter 6.3: the CR header shows one chip per level-1 area.
  it('rolls areas up to one chip per level-1 area, the chosen paths on hover', async () => {
    const user = userEvent.setup();
    const deep: RepositoryFunctionalAreas = {
      ...MAP,
      areas: [
        ...MAP.areas,
        { ...area('payments', 'Payments', 'Taking money'), parent: 'invoicing', depth: 1 },
        { ...area('refunds', 'Refunds', 'Giving it back'), parent: 'payments', depth: 2 },
      ],
    };
    const onSave = vi.fn().mockResolvedValue(true);
    render(
      <AreaTags
        areas={[
          { area: 'refunds', role: 'primary', reason: 'r' },
          { area: 'payments', role: 'touched', reason: 't' },
          { area: 'dashboard', role: 'touched', reason: 'd' },
        ]}
        repositoryId={REPO}
        repositories={[deep]}
        onSave={onSave}
        rollUp
      />,
    );
    const [first, second, third] = chips();
    expect(first?.textContent).toContain('Invoices');
    expect(first?.dataset['primary']).toBe('true');
    expect(first?.title).toContain('Primary: Invoices › Payments › Refunds');
    expect(first?.title).toContain('Touched: Invoices › Payments');
    expect(second?.textContent).toContain('Dashboard');
    expect(second?.dataset['primary']).toBeUndefined();
    expect(third).toBeUndefined();
    // The editor still holds the chosen areas, not the roll-up.
    await user.click(screen.getByTestId('area-tags-edit'));
    await user.click(screen.getByTestId('area-tags-save'));
    expect(onSave).toHaveBeenCalledWith([
      { area: 'refunds', role: 'primary', reason: 'r' },
      { area: 'payments', role: 'touched', reason: 't' },
      { area: 'dashboard', role: 'touched', reason: 'd' },
    ]);
  });

  it('offers to set the functional areas of an unclassified request', () => {
    render(<AreaTags areas={[]} repositoryId={REPO} repositories={[MAP]} onSave={vi.fn()} />);
    expect(screen.getByTestId('area-tags-edit').textContent).toBe('Set functional areas');
  });

  it('is read-only without onSave', () => {
    render(<AreaTags areas={CLASSIFIED} repositoryId={REPO} repositories={[MAP]} />);
    expect(screen.queryByTestId('area-tags-edit')).toBeNull();
  });

  it('removes an area in the picker and saves the result', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(true);
    render(
      <AreaTags areas={CLASSIFIED} repositoryId={REPO} repositories={[MAP]} onSave={onSave} />,
    );

    await user.click(screen.getByTestId('area-tags-edit'));
    const editor = screen.getByTestId('area-tags-editor');
    await user.click(within(editor).getByRole('button', { name: 'Remove Dashboard' }));
    await user.click(screen.getByTestId('area-tags-save'));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith([
        { area: 'invoicing', role: 'primary', reason: 'where invoices live' },
      ]);
    });
  });

  it('adds an area from the code map as touched, with the operator as its reason', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(true);
    render(
      <AreaTags areas={CLASSIFIED} repositoryId={REPO} repositories={[MAP]} onSave={onSave} />,
    );

    await user.click(screen.getByTestId('area-tags-edit'));
    await user.click(screen.getByLabelText('Functional areas'));
    await user.keyboard('statements{Enter}{Escape}');
    await user.click(screen.getByTestId('area-tags-save'));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith([
        PRIMARY,
        TOUCHED,
        {
          area: 'reports',
          role: 'touched',
          reason: 'Added by the operator on the change request.',
        },
      ]);
    });
  });

  it('will not save without an area — the first is the primary', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(<AreaTags areas={[PRIMARY]} repositoryId={REPO} repositories={[MAP]} onSave={onSave} />);

    await user.click(screen.getByTestId('area-tags-edit'));
    await user.click(screen.getByRole('button', { name: 'Remove Invoices' }));

    expect(screen.getByTestId('area-tags-no-primary')).toBeTruthy();
    expect(screen.getByTestId('area-tags-save').hasAttribute('disabled')).toBe(true);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('keeps the analyst reason on an area made primary', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(true);
    render(
      <AreaTags areas={CLASSIFIED} repositoryId={REPO} repositories={[MAP]} onSave={onSave} />,
    );

    await user.click(screen.getByTestId('area-tags-edit'));
    await user.click(
      screen.getByRole('button', { name: 'Make Dashboard the primary functional area' }),
    );
    await user.click(screen.getByTestId('area-tags-save'));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith([
        { area: 'dashboard', role: 'primary', reason: 'the total moves' },
        { area: 'invoicing', role: 'touched', reason: 'where invoices live' },
      ]);
    });
  });

  it('shows the failure and stays open when the save is rejected', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockRejectedValue(new Error('update areas failed: AREAS_UNKNOWN'));
    render(
      <AreaTags areas={CLASSIFIED} repositoryId={REPO} repositories={[MAP]} onSave={onSave} />,
    );

    await user.click(screen.getByTestId('area-tags-edit'));
    await user.click(screen.getByTestId('area-tags-save'));

    await waitFor(() => {
      expect(screen.getByTestId('area-tags-error').textContent).toContain('AREAS_UNKNOWN');
    });
    expect(screen.getByTestId('area-tags-editor')).toBeTruthy();
  });

  it('says why the picker cannot open while the code map is not there', async () => {
    const user = userEvent.setup();
    render(
      <AreaTags
        areas={CLASSIFIED}
        repositoryId={REPO}
        onSave={vi.fn()}
        unavailableText="Reading the code map…"
      />,
    );
    await user.click(screen.getByTestId('area-tags-edit'));
    const picker = screen.getByLabelText('Functional areas');
    expect(picker.textContent).toBe('Reading the code map…');
    expect(picker.hasAttribute('disabled')).toBe(true);
  });

  it('names who corrected the classification', () => {
    render(<AreaTags areas={CLASSIFIED} repositoryId={REPO} repositories={[MAP]} editedBy="jo" />);
    expect(screen.getByTestId('area-tags-edited').textContent).toContain('jo');
  });
});
