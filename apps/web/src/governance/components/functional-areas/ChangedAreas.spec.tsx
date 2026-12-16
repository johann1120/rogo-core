// @vitest-environment jsdom

// "Changed so far" (_plans/initiatives-and-epics/detailed-design-stage3.md,
// 5c): each area a work item's change requests changed, with its file count,
// named from the catalog; one no change request declared marked "not
// declared"; the repository named when they span several; nothing while it is
// unread, and "Nothing committed yet" when nothing is.

import type { FunctionalArea, RepositoryFunctionalAreas } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { ChangedAreas } from './ChangedAreas';

afterEach(cleanup);

const ROGO = '0b6f8f6e-1d5c-4f7e-9a39-6f1f7c2a0001';
const AUDIT = '0b6f8f6e-1d5c-4f7e-9a39-6f1f7c2a0002';

function area(id: string, name: string): FunctionalArea {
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
  };
}

function repository(repositoryId: string, name: string, areas: FunctionalArea[]) {
  return {
    repositoryId,
    repositoryName: name,
    hasCodeMap: true,
    areas,
    warnings: [],
    refreshedAt: '2026-09-28T00:00:00.000Z',
  } satisfies RepositoryFunctionalAreas;
}

const CATALOG = [
  repository(ROGO, 'rogo-mvp', [area('orchestration', 'Orchestration'), area('api', 'The api')]),
  repository(AUDIT, 'rogo-admin', [area('ledger', 'Ledger')]),
];

describe('ChangedAreas', () => {
  it('names each area with its files, and marks one not declared', () => {
    render(
      <ChangedAreas
        repositories={CATALOG}
        changed={[
          { repositoryId: ROGO, areaId: 'orchestration', files: 5, undeclared: false },
          { repositoryId: ROGO, areaId: 'api', files: 1, undeclared: true },
        ]}
      />,
    );
    const chips = screen.getAllByText(/files?$/u).map((el) => el.parentElement?.textContent);
    expect(chips).toEqual(['Orchestration5 files', 'The api1 filenot declared']);
    expect(screen.getByText('not declared').parentElement?.dataset['undeclared']).toBe('true');
    expect(screen.queryByText('rogo-mvp /')).toBeNull();
  });

  it('names the repository when they span several', () => {
    render(
      <ChangedAreas
        repositories={CATALOG}
        changed={[
          { repositoryId: ROGO, areaId: 'api', files: 2, undeclared: false },
          { repositoryId: AUDIT, areaId: 'ledger', files: 3, undeclared: false },
        ]}
      />,
    );
    expect(screen.queryByText('rogo-mvp /')).not.toBeNull();
    expect(screen.queryByText('rogo-admin /')).not.toBeNull();
  });

  // Plan step 2.2/2.4 (functional-area-hierarchy): a level-3 functional area chips by its name,
  // its full path on hover; a former id is named as what it became.
  it('names a level-3 functional area by name, path on hover, and a former id as what it became', () => {
    const DEEP = [
      repository(ROGO, 'rogo-mvp', [
        area('orchestration', 'Orchestration'),
        { ...area('workflow', 'Workflow'), parent: 'orchestration', depth: 1 },
        {
          ...area('replay', 'Replay'),
          parent: 'workflow',
          depth: 2,
          formerly: ['history-replay'],
        },
      ]),
    ];
    render(
      <ChangedAreas
        repositories={DEEP}
        changed={[
          { repositoryId: ROGO, areaId: 'replay', files: 2, undeclared: false },
          { repositoryId: ROGO, areaId: 'history-replay', files: 1, undeclared: false },
        ]}
      />,
    );
    const chips = document.querySelectorAll<HTMLElement>('[data-slot="changed-area"]');
    expect([...chips].map((chip) => chip.textContent)).toEqual(['Replay2 files', 'Replay1 file']);
    expect(chips[0]?.title).toBe(
      'Orchestration › Workflow › Replay (replay) in rogo-mvp: Replay purpose',
    );
    expect(chips[1]?.title).toBe(
      'Orchestration › Workflow › Replay (replay, formerly history-replay) in rogo-mvp: Replay purpose',
    );
  });

  it('says nothing while unread, and so when nothing is committed', () => {
    const { container } = render(<ChangedAreas repositories={CATALOG} changed={null} />);
    expect(container.innerHTML).toBe('');
    render(<ChangedAreas repositories={CATALOG} changed={[]} />);
    expect(screen.queryByText('Nothing committed yet')).not.toBeNull();
  });
});
