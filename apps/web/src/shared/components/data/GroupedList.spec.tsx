// @vitest-environment jsdom

// The grouped treegrid: sections that fold (and vanish when empty), tree
// rows by level, muted context rows, spanning footer rows, a click that opens
// unless it lands on a control, the cursor on ↑↓/j/k with Enter to open, the
// marks and the flash, and columns dropped by priority. jsdom has no container
// queries, so dropping is proven by the literal classes and the templates set
// on the list, not by layout.

import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Button } from '@/shared/components/ui/button';

import { GroupedList, type GroupedListColumn, type GroupedListSection } from './GroupedList';

// jsdom has neither `scrollIntoView` nor the Web Animations API; a test that
// watches them installs a stand-in, taken away after it.
const restores: (() => void)[] = [];

function stub<K extends 'scrollIntoView' | 'animate'>(key: K, value: HTMLElement[K]): void {
  const proto = key === 'scrollIntoView' ? Element.prototype : HTMLElement.prototype;
  const had = Object.getOwnPropertyDescriptor(proto, key);
  Object.defineProperty(proto, key, { value, configurable: true, writable: true });
  restores.push(() => {
    if (had === undefined) Reflect.deleteProperty(proto, key);
    else Object.defineProperty(proto, key, had);
  });
}

afterEach(() => {
  cleanup();
  for (const restore of restores.splice(0)) restore();
  vi.restoreAllMocks();
});

interface Item {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly project: string;
}

const item = (id: string, title: string, status = 'To Do', project = 'Web'): Item => ({
  id,
  title,
  status,
  project,
});

const I3 = item('I-3', 'Pipeline efficiency');
const I4 = item('I-4', 'Tenancy');

const COLUMNS: readonly GroupedListColumn[] = [
  { id: 'title', header: 'Title', width: 'minmax(12rem,1fr)' },
  { id: 'status', header: 'Status', width: '8rem' },
  { id: 'project', header: 'Project', width: '10.5rem', priority: 2 },
  { id: 'crs', header: 'Change requests', width: '7.5rem', priority: 1 },
  { id: 'updated', header: 'Updated', width: '5.75rem', priority: 4, align: 'end' },
  { id: 'menu', header: '', width: '2rem' },
];

type Base = Omit<GroupedListSection<Item>, 'collapsed' | 'onToggle'>;

const SECTIONS: readonly Base[] = [
  {
    id: 'plan',
    title: 'Initiatives and epics',
    count: 5,
    action: <Button size="sm">New initiative</Button>,
    rows: [
      { key: 'I-3', level: 0, row: I3, expanded: true },
      { key: 'E-7', level: 1, row: item('E-7', 'Price every request') },
      { key: 'E-8', level: 1, row: item('E-8', 'Repair submits') },
      { key: 'add:I-3', level: 1, row: I3, footer: true },
      { key: 'I-4', level: 0, row: I4, context: true, expanded: true },
      { key: 'E-9', level: 1, row: item('E-9', 'Tenant switcher') },
    ],
  },
  {
    id: 'request',
    title: 'Requests',
    count: 2,
    rows: [
      { key: 'RQ-1', level: 0, row: item('RQ-1', 'Reopen a canceled change request') },
      { key: 'RQ-2', level: 0, row: item('RQ-2', 'Export the audit record') },
    ],
  },
  { id: 'bug', title: 'Bugs', count: 0, rows: [] },
  {
    id: 'tech_debt',
    title: 'Tech debt',
    count: 1,
    rows: [{ key: 'TD-5', level: 0, row: item('TD-5', 'Retire the frozen fleet map') }],
  },
];

function toggled(list: readonly string[], id: string): readonly string[] {
  return list.includes(id) ? list.filter((other) => other !== id) : [...list, id];
}

function Cell({
  row,
  columnId,
  onMenu,
}: {
  readonly row: Item;
  readonly columnId: string;
  readonly onMenu?: ((id: string) => void) | undefined;
}) {
  if (columnId === 'title') {
    return (
      <>
        <span>{row.id}</span>
        <span className="truncate">{row.title}</span>
      </>
    );
  }
  if (columnId === 'menu') {
    return (
      <Button
        type="button"
        variant="ghost"
        aria-label={`Actions for ${row.id}`}
        onClick={() => {
          onMenu?.(row.id);
        }}
      >
        ⋯
      </Button>
    );
  }
  const text = new Map([
    ['status', row.status],
    ['project', row.project],
    ['updated', '2 h ago'],
  ]).get(columnId);
  return <span>{text ?? '—'}</span>;
}

function Harness({
  sections = SECTIONS,
  onOpen,
  onCursorChange,
  onMenu,
  initialCursor = null,
  flashKey = null,
  empty,
}: {
  readonly sections?: readonly Base[];
  readonly onOpen?: (key: string) => void;
  readonly onCursorChange?: (key: string) => void;
  readonly onMenu?: (id: string) => void;
  readonly initialCursor?: string | null;
  readonly flashKey?: string | null;
  readonly empty?: string;
}) {
  const [folded, setFolded] = useState<readonly string[]>([]);
  const [cursor, setCursor] = useState<string | null>(initialCursor);
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <GroupedList
      label="Work items"
      columns={COLUMNS}
      sections={sections.map((section) => ({
        ...section,
        collapsed: folded.includes(section.id),
        onToggle: () => {
          setFolded((was) => toggled(was, section.id));
        },
      }))}
      renderCell={(row, columnId) => <Cell row={row} columnId={columnId} onMenu={onMenu} />}
      renderFooter={(row) => (
        <Button type="button" variant="ghost">
          Add epic to {row.id}
        </Button>
      )}
      rowLabel={(row) => `${row.id} ${row.title}`}
      selectedKey={selected}
      cursorKey={cursor}
      flashKey={flashKey}
      onOpen={(key) => {
        onOpen?.(key);
        setSelected(key);
      }}
      onCursorChange={(key) => {
        onCursorChange?.(key);
        setCursor(key);
      }}
      {...(empty === undefined ? {} : { empty })}
    />
  );
}

function grid(): HTMLElement {
  return screen.getByRole('treegrid', { name: 'Work items' });
}

function row(id: string): HTMLElement {
  return screen.getByRole('row', { name: (name) => name.startsWith(`${id} `) });
}

function cell(r: HTMLElement, column: string): HTMLElement {
  const el = r.querySelector<HTMLElement>(`[data-column="${column}"]`);
  if (el === null) throw new Error(`no ${column} cell`);
  return el;
}

function header(name: string): HTMLElement {
  return screen.getByRole('columnheader', { name });
}

describe('GroupedList — sections', () => {
  it('draws each section with its count and action, and hides an empty one', () => {
    render(<Harness />);
    const groups = within(grid()).getAllByRole('rowgroup');
    expect(groups).toHaveLength(3);
    expect(screen.getByRole('row', { name: 'Initiatives and epics' })).toBeTruthy();
    expect(screen.getByRole('row', { name: 'Requests' })).toBeTruthy();
    expect(screen.getByRole('row', { name: 'Tech debt' })).toBeTruthy();
    expect(screen.queryByRole('row', { name: 'Bugs' })).toBeNull();
    const plan = screen.getByRole('row', { name: 'Initiatives and epics' });
    expect(within(plan).getByText('5')).toBeTruthy();
    expect(within(plan).getByRole('button', { name: 'New initiative' })).toBeTruthy();
  });

  it('folds a section: its rows go, its heading stays and says so', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const heading = screen.getByRole('row', { name: 'Requests' });
    expect(heading.getAttribute('aria-expanded')).toBe('true');

    await user.click(screen.getByRole('button', { name: 'Hide Requests' }));
    expect(screen.queryByRole('row', { name: /^RQ-1 / })).toBeNull();
    expect(heading.getAttribute('aria-expanded')).toBe('false');
    const show = screen.getByRole('button', { name: 'Show Requests' });
    expect(show.getAttribute('aria-expanded')).toBe('false');

    await user.click(show);
    expect(row('RQ-1')).toBeTruthy();
  });

  it('shows the empty content under the header when no section has a row', () => {
    render(
      <Harness
        sections={SECTIONS.map((section) => ({ ...section, rows: [] }))}
        empty="No work items match these filters."
      />,
    );
    expect(screen.getByText('No work items match these filters.')).toBeTruthy();
    expect(header('Title')).toBeTruthy();
    expect(within(grid()).queryAllByRole('rowgroup')).toHaveLength(0);
  });
});

describe('GroupedList — rows', () => {
  it('indents tree rows by level, with the tree guide under a parent', () => {
    render(<Harness />);
    const epic = row('E-7');
    expect(epic.getAttribute('aria-level')).toBe('3');
    expect(epic.style.getPropertyValue('--lvl')).toBe('1');
    expect(cell(epic, 'title').className).toContain('pl-[calc(var(--lvl)*1.375rem)]');
    expect(cell(epic, 'title').className).toContain('before:border-l');

    const initiative = row('I-3');
    expect(initiative.getAttribute('aria-level')).toBe('2');
    expect(initiative.getAttribute('aria-expanded')).toBe('true');
    expect(cell(initiative, 'title').className).not.toContain('before:border-l');
  });

  it('mutes a context row', () => {
    render(<Harness />);
    expect(row('I-4').dataset['context']).toBe('true');
    expect(row('I-4').className).toContain('text-muted-foreground');
    expect(row('I-3').dataset['context']).toBeUndefined();
    expect(row('I-3').className).not.toContain('text-muted-foreground');
  });

  it('spans the grid with a footer row, which the cursor passes over', () => {
    render(<Harness />);
    const add = screen.getByRole('button', { name: 'Add epic to I-3' });
    const footer = add.closest<HTMLElement>('[role="row"]');
    if (footer === null) throw new Error('no footer row');
    expect(footer.dataset['slot']).toBe('grouped-list-footer');
    const cells = within(footer).getAllByRole('gridcell');
    expect(cells).toHaveLength(1);
    expect(cells[0]?.className).toContain('col-span-full');
    expect(footer.hasAttribute('tabindex')).toBe(false);
  });

  it('opens a row on a click, but not when the click lands on a control inside it', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    const onMenu = vi.fn();
    render(<Harness onOpen={onOpen} onMenu={onMenu} />);

    await user.click(within(row('RQ-1')).getByText('Reopen a canceled change request'));
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('RQ-1');
    expect(row('RQ-1').getAttribute('aria-selected')).toBe('true');
    expect(row('RQ-1').dataset['selected']).toBe('true');
    expect(row('RQ-1').className).toContain('bg-accent/10');

    await user.click(screen.getByRole('button', { name: 'Actions for RQ-2' }));
    expect(onMenu).toHaveBeenCalledExactlyOnceWith('RQ-2');
    expect(onOpen).toHaveBeenCalledOnce();
    expect(row('RQ-2').getAttribute('aria-selected')).toBe('false');
  });
});

describe('GroupedList — keyboard', () => {
  it('has one tab stop among the rows: the cursor’s, else the first', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const rows = within(grid())
      .getAllByRole('row')
      .filter((r) => r.dataset['slot'] === 'grouped-list-row');
    expect(rows.filter((r) => r.tabIndex === 0)).toEqual([row('I-3')]);

    await user.click(within(row('RQ-2')).getByText('Export the audit record'));
    expect(rows.filter((r) => r.tabIndex === 0)).toEqual([row('RQ-2')]);
  });

  it('↑↓ and j/k move the cursor over the visible rows, and focus follows', async () => {
    const user = userEvent.setup();
    const onCursorChange = vi.fn();
    const scrolled: Element[] = [];
    stub('scrollIntoView', function scrollIntoView(this: Element) {
      scrolled.push(this);
    });
    render(<Harness onCursorChange={onCursorChange} />);

    await user.click(within(row('E-8')).getByText('Repair submits'));
    expect(document.activeElement).toBe(row('E-8'));

    // Past the footer row to the next record.
    await user.keyboard('{ArrowDown}');
    expect(onCursorChange).toHaveBeenLastCalledWith('I-4');
    expect(document.activeElement).toBe(row('I-4'));
    expect(scrolled.at(-1)).toBe(row('I-4'));

    await user.keyboard('jj');
    expect(document.activeElement).toBe(row('RQ-1'));
    // Past the hidden Bugs section.
    await user.keyboard('jj');
    expect(document.activeElement).toBe(row('TD-5'));
    // Held at the end.
    await user.keyboard('j');
    expect(onCursorChange).toHaveBeenLastCalledWith('TD-5');
    expect(document.activeElement).toBe(row('TD-5'));

    await user.keyboard('k{ArrowUp}');
    expect(onCursorChange).toHaveBeenLastCalledWith('RQ-1');
    expect(document.activeElement).toBe(row('RQ-1'));
  });

  it('skips the rows of a folded section', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Hide Requests' }));
    await user.click(within(row('E-9')).getByText('Tenant switcher'));

    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(row('TD-5'));
  });

  it('Enter opens the cursor row', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    render(<Harness onOpen={onOpen} initialCursor="RQ-1" />);
    expect(row('RQ-1').tabIndex).toBe(0);

    row('RQ-1').focus();
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('RQ-2');
    expect(row('RQ-2').getAttribute('aria-selected')).toBe('true');
  });

  it('leaves the keys of a control inside a row to it', async () => {
    const user = userEvent.setup();
    const onCursorChange = vi.fn();
    const onOpen = vi.fn();
    const onMenu = vi.fn();
    render(<Harness onCursorChange={onCursorChange} onOpen={onOpen} onMenu={onMenu} />);

    screen.getByRole('button', { name: 'Actions for RQ-1' }).focus();
    await user.keyboard('{ArrowDown}j{Enter}');
    expect(onCursorChange).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
    expect(onMenu).toHaveBeenCalledExactlyOnceWith('RQ-1');
  });

  it('marks the cursor row, unless it is the open one', async () => {
    const user = userEvent.setup();
    render(<Harness initialCursor="E-7" />);
    expect(row('E-7').dataset['cursor']).toBe('true');
    expect(row('E-7').className).toContain('ring-accent/40');
    expect(row('E-8').className).not.toContain('ring-accent/40');

    row('E-7').focus();
    await user.keyboard('{Enter}');
    expect(row('E-7').className).toContain('bg-accent/10');
    expect(row('E-7').className).not.toContain('ring-accent/40');
  });

  it('flashes a just-created row', () => {
    const cancel = vi.fn();
    const animate = vi.fn(() => ({ cancel }));
    stub('animate', animate as unknown as HTMLElement['animate']);
    const { rerender } = render(<Harness flashKey="RQ-2" />);

    expect(row('RQ-2').dataset['flash']).toBe('true');
    expect(animate).toHaveBeenCalledOnce();
    expect(animate.mock.contexts[0]).toBe(row('RQ-2'));
    expect(animate.mock.calls[0]).toEqual([
      [{ backgroundColor: expect.stringContaining('--color-accent'), offset: 0 }],
      expect.objectContaining({ duration: 1600 }),
    ]);
    // A flash that is taken back stops.
    rerender(<Harness flashKey={null} />);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('brings the cursor row into view when the page moves it, leaving focus alone', () => {
    const scrolled: Element[] = [];
    stub('scrollIntoView', function scrollIntoView(this: Element) {
      scrolled.push(this);
    });
    const list = (cursorKey: string) => (
      <>
        <Button type="button">Elsewhere</Button>
        <GroupedList
          label="Work items"
          columns={COLUMNS}
          sections={SECTIONS.map((section) => ({
            ...section,
            collapsed: false,
            onToggle: vi.fn(),
          }))}
          renderCell={(r) => r.title}
          rowLabel={(r) => `${r.id} ${r.title}`}
          cursorKey={cursorKey}
          onOpen={vi.fn()}
          onCursorChange={vi.fn()}
        />
      </>
    );
    const { rerender } = render(list('RQ-1'));
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    elsewhere.focus();

    rerender(list('TD-5'));
    expect(scrolled.at(-1)).toBe(row('TD-5'));
    expect(document.activeElement).toBe(elsewhere);
    expect(row('TD-5').tabIndex).toBe(0);
  });
});

describe('GroupedList — columns by priority', () => {
  it('is a size container whose templates leave out each dropped priority', () => {
    render(<Harness />);
    const list = grid();
    expect(list.className).toContain('@container/list');
    const all = 'minmax(12rem,1fr) 8rem 10.5rem 7.5rem 5.75rem 2rem';
    expect(list.style.getPropertyValue('--cols-0')).toBe(all);
    // Priority 1 (Change requests) goes first …
    expect(list.style.getPropertyValue('--cols-1')).toBe(
      'minmax(12rem,1fr) 8rem 10.5rem 5.75rem 2rem',
    );
    // … then 2 (Project); nothing has 3, so it keeps the same template …
    expect(list.style.getPropertyValue('--cols-2')).toBe('minmax(12rem,1fr) 8rem 5.75rem 2rem');
    expect(list.style.getPropertyValue('--cols-3')).toBe('minmax(12rem,1fr) 8rem 5.75rem 2rem');
    // … then 4 (Updated); Title, Status and the menu always stay.
    expect(list.style.getPropertyValue('--cols-4')).toBe('minmax(12rem,1fr) 8rem 2rem');
    expect(list.style.getPropertyValue('--cols-5')).toBe('minmax(12rem,1fr) 8rem 2rem');
  });

  it('switches every row’s template with literal container-query classes', () => {
    render(<Harness />);
    for (const r of [header('Title').parentElement, row('RQ-1')]) {
      const classes = r?.className ?? '';
      expect(classes).toContain('grid-cols-(--cols-0)');
      expect(classes).toContain('@max-[1100px]/list:grid-cols-(--cols-1)');
      expect(classes).toContain('@max-[920px]/list:grid-cols-(--cols-2)');
      expect(classes).toContain('@max-[700px]/list:grid-cols-(--cols-3)');
      expect(classes).toContain('@max-[520px]/list:grid-cols-(--cols-4)');
      expect(classes).toContain('@max-[400px]/list:grid-cols-(--cols-5)');
    }
  });

  it('hides a column’s header and cells below its priority’s width', () => {
    render(<Harness />);
    const request = row('RQ-1');
    const hidden = new Map([
      ['crs', '@max-[1100px]/list:hidden'],
      ['project', '@max-[920px]/list:hidden'],
      ['updated', '@max-[520px]/list:hidden'],
    ]);
    for (const [column, cls] of hidden) {
      expect(cell(request, column).className).toContain(cls);
    }
    expect(header('Change requests').className).toContain('@max-[1100px]/list:hidden');
    expect(header('Project').className).toContain('@max-[920px]/list:hidden');
    expect(header('Updated').className).toContain('@max-[520px]/list:hidden');
    for (const column of ['title', 'status', 'menu']) {
      expect(cell(request, column).className).not.toContain(':hidden');
    }
    expect(header('Title').className).not.toContain(':hidden');
    expect(header('Status').className).not.toContain(':hidden');
  });

  it('aligns an end column to the end', () => {
    render(<Harness />);
    expect(cell(row('RQ-1'), 'updated').className).toContain('justify-end');
    expect(cell(row('RQ-1'), 'status').className).not.toContain('justify-end');
  });
});
