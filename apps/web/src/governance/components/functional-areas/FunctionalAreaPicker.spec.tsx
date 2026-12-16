// @vitest-environment jsdom

// The one way to pick functional areas: each repository a group with its tree
// indented, the cross-cutting ones last, a note for a repository with no code
// map, the first area the primary and any other made primary, an area that
// has left its map kept and marked, and removal — by pointer and by keyboard.

import type {
  FunctionalArea,
  RepositoryFunctionalAreas,
  WorkItemFunctionalArea,
} from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Label } from '@/shared/components/ui/label';

import { FunctionalAreaPicker } from './FunctionalAreaPicker';

afterEach(cleanup);

const ROGO = '0b6f8f6e-1d5c-4f7e-9a39-6f1f7c2a0001';
const AUDIT = '0b6f8f6e-1d5c-4f7e-9a39-6f1f7c2a0002';
const DOCS = '0b6f8f6e-1d5c-4f7e-9a39-6f1f7c2a0003';

function area(id: string, name: string, over: Partial<FunctionalArea> = {}): FunctionalArea {
  return {
    id,
    name,
    purpose: `${name} purpose`,
    features: [],
    // Plan step 2.2 (functional-area-hierarchy): every folder naming it, and its former ids.
    dirs: [id],
    parent: null,
    depth: 0,
    crossCutting: false,
    formerly: [],
    ...over,
  };
}

function repository(
  repositoryId: string,
  repositoryName: string,
  areas: FunctionalArea[],
): RepositoryFunctionalAreas {
  return {
    repositoryId,
    repositoryName,
    hasCodeMap: areas.length > 0,
    areas,
    warnings: [],
    refreshedAt: '2026-09-27T10:00:00.000Z',
  };
}

// In the store's order: shallowest first.
const ROGO_MAP = repository(ROGO, 'rogo', [
  area('orchestration', 'Orchestration'),
  area('agents', 'Agents'),
  area('observability', 'Observability', { crossCutting: true }),
  area('agents-harness', 'Harnesses', { parent: 'agents', depth: 1 }),
  area('agents-sessions', 'Sessions', { parent: 'agents', depth: 1 }),
]);
const AUDIT_MAP = repository(AUDIT, 'audit', [
  area('landing', 'Landing'),
  area('security', 'Security', { crossCutting: true }),
]);
const DOCS_MAP = repository(DOCS, 'docs', []);

const rogo = (functionalAreaId: string): WorkItemFunctionalArea => ({
  repositoryId: ROGO,
  functionalAreaId,
});

function Harness({
  repositories,
  initial = [],
  onChange,
  disabledText,
}: {
  readonly repositories: readonly RepositoryFunctionalAreas[];
  readonly initial?: WorkItemFunctionalArea[];
  readonly onChange?: (next: WorkItemFunctionalArea[]) => void;
  readonly disabledText?: string;
}) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <Label htmlFor="areas">Functional areas</Label>
      <FunctionalAreaPicker
        id="areas"
        repositories={repositories}
        value={value}
        onChange={(next) => {
          onChange?.(next);
          setValue(next);
        }}
        {...(disabledText === undefined ? {} : { disabledText })}
      />
    </>
  );
}

function trigger(): HTMLButtonElement {
  const el = document.querySelector('#areas');
  if (!(el instanceof HTMLButtonElement)) throw new Error('no trigger');
  return el;
}

function option(name: string, root: HTMLElement = document.body): HTMLElement {
  return within(root).getByRole('option', {
    name: (accessible) => accessible.startsWith(name),
  });
}

// An option's own name: the first text it draws, after the (hidden) checkbox.
function labelOf(row: HTMLElement): string | undefined {
  return row.querySelector(':scope > span:not([aria-hidden])')?.textContent ?? undefined;
}

function chips(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[data-slot="functional-area-chip"]')];
}

function chip(text: string): HTMLElement {
  const found = chips().find((el) => el.textContent.includes(text));
  if (found === undefined) throw new Error(`no chip reading ${text}`);
  return found;
}

const disclosure = (name: string) => screen.getByRole('button', { name });

const keysOf = (value: readonly WorkItemFunctionalArea[] | undefined) =>
  (value ?? []).map((a) => a.functionalAreaId);

describe('FunctionalAreaPicker', () => {
  it('is named by its label and opens a searchable list of the areas', async () => {
    const user = userEvent.setup();
    render(<Harness repositories={[ROGO_MAP]} />);
    expect(screen.getByLabelText('Functional areas')).toBe(trigger());
    expect(trigger().textContent).toBe('Add functional areas');
    expect(trigger().getAttribute('aria-expanded')).toBe('false');

    await user.click(trigger());
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('listbox', { name: 'Functional areas' })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('combobox'));
    expect(screen.getByText(/From each repository’s code map, refreshed/)).toBeTruthy();
    expect(
      screen.getByText(/The first functional area you pick is the primary one\./),
    ).toBeTruthy();
  });

  it('groups each repository with its tree indented, and the cross-cutting areas last', async () => {
    const user = userEvent.setup();
    render(<Harness repositories={[ROGO_MAP, AUDIT_MAP]} />);
    await user.click(trigger());

    expect(screen.getAllByRole('group')).toHaveLength(3);
    const rogoGroup = screen.getByRole('group', { name: 'rogo' });
    // Children under their parent, siblings in the code map's order.
    expect(
      within(rogoGroup)
        .getAllByRole('option')
        .map((row) => labelOf(row)),
    ).toEqual(['Orchestration', 'Agents', 'Harnesses', 'Sessions']);
    expect(option('Agents', rogoGroup).style.paddingInlineStart).toBe('0.5rem');
    expect(option('Harnesses', rogoGroup).style.paddingInlineStart).toBe('1.5rem');
    expect(option('Sessions', rogoGroup).style.paddingInlineStart).toBe('1.5rem');

    const groups = screen.getAllByRole('group');
    const crossCutting = screen.getByRole('group', { name: 'Cross-cutting' });
    expect(groups.at(-1)).toBe(crossCutting);
    // Every repository's concerns together, each named by its repository when there are several.
    expect(option('Observability', crossCutting).textContent).toContain('rogo / observability');
    expect(option('Security', crossCutting).textContent).toContain('audit / security');
    expect(within(rogoGroup).queryByRole('option', { name: /^Observability/ })).toBeNull();
  });

  it('says so, in a row that cannot be picked, for a repository with no code map', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn<(next: WorkItemFunctionalArea[]) => void>();
    render(<Harness repositories={[ROGO_MAP, DOCS_MAP]} onChange={onChange} />);
    await user.click(trigger());

    const note = option(
      'No code map yet, so there are no functional areas to pick.',
      screen.getByRole('group', { name: 'docs' }),
    );
    expect(note.getAttribute('aria-disabled')).toBe('true');
    await user.click(note);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('picks by pointer; picking a child does not pick its parent', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn<(next: WorkItemFunctionalArea[]) => void>();
    render(<Harness repositories={[ROGO_MAP]} onChange={onChange} />);
    await user.click(trigger());

    await user.click(option('Harnesses'));
    expect(keysOf(onChange.mock.lastCall?.[0])).toEqual(['agents-harness']);
    expect(option('Harnesses').getAttribute('aria-selected')).toBe('true');
    expect(option('Agents').getAttribute('aria-selected')).toBe('false');
    // Multiple choice: the list stays open for the next one.
    await user.click(option('Orchestration'));
    expect(keysOf(onChange.mock.lastCall?.[0])).toEqual(['agents-harness', 'orchestration']);
    expect(chips().map((el) => el.dataset['primary'])).toEqual(['true', undefined]);
    expect(trigger().textContent).toBe('Add');
  });

  it('picks by keyboard: open, search (a parent finds its children), Enter, Esc', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn<(next: WorkItemFunctionalArea[]) => void>();
    render(<Harness repositories={[ROGO_MAP]} onChange={onChange} />);

    await user.tab();
    expect(document.activeElement).toBe(trigger());
    await user.keyboard('{Enter}');
    await user.keyboard('agents');
    expect(screen.getAllByRole('option').map((row) => labelOf(row))).toEqual([
      'Agents',
      'Harnesses',
      'Sessions',
    ]);
    await user.keyboard('{ArrowDown}{Enter}');
    expect(keysOf(onChange.mock.lastCall?.[0])).toEqual(['agents-harness']);

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(trigger());
    expect(chip('Harnesses').dataset['primary']).toBe('true');
  });

  it('draws the first area as the primary, and makes another primary by pointer or keyboard', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn<(next: WorkItemFunctionalArea[]) => void>();
    render(
      <Harness
        repositories={[ROGO_MAP]}
        initial={[rogo('orchestration'), rogo('agents'), rogo('agents-harness')]}
        onChange={onChange}
      />,
    );
    expect(
      within(chip('Orchestration')).getByRole('img', { name: 'Primary functional area' }),
    ).toBeTruthy();
    expect(within(chip('Orchestration')).queryByRole('button', { name: /primary/ })).toBeNull();

    await user.click(
      screen.getByRole('button', { name: 'Make Agents the primary functional area' }),
    );
    expect(keysOf(onChange.mock.lastCall?.[0])).toEqual([
      'agents',
      'orchestration',
      'agents-harness',
    ]);
    expect(chip('Agents').dataset['primary']).toBe('true');
    expect(document.activeElement).toBe(trigger());

    // The star is folded away until hovered, but it is in the tab order.
    const star = screen.getByRole('button', { name: 'Make Harnesses the primary functional area' });
    star.focus();
    await user.keyboard('{Enter}');
    expect(keysOf(onChange.mock.lastCall?.[0])).toEqual([
      'agents-harness',
      'agents',
      'orchestration',
    ]);
  });

  it('removes an area by pointer or keyboard, and focus moves to the trigger', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn<(next: WorkItemFunctionalArea[]) => void>();
    render(
      <Harness
        repositories={[ROGO_MAP]}
        initial={[rogo('orchestration'), rogo('agents')]}
        onChange={onChange}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Remove Orchestration' }));
    expect(keysOf(onChange.mock.lastCall?.[0])).toEqual(['agents']);
    expect(document.activeElement).toBe(trigger());
    // What was second is the primary now.
    expect(chip('Agents').dataset['primary']).toBe('true');

    screen.getByRole('button', { name: 'Remove Agents' }).focus();
    await user.keyboard(' ');
    expect(keysOf(onChange.mock.lastCall?.[0])).toEqual([]);
    expect(chips()).toHaveLength(0);
  });

  it('keeps an area that has left the code map, marked, until it is removed', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn<(next: WorkItemFunctionalArea[]) => void>();
    render(
      <Harness
        repositories={[ROGO_MAP]}
        initial={[rogo('retired'), rogo('agents')]}
        onChange={onChange}
      />,
    );
    const retired = chip('retired');
    expect(retired.dataset['stale']).toBe('true');
    expect(retired.textContent).toContain('not in the code map');
    expect(retired.title).toBe('retired is no longer in rogo’s code map');

    // Picking another area keeps it, first, where it was.
    await user.click(trigger());
    await user.click(option('Orchestration'));
    expect(keysOf(onChange.mock.lastCall?.[0])).toEqual(['retired', 'agents', 'orchestration']);

    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Remove retired' }));
    expect(keysOf(onChange.mock.lastCall?.[0])).toEqual(['agents', 'orchestration']);
  });

  it('prefixes each chip with its repository only when there are several', () => {
    const { unmount } = render(<Harness repositories={[ROGO_MAP]} initial={[rogo('agents')]} />);
    expect(chip('Agents').textContent).not.toContain('rogo /');
    unmount();

    render(<Harness repositories={[ROGO_MAP, AUDIT_MAP]} initial={[rogo('agents')]} />);
    expect(chip('Agents').textContent).toContain('rogo /');
  });

  it('cannot open with no repositories, and says why', () => {
    const { unmount } = render(<Harness repositories={[]} />);
    expect(trigger().disabled).toBe(true);
    expect(trigger().textContent).toBe('Choose a project first');
    unmount();

    render(<Harness repositories={[]} disabledText="Reading the code map…" />);
    expect(trigger().textContent).toBe('Reading the code map…');
  });
});

// Baseline of today's picker (_plans/functional-areas/functional-area-hierarchy.md,
// Phase 0, step 0.4): what Phases 2 and 4 must keep, or change on purpose.
describe('FunctionalAreaPicker — hierarchy baseline', () => {
  // A third level: ACP under Harnesses under Agents. Its own map, so the
  // searches above keep their expected rows.
  const DEEP_MAP = repository(ROGO, 'rogo', [
    area('orchestration', 'Orchestration'),
    area('agents', 'Agents'),
    area('harness', 'Harnesses', { parent: 'agents', depth: 1 }),
    area('acp', 'ACP', { parent: 'harness', depth: 2 }),
    area('sessions', 'Sessions', { parent: 'agents', depth: 1 }),
  ]);

  it('picking a parent does not pick its children', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn<(next: WorkItemFunctionalArea[]) => void>();
    render(<Harness repositories={[DEEP_MAP]} onChange={onChange} />);
    await user.click(trigger());
    // Level 3 is folded since 4.3: open it to see ACP.
    await user.click(screen.getByRole('button', { name: 'Show 1 more under Harnesses' }));

    await user.click(option('Agents'));
    expect(keysOf(onChange.mock.lastCall?.[0])).toEqual(['agents']);
    expect(option('Harnesses').getAttribute('aria-selected')).toBe('false');
    expect(option('ACP').getAttribute('aria-selected')).toBe('false');
  });

  // Phase 4 (4.3) decided: a parent and its child may both be picked, as before.
  it('a parent and its child may both be picked, and each is removed on its own', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn<(next: WorkItemFunctionalArea[]) => void>();
    render(<Harness repositories={[DEEP_MAP]} onChange={onChange} />);
    await user.click(trigger());
    // Level 3 is folded since 4.3: open it to reach ACP.
    await user.click(screen.getByRole('button', { name: 'Show 1 more under Harnesses' }));

    await user.click(option('Agents'));
    await user.click(option('Harnesses'));
    await user.click(option('ACP'));
    expect(keysOf(onChange.mock.lastCall?.[0])).toEqual(['agents', 'harness', 'acp']);
    for (const name of ['Agents', 'Harnesses', 'ACP']) {
      expect(option(name).getAttribute('aria-selected')).toBe('true');
    }

    // Unpicking the parent leaves its descendants picked; the next one becomes primary.
    await user.click(option('Agents'));
    expect(keysOf(onChange.mock.lastCall?.[0])).toEqual(['harness', 'acp']);
    expect(chip('Harnesses').dataset['primary']).toBe('true');
  });

  // Flipped by Phase 4 (4.3): level 3 is folded under its level 2 until a search or "Show more".
  it('lists levels 1 and 2 open, folds level 3 behind a disclosure, each row indented with its id aside', async () => {
    const user = userEvent.setup();
    render(<Harness repositories={[DEEP_MAP]} />);
    await user.click(trigger());

    const group = screen.getByRole('group', { name: 'rogo' });
    const rows = within(group).getAllByRole('option');
    expect(rows.map((row) => [labelOf(row), row.style.paddingInlineStart])).toEqual([
      ['Orchestration', '0.5rem'],
      ['Agents', '0.5rem'],
      ['Harnesses', '1.5rem'],
      ['Sessions', '1.5rem'],
    ]);
    const more = within(group).getByRole('button', { name: 'Show 1 more under Harnesses' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    // Where ACP would be: after Harnesses, before Sessions.
    expect(option('Harnesses').compareDocumentPosition(more)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(more.compareDocumentPosition(option('Sessions'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    // The row: name, purpose, and the id at its end — no path while the tree shows it.
    expect(option('Harnesses').textContent).toBe('HarnessesHarnesses purposeharness');
  });

  // Flipped by Phase 4 (4.3): a search shows the parent path the hidden tree no longer shows.
  it('a search for a child shows it alone, at its tree indent, with its parent path', async () => {
    const user = userEvent.setup();
    render(<Harness repositories={[DEEP_MAP]} />);
    await user.click(trigger());
    await user.keyboard('acp');

    const rows = screen.getAllByRole('option');
    expect(rows.map((row) => labelOf(row))).toEqual(['ACP']);
    const [acp] = rows;
    expect(acp?.style.paddingInlineStart).toBe('2.5rem');
    expect(acp?.textContent).toBe('ACPAgents › Harnesses · ACP purposeacp');
    expect(screen.queryByRole('button', { name: /^Show/ })).toBeNull();
  });

  it('a search matches the name, the purpose, the id, any ancestor and the repository', async () => {
    const user = userEvent.setup();
    render(<Harness repositories={[DEEP_MAP, AUDIT_MAP]} />);
    await user.click(trigger());
    const search = async (text: string): Promise<(string | undefined)[]> => {
      await user.clear(screen.getByRole('combobox'));
      await user.keyboard(text);
      return screen.queryAllByRole('option').map((row) => labelOf(row));
    };

    // A grandparent's name finds every descendant, not its siblings.
    expect(await search('agents')).toEqual(['Agents', 'Harnesses', 'ACP', 'Sessions']);
    // A parent's name finds its child; the parent's own parent is not found.
    expect(await search('harnesses')).toEqual(['Harnesses', 'ACP']);
    // By the purpose.
    expect(await search('sessions purpose')).toEqual(['Sessions']);
    // By the id the row shows aside.
    expect(await search('harness')).toEqual(['Harnesses', 'ACP']);
    // By the repository: every area of it, the cross-cutting ones of it included.
    expect(await search('audit')).toEqual(['Landing', 'Security']);
    // Case does not matter.
    expect(await search('ORCHESTRATION')).toEqual(['Orchestration']);
    expect(await search('nothing like it')).toEqual([]);
    expect(screen.getByText('No functional area matches.')).toBeTruthy();
  });
});

// Phase 4, step 4.3 (_plans/functional-areas/functional-area-hierarchy.md): level 3 folded until a
// search or its disclosure, a search reaching it with its path, and a chosen former id ticked as
// what it became.
describe('FunctionalAreaPicker — any depth', () => {
  const DEEP_MAP = repository(ROGO, 'rogo', [
    area('orchestration', 'Orchestration'),
    area('agents', 'Agents'),
    area('harness', 'Harnesses', { parent: 'agents', depth: 1 }),
    area('acp', 'ACP', { parent: 'harness', depth: 2, formerly: ['harness-acp'] }),
    area('dsh', 'dsh', { parent: 'harness', depth: 2 }),
    area('sessions', 'Sessions', { parent: 'agents', depth: 1, formerly: ['agents-sessions'] }),
    // Split: what was `routing` is both of these now.
    area('dispatch', 'Dispatch', { parent: 'orchestration', depth: 1, formerly: ['routing'] }),
    area('admission', 'Admission', { parent: 'orchestration', depth: 1, formerly: ['routing'] }),
  ]);

  it('opens a fold by pointer and closes it again; the arrows walk only what is shown', async () => {
    const user = userEvent.setup();
    render(<Harness repositories={[DEEP_MAP]} />);
    await user.click(trigger());
    const visible = () => screen.getAllByRole('option').map((row) => labelOf(row));
    expect(visible()).toEqual([
      'Orchestration',
      'Dispatch',
      'Admission',
      'Agents',
      'Harnesses',
      'Sessions',
    ]);

    await user.click(disclosure('Show 2 more under Harnesses'));
    expect(visible()).toEqual([
      'Orchestration',
      'Dispatch',
      'Admission',
      'Agents',
      'Harnesses',
      'ACP',
      'dsh',
      'Sessions',
    ]);
    expect(option('ACP').style.paddingInlineStart).toBe('2.5rem');
    const fewer = disclosure('Show fewer under Harnesses');
    expect(fewer.getAttribute('aria-expanded')).toBe('true');
    // The pointer press left focus in the search box, so the arrows still work.
    expect(document.activeElement).toBe(screen.getByRole('combobox'));
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}');
    expect(screen.getByRole('combobox').getAttribute('aria-activedescendant')).toBe(
      option('ACP').id,
    );

    await user.click(fewer);
    expect(visible()).not.toContain('ACP');
    expect(disclosure('Show 2 more under Harnesses').getAttribute('aria-expanded')).toBe('false');
  });

  it('opens a fold from the keyboard: Tab reaches its disclosure, Enter opens it', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn<(next: WorkItemFunctionalArea[]) => void>();
    render(<Harness repositories={[DEEP_MAP]} onChange={onChange} />);
    await user.click(trigger());

    await user.tab();
    expect(document.activeElement).toBe(disclosure('Show 2 more under Harnesses'));
    await user.keyboard('{Enter}');
    expect(option('dsh')).toBeTruthy();
    // The same disclosure, now open, keeps the focus.
    expect(document.activeElement).toBe(disclosure('Show fewer under Harnesses'));
    await user.keyboard(' ');
    expect(screen.queryByRole('option', { name: /^dsh/ })).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('a search reaches a folded functional area, and once picked it stays in sight', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn<(next: WorkItemFunctionalArea[]) => void>();
    render(<Harness repositories={[DEEP_MAP]} onChange={onChange} />);
    await user.click(trigger());

    await user.keyboard('dsh');
    expect(screen.getAllByRole('option').map((row) => labelOf(row))).toEqual(['dsh']);
    expect(option('dsh').textContent).toContain('Agents › Harnesses');
    await user.keyboard('{Enter}');
    expect(keysOf(onChange.mock.lastCall?.[0])).toEqual(['dsh']);

    await user.clear(screen.getByRole('combobox'));
    // Picked, so not folded: the fold holds only ACP now.
    expect(option('dsh').getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByRole('option', { name: /^ACP/ })).toBeNull();
    expect(disclosure('Show 1 more under Harnesses')).toBeTruthy();
    // Unpicked, it stays where it is rather than vanishing under the pointer.
    await user.click(option('dsh'));
    expect(keysOf(onChange.mock.lastCall?.[0])).toEqual([]);
    expect(option('dsh').getAttribute('aria-selected')).toBe('false');
  });

  it('shows a chosen level 3 without opening its fold, and no disclosure when nothing else is in it', async () => {
    const user = userEvent.setup();
    render(<Harness repositories={[DEEP_MAP]} initial={[rogo('acp'), rogo('dsh')]} />);
    await user.click(trigger());

    expect(option('ACP').getAttribute('aria-selected')).toBe('true');
    expect(option('dsh').getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByRole('button', { name: /^Show/ })).toBeNull();
  });

  it('ticks a chosen former id as what it became, and keeps it unrewritten until that is unpicked', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn<(next: WorkItemFunctionalArea[]) => void>();
    render(
      <Harness
        repositories={[DEEP_MAP]}
        initial={[rogo('agents-sessions'), rogo('harness-acp')]}
        onChange={onChange}
      />,
    );
    // The chips read as what the ids became, neither marked gone.
    expect(chip('Sessions').dataset['stale']).toBeUndefined();
    expect(chip('ACP').dataset['primary']).toBeUndefined();
    expect(chip('Sessions').dataset['primary']).toBe('true');

    await user.click(trigger());
    expect(option('Sessions').getAttribute('aria-selected')).toBe('true');
    // A level 3 ticked through its former id is in sight, its fold still closed.
    expect(option('ACP').getAttribute('aria-selected')).toBe('true');
    expect(disclosure('Show 1 more under Harnesses')).toBeTruthy();

    await user.click(option('Orchestration'));
    expect(keysOf(onChange.mock.lastCall?.[0])).toEqual([
      'agents-sessions',
      'harness-acp',
      'orchestration',
    ]);
    await user.click(option('Sessions'));
    expect(keysOf(onChange.mock.lastCall?.[0])).toEqual(['harness-acp', 'orchestration']);
    expect(option('Sessions').getAttribute('aria-selected')).toBe('false');
  });

  it('ticks every part of a split former id; unpicking one part leaves the others', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn<(next: WorkItemFunctionalArea[]) => void>();
    render(<Harness repositories={[DEEP_MAP]} initial={[rogo('routing')]} onChange={onChange} />);
    expect(chip('Dispatch, Admission').dataset['stale']).toBeUndefined();

    await user.click(trigger());
    expect(option('Dispatch').getAttribute('aria-selected')).toBe('true');
    expect(option('Admission').getAttribute('aria-selected')).toBe('true');
    await user.click(option('Dispatch'));
    expect(keysOf(onChange.mock.lastCall?.[0])).toEqual(['admission']);
  });
});
