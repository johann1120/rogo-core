// @vitest-environment jsdom

// A work item's project, or an Epic's projects: grouped by product with each
// project's repositories beside it; single choice closes on the pick,
// multiple toggles and stays open; a removed project shows and, with several,
// can be unticked. Driven by pointer and by keyboard.

import type { ChoiceProduct } from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Label } from '@/shared/components/ui/label';

import { ProjectPicker } from './ProjectPicker';

afterEach(cleanup);

const PRODUCTS: ChoiceProduct[] = [
  {
    id: 'prod-platform',
    name: 'Rogo Platform',
    projects: [
      {
        id: 'pj-pipeline',
        name: 'Pipeline',
        repositories: [
          { id: 'r1', name: 'rogo-mvp' },
          { id: 'r2', name: 'rogo-admin' },
        ],
      },
      { id: 'pj-docs', name: 'Docs', repositories: [] },
    ],
  },
  {
    id: 'prod-site',
    name: 'Website',
    projects: [{ id: 'pj-landing', name: 'Landing', repositories: [{ id: 'r3', name: 'site' }] }],
  },
];

function Harness({
  initial = [],
  multiple = false,
  invalid = false,
  products = PRODUCTS,
  onChange,
}: {
  readonly initial?: string[];
  readonly multiple?: boolean;
  readonly invalid?: boolean;
  readonly products?: ChoiceProduct[];
  readonly onChange?: (ids: string[]) => void;
}) {
  const [value, setValue] = useState<string[]>(initial);
  return (
    <div>
      <Label htmlFor="f-project">{multiple ? 'Projects' : 'Project'}</Label>
      <ProjectPicker
        id="f-project"
        products={products}
        value={value}
        multiple={multiple}
        invalid={invalid}
        onChange={(ids) => {
          onChange?.(ids);
          setValue(ids);
        }}
      />
    </div>
  );
}

function trigger(): HTMLElement {
  return screen.getByRole('button', { name: /^Projects?$/ });
}

function option(name: string): HTMLElement {
  return screen.getByRole('option', { name: (accessible) => accessible.startsWith(name) });
}

describe('ProjectPicker — one project', () => {
  it('is named by its label and asks for a project when none is chosen', () => {
    render(<Harness />);
    expect(trigger().id).toBe('f-project');
    expect(trigger().textContent).toBe('Choose a project');
    expect(trigger().getAttribute('aria-haspopup')).toBe('listbox');
    expect(trigger().getAttribute('aria-invalid')).toBeNull();
  });

  it('groups the projects by product, each with its repositories', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());

    expect(screen.getByRole('combobox').getAttribute('placeholder')).toBe('Find a project');
    const platform = screen.getByRole('group', { name: 'Rogo Platform' });
    expect(within(platform).getAllByRole('option')).toHaveLength(2);
    expect(within(platform).getByRole('option', { name: /^Pipeline/ }).textContent).toBe(
      'Pipelinerogo-mvp, rogo-admin',
    );
    expect(within(platform).getByRole('option', { name: /^Docs/ }).textContent).toBe('Docs');
    const site = screen.getByRole('group', { name: 'Website' });
    expect(within(site).getByRole('option').textContent).toBe('Landingsite');
    expect(screen.getByText('A request, bug or tech debt item names one project.')).toBeTruthy();
  });

  it('closes on a pick and shows the chosen project as its org path', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.click(trigger());
    await user.click(option('Landing'));

    expect(onChange).toHaveBeenCalledWith(['pj-landing']);
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(trigger().textContent).toBe('Website›Landing');
    expect(document.activeElement).toBe(trigger());
  });

  it('replaces the project rather than adding one', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness initial={['pj-pipeline']} onChange={onChange} />);
    await user.click(trigger());
    expect(option('Pipeline').getAttribute('aria-selected')).toBe('true');
    await user.click(option('Docs'));
    expect(onChange).toHaveBeenLastCalledWith(['pj-docs']);
  });

  it('opens, finds and picks by keyboard alone', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.tab();
    expect(document.activeElement).toBe(trigger());
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(screen.getByRole('combobox'));
    // The product's name finds its projects.
    await user.keyboard('website{Enter}');

    expect(onChange).toHaveBeenCalledWith(['pj-landing']);
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it('Esc closes without a change', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness initial={['pj-docs']} onChange={onChange} />);
    await user.click(trigger());
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('names the project alone when the customer has one product', () => {
    render(<Harness initial={['pj-docs']} products={PRODUCTS.slice(0, 1)} />);
    expect(trigger().textContent).toBe('Docs');
  });

  it('says so when the customer has no projects', async () => {
    const user = userEvent.setup();
    render(<Harness products={[]} />);
    await user.click(trigger());
    expect(screen.getByRole('status').textContent).toBe('This customer has no projects.');
  });

  it('marks itself invalid', () => {
    render(<Harness invalid />);
    expect(trigger().getAttribute('aria-invalid')).toBe('true');
  });

  it('shows a removed project, and a pick replaces it', async () => {
    const user = userEvent.setup();
    render(<Harness initial={['pj-gone']} />);
    expect(trigger().textContent).toBe('removed project');
    await user.click(trigger());
    expect(screen.queryByRole('option', { name: 'removed project' })).toBeNull();
    await user.click(option('Docs'));
    expect(trigger().textContent).toBe('Rogo Platform›Docs');
  });
});

describe('ProjectPicker — several projects', () => {
  it('asks for projects and explains that an Epic can span several', async () => {
    const user = userEvent.setup();
    render(<Harness multiple />);
    expect(trigger().textContent).toBe('Choose projects');
    await user.click(trigger());
    expect(screen.getByRole('listbox').getAttribute('aria-multiselectable')).toBe('true');
    expect(screen.getByText('An Epic can span several projects.')).toBeTruthy();
  });

  it('toggles projects and stays open', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness multiple onChange={onChange} />);
    await user.click(trigger());
    await user.click(option('Pipeline'));
    await user.click(option('Landing'));

    expect(onChange).toHaveBeenLastCalledWith(['pj-pipeline', 'pj-landing']);
    expect(screen.getByRole('combobox')).toBeTruthy();
    expect(option('Pipeline').getAttribute('aria-selected')).toBe('true');
    expect(option('Landing').getAttribute('aria-selected')).toBe('true');

    await user.click(option('Pipeline'));
    expect(onChange).toHaveBeenLastCalledWith(['pj-landing']);
    expect(option('Pipeline').getAttribute('aria-selected')).toBe('false');
  });

  it('toggles by keyboard', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness multiple onChange={onChange} />);
    await user.click(trigger());
    await user.keyboard('{Enter}{ArrowDown}{ArrowDown}{Enter}');
    expect(onChange).toHaveBeenLastCalledWith(['pj-pipeline', 'pj-landing']);
    await user.keyboard('{Escape}');
    expect(trigger().textContent).toBe('Rogo Platform›PipelineWebsite›Landing');
  });

  it('lists a removed project ticked under Removed, so it can be unticked', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness multiple initial={['pj-docs', 'pj-gone']} onChange={onChange} />);
    expect(trigger().textContent).toBe('Rogo Platform›Docsremoved project');

    await user.click(trigger());
    const removed = within(screen.getByRole('group', { name: 'Removed' })).getByRole('option');
    expect(removed.textContent).toBe('removed project');
    expect(removed.getAttribute('aria-selected')).toBe('true');

    await user.click(removed);
    expect(onChange).toHaveBeenLastCalledWith(['pj-docs']);
    expect(screen.queryByRole('group', { name: 'Removed' })).toBeNull();
  });
});
