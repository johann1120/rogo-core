// @vitest-environment jsdom

// The one picker primitive: search over a grouped (and possibly indented)
// list, single or multiple choice, driven from the search box by keyboard —
// focus never leaves it, `aria-activedescendant` follows the highlight.

import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Combobox, type ComboboxOption } from './combobox';
import { Popover } from './popover';

afterEach(cleanup);

const AREAS: ComboboxOption[] = [
  { value: 'web:intake', label: 'Intake', description: 'Taking requests in', group: 'rogo-web' },
  { value: 'web:compose', label: 'Compose', group: 'rogo-web', depth: 1, keywords: ['editor'] },
  { value: 'web:legacy', label: 'Legacy', group: 'rogo-web', disabled: true },
  { value: 'api:auth', label: 'Auth', description: 'Sign-in and sessions', group: 'rogo-api' },
  { value: 'api:billing', label: 'Billing', group: 'rogo-api', aside: '12' },
];

function search(): HTMLElement {
  return screen.getByRole('combobox');
}

function option(name: string): HTMLElement {
  return screen.getByRole('option', { name: (accessible) => accessible.startsWith(name) });
}

// Each shown option's label: the first text it draws, after any (hidden) checkbox.
function labels(): (string | undefined)[] {
  return screen
    .queryAllByRole('option')
    .map((el) => el.querySelector(':scope > span:not([aria-hidden])')?.textContent);
}

function highlighted(): HTMLElement | null {
  const id = search().getAttribute('aria-activedescendant');
  return id === null ? null : document.querySelector(`[id="${id}"]`);
}

function Single({
  initial = null,
  onValueChange,
}: {
  readonly initial?: string | null;
  readonly onValueChange?: (value: string) => void;
}) {
  const [value, setValue] = useState<string | null>(initial);
  return (
    <Combobox
      options={AREAS}
      value={value}
      onValueChange={(next) => {
        onValueChange?.(next);
        setValue(next);
      }}
      placeholder="Find an area"
      footer="Areas come from the code map."
    />
  );
}

function Multiple({ onValueChange }: { readonly onValueChange?: (value: string[]) => void }) {
  const [value, setValue] = useState<string[]>(['api:auth']);
  return (
    <Combobox
      multiple
      options={AREAS}
      value={value}
      onValueChange={(next) => {
        onValueChange?.(next);
        setValue(next);
      }}
      label="Functional areas"
    />
  );
}

describe('Combobox', () => {
  it('is a combobox over a listbox, focused on mount', () => {
    render(<Single />);
    expect(search().getAttribute('aria-label')).toBe('Find an area');
    expect(document.activeElement).toBe(search());
    const list = screen.getByRole('listbox', { name: 'Find an area' });
    expect(search().getAttribute('aria-controls')).toBe(list.id);
    expect(within(list).getAllByRole('option')).toHaveLength(5);
    expect(screen.getByText('Areas come from the code map.')).toBeTruthy();
  });

  it('puts options under their group’s heading, indented by depth', () => {
    render(<Single />);
    const web = screen.getByRole('group', { name: 'rogo-web' });
    expect(
      within(web)
        .getAllByRole('option')
        .map((el) => el.id),
    ).toEqual([option('Intake'), option('Compose'), option('Legacy')].map((el) => el.id));
    expect(within(screen.getByRole('group', { name: 'rogo-api' })).getAllByRole('option')).toEqual([
      option('Auth'),
      option('Billing'),
    ]);
    expect(option('Intake').style.paddingInlineStart).toBe('0.5rem');
    expect(option('Compose').style.paddingInlineStart).toBe('1.5rem');
    expect(option('Billing').textContent).toContain('12');
  });

  it('filters by label, description and keywords, ignoring case; empty groups go', async () => {
    const user = userEvent.setup();
    render(<Single />);
    await user.keyboard('SIGN-IN');
    expect(screen.getAllByRole('option')).toEqual([option('Auth')]);
    expect(screen.queryByRole('group', { name: 'rogo-web' })).toBeNull();

    await user.clear(search());
    await user.keyboard('Editor');
    expect(screen.getAllByRole('option')).toEqual([option('Compose')]);

    await user.clear(search());
    await user.keyboard('bill');
    expect(screen.getAllByRole('option')).toEqual([option('Billing')]);
  });

  it('says so when nothing matches', async () => {
    const user = userEvent.setup();
    render(<Single />);
    await user.keyboard('zzz');
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByRole('status').textContent).toBe('Nothing matches.');
    expect(search().getAttribute('aria-activedescendant')).toBeNull();
  });

  it('moves the highlight with the arrows, skipping disabled options, and picks with Enter', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<Single onValueChange={onValueChange} />);
    expect(highlighted()).toBe(option('Intake'));
    await user.keyboard('{ArrowUp}');
    expect(highlighted()).toBe(option('Intake')); // stops at the top
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(highlighted()).toBe(option('Auth')); // Legacy is disabled
    expect(document.activeElement).toBe(search()); // focus never moved
    await user.keyboard('{Enter}');
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith('api:auth');
    expect(option('Auth').getAttribute('aria-selected')).toBe('true');
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(highlighted()).toBe(option('Billing')); // stops at the bottom
  });

  it('starts a single choice’s highlight on its value; a search restarts it at the first match', async () => {
    const user = userEvent.setup();
    render(<Single initial="api:billing" />);
    expect(highlighted()).toBe(option('Billing'));
    await user.keyboard('a');
    expect(highlighted()).toBe(option('Intake'));
  });

  it('picks by pointer, highlighting what the pointer is over, but never a disabled option', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<Single onValueChange={onValueChange} />);
    await user.hover(option('Billing'));
    expect(highlighted()).toBe(option('Billing'));
    await user.click(option('Legacy'));
    expect(onValueChange).not.toHaveBeenCalled();
    await user.click(option('Compose'));
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith('web:compose');
    expect(document.activeElement).toBe(search()); // the click kept focus in the box
  });

  it('with multiple choice, toggles each pick and draws a checkbox per row', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<Multiple onValueChange={onValueChange} />);
    const list = screen.getByRole('listbox', { name: 'Functional areas' });
    expect(list.getAttribute('aria-multiselectable')).toBe('true');
    const box = (name: string) =>
      option(name).querySelector<HTMLElement>('[data-slot="checkbox-indicator"]')?.dataset['state'];
    expect(box('Auth')).toBe('checked');
    expect(box('Intake')).toBe('unchecked');

    // A new pick joins the end, the first stays first.
    await user.keyboard('{Enter}');
    expect(onValueChange).toHaveBeenLastCalledWith(['api:auth', 'web:intake']);
    expect(box('Intake')).toBe('checked');
    await user.click(option('Billing'));
    expect(onValueChange).toHaveBeenLastCalledWith(['api:auth', 'web:intake', 'api:billing']);
    // Picking a chosen one takes it out.
    await user.click(option('Auth'));
    expect(onValueChange).toHaveBeenLastCalledWith(['web:intake', 'api:billing']);
    expect(option('Auth').getAttribute('aria-selected')).toBe('false');
    expect(box('Auth')).toBe('unchecked');
  });

  it('never submits the form it sits in', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((event: { preventDefault: () => void }) => {
      event.preventDefault();
    });
    render(
      <form onSubmit={onSubmit}>
        <Single />
      </form>,
    );
    await user.keyboard('{Enter}');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('inside a Popover: opens focused on its search, picks, and Esc closes it', async () => {
    const user = userEvent.setup();
    function Picker() {
      const [open, setOpen] = useState(false);
      const [value, setValue] = useState<string | null>(null);
      const anchorRef = useRef<HTMLButtonElement>(null);
      return (
        <>
          <button
            ref={anchorRef}
            type="button"
            onClick={() => {
              setOpen(true);
            }}
          >
            {value ?? 'Pick an area'}
          </button>
          <Popover open={open} onOpenChange={setOpen} anchorRef={anchorRef}>
            <Combobox
              options={AREAS}
              value={value}
              onValueChange={(next) => {
                setValue(next);
                setOpen(false);
              }}
            />
          </Popover>
        </>
      );
    }
    render(<Picker />);
    await user.click(screen.getByRole('button', { name: 'Pick an area' }));
    expect(document.activeElement).toBe(search());
    await user.keyboard('auth{Enter}');
    expect(screen.queryByRole('combobox')).toBeNull();
    const trigger = screen.getByRole('button', { name: 'api:auth' });
    expect(document.activeElement).toBe(trigger);

    await user.click(trigger);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

// A deep tree's lower rows folded until a search or their disclosure
// (_plans/functional-areas/functional-area-hierarchy.md, step 4.3), and a row's
// context — where it sits — shown while a search hides the tree.
describe('Combobox — folds and context', () => {
  const TREE: ComboboxOption[] = [
    { value: 'agents', label: 'Agents' },
    { value: 'harness', label: 'Harnesses', depth: 1, context: 'Agents' },
    {
      value: 'acp',
      label: 'ACP',
      depth: 2,
      description: 'The protocol',
      context: 'Agents › Harnesses',
      collapsedUnder: 'harness',
    },
    {
      value: 'dsh',
      label: 'dsh',
      depth: 2,
      context: 'Agents › Harnesses',
      collapsedUnder: 'harness',
    },
    { value: 'sessions', label: 'Sessions', depth: 1, context: 'Agents' },
  ];

  function Tree({
    initial = [],
    onValueChange,
  }: {
    readonly initial?: string[];
    readonly onValueChange?: (value: string[]) => void;
  }) {
    const [value, setValue] = useState<string[]>(initial);
    return (
      <Combobox
        multiple
        options={TREE}
        value={value}
        onValueChange={(next) => {
          onValueChange?.(next);
          setValue(next);
        }}
        label="Functional areas"
      />
    );
  }

  it('folds an option under the one it names, behind a disclosure where the fold starts', async () => {
    const user = userEvent.setup();
    render(<Tree />);
    expect(labels()).toEqual(['Agents', 'Harnesses', 'Sessions']);
    const more = screen.getByRole('button', { name: 'Show 2 more under Harnesses' });
    expect(more.textContent).toBe('Show 2 more');
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(more.getAttribute('aria-controls')).toBe(screen.getByRole('listbox').id);
    expect(option('Harnesses').compareDocumentPosition(more)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(more.compareDocumentPosition(option('Sessions'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    // The arrows walk what is shown: from Harnesses straight to Sessions.
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(highlighted()).toBe(option('Sessions'));
  });

  it('a search finds a folded option, shows each row’s context before its description, and draws no disclosure', async () => {
    const user = userEvent.setup();
    render(<Tree />);
    // No context while the tree shows where a row sits.
    expect(option('Harnesses').textContent).toBe('Harnesses');

    await user.keyboard('proto');
    expect(labels()).toEqual(['ACP']);
    expect(option('ACP').textContent).toBe('ACPAgents › Harnesses · The protocol');
    expect(screen.queryByRole('button')).toBeNull();

    await user.clear(search());
    await user.keyboard('harn');
    expect(option('Harnesses').textContent).toBe('HarnessesAgents');
    expect(labels()).toEqual(['Harnesses']);
  });

  it('opens and closes a fold by pointer, leaving focus in the search box', async () => {
    const user = userEvent.setup();
    render(<Tree />);
    await user.click(screen.getByRole('button', { name: 'Show 2 more under Harnesses' }));
    expect(labels()).toEqual(['Agents', 'Harnesses', 'ACP', 'dsh', 'Sessions']);
    expect(option('ACP').style.paddingInlineStart).toBe('2.5rem');
    const fewer = screen.getByRole('button', { name: 'Show fewer under Harnesses' });
    expect(fewer.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(search());

    await user.click(fewer);
    expect(labels()).toEqual(['Agents', 'Harnesses', 'Sessions']);
  });

  it('Tab reaches a disclosure, Enter and Space toggle it, and it never submits the form', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((event: { preventDefault: () => void }) => {
      event.preventDefault();
    });
    render(
      <form onSubmit={onSubmit}>
        <Tree />
      </form>,
    );
    await user.tab();
    const more = screen.getByRole('button', { name: 'Show 2 more under Harnesses' });
    expect(document.activeElement).toBe(more);
    await user.keyboard('{Enter}');
    expect(labels()).toContain('dsh');
    expect(document.activeElement?.getAttribute('aria-expanded')).toBe('true');
    await user.keyboard(' ');
    expect(labels()).not.toContain('dsh');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('never folds a selected option, nor one picked or unpicked since the list opened', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<Tree initial={['dsh']} onValueChange={onValueChange} />);
    expect(labels()).toEqual(['Agents', 'Harnesses', 'dsh', 'Sessions']);
    expect(option('dsh').getAttribute('aria-selected')).toBe('true');
    // The fold counts only what is not in sight.
    await user.click(screen.getByRole('button', { name: 'Show 1 more under Harnesses' }));
    await user.click(option('ACP'));
    expect(onValueChange).toHaveBeenLastCalledWith(['dsh', 'acp']);
    // Everything in it is in sight now, so it has nothing left to fold, and no disclosure.
    expect(screen.queryByRole('button')).toBeNull();

    // Unpicked, ACP stays where the pointer left it.
    await user.click(option('ACP'));
    expect(onValueChange).toHaveBeenLastCalledWith(['dsh']);
    expect(labels()).toEqual(['Agents', 'Harnesses', 'ACP', 'dsh', 'Sessions']);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
