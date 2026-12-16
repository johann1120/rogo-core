// @vitest-environment jsdom
// The detailed design's card (_plans/mvp-rework/07-design-split.md, 7.8): the files grouped by the
// functional area they land in, the areas the detail lands in beyond the high-level design, and an
// empty state for a step that produced nothing yet.

import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { snapshot as buildSnapshot, record } from '../../../shared/lib/__fixtures__/snapshot';

import { areasBeyond, DetailedDesignPanel, filesByArea } from './DetailedDesignPanel';

afterEach(cleanup);

const FILES = [
  {
    path: 'src/invoices/write.ts',
    status: 'new',
    components: ['P1'],
    areas: ['billing'],
    change: ['Writes an invoice.'],
  },
  {
    path: 'src/dispatch.ts',
    status: 'existing',
    components: ['P2'],
    areas: ['engine', 'billing'],
    change: ['Dispatches to the writer.'],
  },
  { path: 'src/legacy.ts', status: 'removed', components: ['P2'], change: ['Goes.'] },
];

const DETAIL = {
  depth: 'minimal',
  summary: ['The invoice writer and its dispatch.'],
  narrative: 'Two files.',
  files: FILES,
  otherArtifacts: [
    {
      kind: 'setting',
      name: 'billing.enabled',
      change: ['Added, off.'],
      components: ['P1'],
      areas: ['ledger'],
    },
  ],
  verification: [],
  openQuestions: [],
};

// The high-level design names `billing` and `engine`: the artifact's `ledger` is beyond it.
const DESIGN = record({
  id: 'rec-design',
  activityType: 'solution_architect',
  outputData: {
    payload: {
      components: [
        { key: 'P1', areas: ['billing'] },
        { key: 'P2', areas: ['engine'] },
      ],
    },
  },
});

function renderPanel(payload: Record<string, unknown> | null) {
  const detail = record({
    id: 'rec-detail',
    activityType: 'detailed_design',
    outputData: payload === null ? null : { contractId: 'detailed_design@1', payload },
  });
  return render(
    <DetailedDesignPanel
      record={detail}
      snapshot={buildSnapshot({ crActivityRecords: [DESIGN, detail] })}
    />,
  );
}

describe('DetailedDesignPanel', () => {
  it('lists the files grouped by area — a file in two areas under each, an unplaced one apart', () => {
    renderPanel(DETAIL);
    const billing = within(screen.getByTestId('area-billing'));
    expect(billing.getByText('src/invoices/write.ts')).toBeTruthy();
    expect(billing.getByText('src/dispatch.ts')).toBeTruthy();
    const engine = within(screen.getByTestId('area-engine'));
    expect(engine.getByText('src/dispatch.ts')).toBeTruthy();
    expect(engine.queryByText('src/invoices/write.ts')).toBeNull();
    expect(within(screen.getByTestId('area-Not placed')).getByText('src/legacy.ts')).toBeTruthy();
    expect(within(screen.getByTestId('other-artifacts')).getByText('billing.enabled')).toBeTruthy();
  });

  it('names the areas beyond the high-level design', () => {
    renderPanel(DETAIL);
    expect(within(screen.getByTestId('areas-beyond')).getByText('ledger')).toBeTruthy();
    expect(screen.getByTestId('beyond-highlight').textContent).toContain(
      '1 area beyond the high-level design',
    );
  });

  it('shows no beyond list when every area is the high-level design’s', () => {
    renderPanel({ ...DETAIL, otherArtifacts: [] });
    expect(screen.queryByTestId('areas-beyond')).toBeNull();
  });

  // 15-functional-domain-gates (15.6): a detail with a functional area list shows the list, new
  // and amended entries marked; nothing is "beyond" it.
  it('shows the functional area list instead of the areas beyond', () => {
    renderPanel({
      ...DETAIL,
      functionalAreas: [
        { status: 'existing', functionalAreaId: 'engine', role: 'primary', reason: 'r' },
        {
          status: 'new',
          functionalAreaId: 'ledger',
          role: 'touched',
          reason: 'r',
          name: 'Ledger',
          purpose: 'p',
          dir: 'src/ledger',
        },
      ],
    });
    const listed = within(screen.getByTestId('functional-area-list'));
    expect(listed.getByText('ledger')).toBeTruthy();
    expect(listed.getByText('new')).toBeTruthy();
    expect(listed.getByText('touched · src/ledger')).toBeTruthy();
    expect(screen.queryByTestId('areas-beyond')).toBeNull();
    expect(screen.queryByTestId('beyond-highlight')).toBeNull();
  });

  it('says so when the step has produced nothing yet', () => {
    renderPanel(null);
    expect(screen.getByTestId('detailed-design-empty').textContent).toContain(
      'No detailed design yet',
    );
  });
});

describe('the pure helpers', () => {
  it('groups files by each area they land in, in first-seen order', () => {
    expect(
      filesByArea(FILES).map((group) => [group.area, group.files.map((file) => file['path'])]),
    ).toEqual([
      ['billing', ['src/invoices/write.ts', 'src/dispatch.ts']],
      ['engine', ['src/dispatch.ts']],
      ['Not placed', ['src/legacy.ts']],
    ]);
  });

  it('leaves `unmapped` out of the areas beyond, and says nothing without a high-level design', () => {
    const lines = [{ areas: ['unmapped'] }, { areas: ['ledger'] }];
    expect(areasBeyond(lines, new Set(['billing']))).toEqual(['ledger']);
    expect(areasBeyond(lines, null)).toEqual([]);
  });
});
