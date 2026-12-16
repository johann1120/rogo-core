// @vitest-environment jsdom

// Functional areas, read only: names from the catalog, the path and the id on
// hover, the path for a name that repeats, the list's compact cell, and an
// area that has left its code map marked rather than dropped.

import type { FunctionalArea, RepositoryFunctionalAreas } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';

import { FunctionalAreaChips } from './FunctionalAreaChips';

afterEach(cleanup);

const ROGO = '0b6f8f6e-1d5c-4f7e-9a39-6f1f7c2a0001';
const AUDIT = '0b6f8f6e-1d5c-4f7e-9a39-6f1f7c2a0002';
const GONE = '0b6f8f6e-1d5c-4f7e-9a39-6f1f7c2a0009';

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
    hasCodeMap: true,
    areas,
    warnings: [],
    refreshedAt: '2026-09-27T10:00:00.000Z',
  };
}

const CATALOG = [
  repository(ROGO, 'rogo', [
    area('orchestration', 'Orchestration'),
    area('agents', 'Agents'),
    area('workbench', 'Workbench'),
    area('agents-harness', 'Harnesses', { parent: 'agents', depth: 1 }),
    area('agents-sessions', 'Sessions', { parent: 'agents', depth: 1 }),
    area('workbench-sessions', 'Sessions', { parent: 'workbench', depth: 1 }),
  ]),
  repository(AUDIT, 'audit', [area('landing', 'Landing')]),
];

const rogo = (functionalAreaId: string) => ({ repositoryId: ROGO, functionalAreaId });

function chips(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[data-slot="functional-area-chip"]')];
}

function chip(text: string): HTMLElement {
  const found = chips().find((el) => el.textContent.includes(text));
  if (found === undefined) throw new Error(`no chip reading ${text}`);
  return found;
}

describe('FunctionalAreaChips', () => {
  it('shows each name, with the full path, id, repository and purpose on hover', async () => {
    const user = userEvent.setup();
    render(<FunctionalAreaChips repositories={CATALOG} areas={[rogo('agents-harness')]} />);
    const harnesses = chip('Harnesses');
    expect(harnesses.textContent).toBe('Harnesses');
    await user.hover(harnesses);
    expect(harnesses.title).toBe('Agents › Harnesses (agents-harness) in rogo: Harnesses purpose');
  });

  it('shows the path of a child whose name repeats elsewhere in its tree', () => {
    render(
      <FunctionalAreaChips
        repositories={CATALOG}
        areas={[rogo('agents-sessions'), rogo('workbench-sessions'), rogo('orchestration')]}
      />,
    );
    expect(chips().map((el) => el.textContent)).toEqual([
      'Agents › Sessions',
      'Workbench › Sessions',
      'Orchestration',
    ]);
  });

  it('marks an area its map no longer declares, and keeps it', () => {
    render(
      <FunctionalAreaChips repositories={CATALOG} areas={[rogo('agents'), rogo('retired')]} />,
    );
    const retired = chip('retired');
    expect(retired.dataset['stale']).toBe('true');
    expect(retired.textContent).toBe('retirednot in the code map');
    expect(retired.title).toBe('retired is no longer in rogo’s code map');
    expect(retired.className).toContain('text-warning');
    expect(chip('Agents').dataset['stale']).toBeUndefined();
  });

  it('shows the bare id of a repository it was not given, unmarked', () => {
    render(
      <FunctionalAreaChips
        repositories={CATALOG}
        areas={[{ repositoryId: GONE, functionalAreaId: 'billing' }]}
      />,
    );
    expect(chip('billing').dataset['stale']).toBeUndefined();
    expect(chip('billing').title).toBe('billing');
  });

  it('names the repository only when the areas span more than one', () => {
    const { unmount } = render(
      <FunctionalAreaChips repositories={CATALOG} areas={[rogo('agents'), rogo('workbench')]} />,
    );
    expect(screen.queryByText('rogo /')).toBeNull();
    unmount();

    render(
      <FunctionalAreaChips
        repositories={CATALOG}
        areas={[rogo('agents'), { repositoryId: AUDIT, functionalAreaId: 'landing' }]}
      />,
    );
    expect(chip('Agents').textContent).toBe('rogo /Agents');
    expect(chip('Landing').textContent).toBe('audit /Landing');
  });

  it('draws the leading areas as primary, and adds a line to the hover', () => {
    render(
      <FunctionalAreaChips
        repositories={CATALOG}
        areas={[rogo('agents'), rogo('workbench')]}
        primaryCount={1}
        describe={(value) =>
          value.functionalAreaId === 'agents' ? 'why: sessions move' : undefined
        }
      />,
    );
    expect(chip('Agents').dataset['primary']).toBe('true');
    expect(screen.getByRole('img', { name: 'Primary functional area' })).toBeTruthy();
    expect(chip('Agents').title).toBe(
      'Agents (agents) in rogo: Agents purpose\nwhy: sessions move',
    );
    expect(chip('Workbench').dataset['primary']).toBeUndefined();
  });

  it('compact: the first name and how many more, every id on hover', () => {
    render(
      <FunctionalAreaChips
        compact
        repositories={CATALOG}
        areas={[rogo('orchestration'), rogo('agents'), rogo('agents-harness')]}
      />,
    );
    const cell = screen.getByText('Orchestration').parentElement;
    expect(cell?.textContent).toBe('Orchestration+2');
    expect(cell?.title).toBe('rogo / orchestration, rogo / agents, rogo / agents-harness');
    expect(chips()).toHaveLength(0);
  });

  it('compact: marks a first area that has gone, and says so on hover', () => {
    render(<FunctionalAreaChips compact repositories={CATALOG} areas={[rogo('retired')]} />);
    const name = screen.getByText('retired');
    expect(name.dataset['stale']).toBe('true');
    expect(name.className).toContain('text-warning');
    expect(name.parentElement?.title).toBe('rogo / retired (not in the code map)');
  });

  it('shows a dash, or the text it is given, for no areas', () => {
    const { unmount } = render(<FunctionalAreaChips repositories={CATALOG} areas={[]} />);
    expect(screen.getByText('—')).toBeTruthy();
    unmount();
    render(<FunctionalAreaChips repositories={CATALOG} areas={[]} emptyText="From its epics" />);
    expect(screen.getByText('From its epics')).toBeTruthy();
  });
});
