// @vitest-environment jsdom
// The design card is where an owner judges a map proposal before approving
// the design that carries it (architect-grooms-the-code-map Phase 3), and
// where a reviewer reads the whole design document — approach, components,
// alternatives, analyses, risks, verification — in one place instead of as
// JSON (activity-ux-and-plan-progress Phase 4).
//
// Fixtures are built through the real `storedSubmitDesignSchema.parse()` rather
// than hand-typed casts: a fixture that does not satisfy the contract a design
// is stored under is not a fixture worth trusting. The stored schema, since the
// architect's submit no longer carries the analyses and verification
// (design-levels-adoption 5.2): the card still shows them for a design stored
// with them.

import { storedSubmitDesignSchema } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { expectFolded } from '../../../../shared/lib/__fixtures__/brief';
import { snapshot as buildSnapshot, record } from '../../../../shared/lib/__fixtures__/snapshot';

import { SolutionDesignPanel } from './SolutionDesignPanel';

// The design's diagrams draw through `MermaidView` (high-level-design 7.5);
// the real package needs a layout engine, so a stand-in draws a marker SVG.
vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(() => Promise.resolve({ svg: '<svg data-testid="drawn-diagram"></svg>' })),
  },
}));

// jsdom has no layout engine, so `Element.scrollIntoView` (which the citation
// dialog calls to jump to the cited line) doesn't exist there.
Element.prototype.scrollIntoView = vi.fn();

const CITATION = { path: 'src/index.js', line: 3, justification: 'Dispatches by name.' };

// A `depth: 'full'` design touching three areas — one declared (`engine`),
// one this design's own map proposal adds (`billing`), one with nowhere to
// live (`unmapped`) — plus an amendment to a fourth area (`web`) that none of
// its components land in. Exercises every collapsed fold at once: diagrams,
// analyses, risks with an owner and trigger, alternatives with tradeoffs,
// verification with a shape, assumptions, and the non-blocking leftovers.
const fullPayload = storedSubmitDesignSchema.parse({
  depth: 'full',
  context: ['Add a new invoicing capability alongside the existing dispatch engine.'],
  goals: ['Send an invoice for a completed job.'],
  nonGoals: ['Handle refunds.'],
  approach: {
    summary: ['Register the new operation beside the existing one.'],
    narrative: 'The entry point dispatches to a new invoice writer.',
    diagrams: [{ title: 'Dispatch flow', mermaid: 'graph TD; A-->B;' }],
  },
  components: [
    {
      name: 'Entry point',
      change: 'modified',
      responsibility: ['Dispatch the named operation.'],
      satisfies: ['R1'],
      areas: ['engine'],
      citations: [CITATION],
    },
    {
      name: 'Invoice writer',
      change: 'new',
      responsibility: ['Writes invoices.'],
      satisfies: ['R2'],
      areas: ['billing'],
      citations: [CITATION],
    },
    {
      name: 'Leftover script',
      change: 'new',
      responsibility: ['A script nobody mapped.'],
      satisfies: [],
      areas: ['unmapped'],
      citations: [CITATION],
    },
  ],
  mapProposal: [
    {
      kind: 'add',
      dir: 'apps/api/src/billing',
      functionalArea: 'billing',
      name: 'Billing',
      purpose: 'Invoices customers.',
      features: ['Send an invoice'],
      parent: 'engine',
      rigor: 'full',
      sensitivity: 'critical',
      reason: 'Engine is the pipeline; invoicing is a capability of its own.',
    },
    {
      kind: 'amend',
      functionalArea: 'web',
      changes: { purpose: 'The web app and its review surface.' },
      reason: 'The purpose predates the review surface.',
    },
  ],
  interfaceChanges: [],
  dataModelChanges: [],
  decisions: [
    {
      id: 'D1',
      slug: 'use-dedicated-writer',
      title: 'Use a dedicated writer',
      context: 'Billing needs an owner separate from dispatch.',
      decision: 'Introduce a dedicated Invoice writer component.',
      consequences: 'Keeps billing isolated from the dispatch engine.',
      reversibility: 'two_way',
    },
  ],
  derivedRequirements: [
    {
      id: 'D1',
      statement: ['Invoice numbers must be unique.'],
      rationale: 'Ledger integrity.',
      fromDecisionId: 'D1',
    },
  ],
  risks: [
    {
      id: 'RISK1',
      risk: 'Invoice numbers could collide under concurrent writes.',
      severity: 'high',
      accepted: false,
      owner: 'design',
      trigger: 'Two invoices created in the same request window.',
    },
  ],
  assumptions: {
    none: false,
    items: [{ assumption: 'Invoice numbers are unique per tenant.' }],
  },
  verification: [
    {
      requirementId: 'R2',
      method: 'test',
      shape: 'example',
      strategy: 'Unit test the writer under concurrency.',
    },
  ],
  openQuestions: [
    { question: 'Should refunds reuse the same writer?', owner: 'requester', blocking: true },
    { question: 'Should invoice numbers be zero-padded?', owner: 'design', blocking: false },
  ],
  notAddressed: [],
  documentConformance: [],
  mustCoverEcho: [{ item: 'Invoice numbering', where: 'design.md#invoice-numbering' }],
  alternatives: [
    {
      id: 'ALT0',
      title: 'Do nothing',
      isDoNothing: true,
      approach: ['Keep invoicing a manual process.'],
      tradeoffs: { pros: ['No engineering work'], cons: ['Stays manual forever'] },
      whyRejected: ['Manual invoicing does not scale past a handful of customers.'],
    },
    {
      id: 'ALT1',
      title: 'Extend the engine directly',
      isDoNothing: false,
      approach: ['Add invoicing methods onto Entry point.'],
      tradeoffs: { pros: ['Fewer files'], cons: ['Couples billing to the dispatch engine'] },
      whyRejected: ['Couples an unrelated concern to the dispatch engine.'],
    },
    {
      id: 'ALT2',
      title: 'A separate billing service',
      isDoNothing: false,
      approach: ['Stand up a new service for billing.'],
      tradeoffs: { pros: ['Fully isolated'], cons: ['Needs its own deploy'] },
      whyRejected: ['Too much infrastructure for one operation.'],
    },
  ],
  analyses: {
    strideRows: [
      {
        element: 'Dispatch path',
        threat: 'tampering',
        scenario: 'A forged invoice number is submitted.',
        resolution: { kind: 'mitigation', text: 'Validate invoice numbers server-side.' },
      },
    ],
    failureMatrix: [
      {
        dependency: 'Database',
        mode: 'timeout',
        behavior: 'Retry once then fail the request.',
        resolution: { kind: 'accepted_risk', riskId: 'RISK1' },
      },
    ],
    capacityMath: [
      {
        quantity: 'invoices/min',
        formula: 'jobs/min * 1',
        inputs: [{ name: 'jobs/min', value: '5', source: CITATION }],
        result: '5/min',
        headroom: '10x',
      },
    ],
  },
});

// A `depth: 'minimal'` design with nothing to warn about: no map proposal, no
// unmapped component, no blocking question, no high risk. Exercises the other
// branch of the schema's discriminated union and every "chip absent" path.
const minimalPayload = storedSubmitDesignSchema.parse({
  depth: 'minimal',
  context: ['A small fix to the entry point.'],
  goals: ['Fix the off-by-one in the dispatcher.'],
  nonGoals: [],
  approach: {
    summary: ['Adjust the loop bound.'],
    narrative: 'The dispatcher loop reads one past the last operation; stop it one earlier.',
    diagrams: [],
  },
  components: [
    {
      name: 'Entry point',
      change: 'modified',
      responsibility: ['Dispatch the named operation.'],
      satisfies: ['R1'],
      citations: [CITATION],
    },
  ],
  mapProposal: [],
  interfaceChanges: [],
  dataModelChanges: [],
  decisions: [],
  derivedRequirements: [],
  risks: [
    {
      id: 'RISK1',
      risk: 'None of consequence.',
      severity: 'low',
      accepted: true,
      owner: 'design',
      trigger: 'Never.',
    },
  ],
  assumptions: { none: true, reason: ['Nothing needed clarifying.'] },
  verification: [],
  openQuestions: [
    { question: 'A question nobody is blocked on.', owner: 'design', blocking: false },
  ],
  notAddressed: [],
  documentConformance: [],
  mustCoverEcho: [],
  alternatives: [],
});

// Narrows `Array.prototype.find`'s result without a type assertion — this
// project's eslint config wants a non-null assertion here, biome forbids one;
// a runtime-checked helper satisfies both.
function mustFind<T>(items: readonly T[], predicate: (item: T) => boolean): T {
  const found = items.find((item) => predicate(item));
  if (found === undefined) throw new Error('mustFind: no matching element');
  return found;
}

// R1/R2 so `RequirementChip` resolves the ids `fullPayload`'s components and
// verification entries name — a bare id with nothing behind it is exactly
// the gap this panel used to leave a reviewer with.
function intakeRecord() {
  return record({
    activityType: 'request_intake',
    outputData: {
      payload: {
        request: { restated: ['Add invoicing'], kind: 'feature' },
        verdict: { outcome: 'proceed', reason: ['Clear ask'] },
        requirements: [
          {
            id: 'R1',
            title: 'Dispatch by name',
            type: 'functional',
            statement: ['Dispatch the named operation.'],
            acceptanceCriteria: [
              { id: 'R1-AC1', criterion: 'Dispatches by name', shape: 'example' },
            ],
          },
          {
            id: 'R2',
            title: 'Invoice on completion',
            type: 'functional',
            statement: ['Write an invoice for a completed job.'],
            acceptanceCriteria: [
              { id: 'R2-AC1', criterion: 'Writes an invoice', shape: 'example' },
            ],
          },
        ],
        smells: [],
        decisions: [],
        scope: { in: ['invoicing'], out: [] },
        areas: [{ area: 'unmapped', role: 'primary', reason: 'no map yet' }],
        constraints: [],
        openQuestions: [],
      },
    },
  });
}

function panel(payload: unknown) {
  const design = record({ activityType: 'solution_architect', outputData: { payload } });
  return (
    <SolutionDesignPanel
      record={design}
      snapshot={buildSnapshot({ crActivityRecords: [intakeRecord(), design] })}
      crId="cr-1"
      apiUrl="http://api.test"
      accessToken="t"
    />
  );
}

// The unmapped count (plan-review-on-the-shared-doer-reviewer-base 2.7): the record's saved
// `unmappedComponents` part where it stored the payload shown — the legacy flat key and the
// delivery layout's part alike — and the panel's own count of a draft's `submitted`.
function panelOf(outputData: Record<string, unknown>) {
  const design = record({ activityType: 'solution_architect', outputData });
  return (
    <SolutionDesignPanel
      record={design}
      snapshot={buildSnapshot({ crActivityRecords: [intakeRecord(), design] })}
    />
  );
}

function the<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('not on the page');
  return value;
}

const fold = () => screen.queryByText(/^What was tried/);

describe('SolutionDesignPanel — what was tried', () => {
  afterEach(cleanup);

  const TRIED = [
    {
      path: 'src/list.test.ts',
      content: 'it("keeps the list after Close", () => {});\n',
      at: '2026-12-26T10:00:00.000Z',
      results: [
        {
          check: 'unit-tests',
          state: 'failed',
          output: 'expected 3, got 0',
          at: '2026-12-26T10:01:00.000Z',
        },
        { check: 'unit-tests', state: 'passed', at: '2026-12-26T10:05:00.000Z' },
      ],
    },
    {
      path: 'src/list.ts',
      content: 'export const KEEP = true;\n',
      diff: '-export const KEEP = false;\n+export const KEEP = true;',
      at: '2026-12-26T10:02:00.000Z',
      results: [],
    },
  ];

  it('lists each trial after the risks, with every result, and "not run" where there is none', () => {
    render(panelOf({ payload: fullPayload, experiments: TRIED }));
    const summary = fold();
    expect(summary?.textContent).toBe('What was tried (2)');
    const risks = screen.getByText(/^Risks \(/);
    expect(
      risks.compareDocumentPosition(the(summary)) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    const trials = within(screen.getByRole('list', { name: 'What was tried' })).getAllByTestId(
      'experiment',
    );
    expect(trials).toHaveLength(2);
    const first = within(the(trials[0]));
    expect(trials[0]?.textContent).toContain('src/list.test.ts');
    expect(first.getAllByTestId('experiment-result').map((row) => row.textContent)).toEqual([
      expect.stringContaining('failed'),
      expect.stringContaining('passed'),
    ]);
    expect(first.getByTestId('experiment-output').textContent).toBe('expected 3, got 0');
    expect(first.getByTestId('experiment-code').textContent).toContain(
      'keeps the list after Close',
    );
    expect(first.queryByText('not run')).toBeNull();

    const second = within(the(trials[1]));
    expect(second.getByText('not run')).toBeTruthy();
    expect(second.queryByTestId('experiment-result')).toBeNull();
    expect(second.getByTestId('experiment-diff').textContent).toContain(
      '+export const KEEP = true;',
    );
  });

  it('keeps the code, the output and the change folded', () => {
    render(panelOf({ payload: fullPayload, experiments: TRIED }));
    for (const id of ['experiment-code', 'experiment-output', 'experiment-diff']) {
      for (const box of screen.getAllByTestId(id)) {
        expect(box.closest('details')?.hasAttribute('open')).toBe(false);
      }
    }
  });

  it('shows no fold when nothing was tried, or on a record from before trials were kept', () => {
    render(panelOf({ payload: fullPayload, experiments: [] }));
    expect(fold()).toBeNull();
    cleanup();
    render(panelOf({ payload: fullPayload }));
    expect(fold()).toBeNull();
    cleanup();
    render(panelOf({ payload: fullPayload, experiments: 'none' }));
    expect(fold()).toBeNull();
  });
});

describe('SolutionDesignPanel — the unmapped count', () => {
  afterEach(cleanup);

  it("reads the record's saved count, legacy flat or in the delivery layout", () => {
    render(
      panelOf({ contractId: 'solution_design@1', payload: fullPayload, unmappedComponents: 2 }),
    );
    expect(screen.getByText('2 unmapped')).toBeTruthy();
    cleanup();
    render(
      panelOf({
        contractId: 'solution_design@1',
        identity: { side: 'doer' },
        payload: fullPayload,
        unmappedComponents: 4,
      }),
    );
    expect(screen.getByText('4 unmapped')).toBeTruthy();
  });

  it('counts the components itself when the record saved no count, or shows a draft', () => {
    render(panelOf({ contractId: 'solution_design@1', payload: fullPayload }));
    expect(screen.getByText('1 unmapped')).toBeTruthy();
    cleanup();
    render(
      panelOf({ contractId: 'solution_design@1', submitted: fullPayload, unmappedComponents: 5 }),
    );
    expect(screen.getByText('1 unmapped')).toBeTruthy();
  });
});

describe('SolutionDesignPanel — highlights', () => {
  afterEach(cleanup);

  it('shows the warning chips when the design has something to warn about', () => {
    render(panel(fullPayload));
    expect(screen.getByText('full design')).toBeTruthy();
    const componentsPill = screen.getByText('3 components');
    expect(componentsPill.getAttribute('title')).toBe('2 new · 1 modified');
    expect(screen.getByTestId('map-changes-highlight').textContent).toContain('2 map changes');
    expect(screen.getByText('1 unmapped')).toBeTruthy();
    expect(screen.getByTestId('blocking-questions-highlight').textContent).toContain(
      '1 blocking question',
    );
    expect(screen.getByTestId('high-risks-highlight').textContent).toContain('1 high risk');
  });

  it('renders none of the warning chips on a design with nothing to warn about', () => {
    render(panel(minimalPayload));
    expect(screen.getByText('minimal design')).toBeTruthy();
    expect(screen.queryByTestId('map-changes-highlight')).toBeNull();
    expect(screen.queryByText(/unmapped/)).toBeNull();
    expect(screen.queryByTestId('blocking-questions-highlight')).toBeNull();
    expect(screen.queryByTestId('high-risks-highlight')).toBeNull();
    expect(screen.queryByTestId('map-proposal')).toBeNull();
  });

  // mvp-rework 07 (design split): a high-level design says where its detail is.
  it('points a high-level design at the detailed design, and a whole one at nothing', () => {
    render(panel({ ...minimalPayload, altitude: 'high' }));
    expect(screen.getByTestId('detail-pointer').textContent).toContain('in the detailed design');
    cleanup();
    render(panel(minimalPayload));
    expect(screen.queryByTestId('detail-pointer')).toBeNull();
  });

  it('puts the approach summary at full weight, as the claim it is', () => {
    render(panel(fullPayload));
    expect(screen.getByText('Register the new operation beside the existing one.')).toBeTruthy();
  });
});

describe('SolutionDesignPanel — components and the code map', () => {
  afterEach(cleanup);

  it('renders the components before the map proposal, which is now a fold', () => {
    render(panel(fullPayload));
    const components = screen.getByTestId('components');
    const mapProposal = screen.getByTestId('map-proposal');
    expect(
      components.compareDocumentPosition(mapProposal) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('opens the requirement dialog when a satisfies id is clicked, for an original and a derived id', () => {
    render(panel(fullPayload));
    // R2 — "Invoice writer" satisfies R2 — resolves against the intake record.
    // R2 also names a Verification entry, so scope to "What gets built" for
    // the one satisfies-chip instance.
    fireEvent.click(within(screen.getByTestId('components')).getByRole('button', { name: 'R2' }));
    expect(
      within(screen.getByRole('dialog')).getByText('Write an invoice for a completed job.'),
    ).toBeTruthy();
    cleanup();

    // D1 — a requirement the design itself derived — resolves against this
    // same design record's own `derivedRequirements`, no intake entry needed.
    // (Its statement is already visible in the "Requirements the design
    // created" fold too, so the dialog assertion is scoped to the dialog.)
    const satisfiesD1 = fullPayload.components.map((c, i) =>
      i === 0 ? { ...c, satisfies: [...c.satisfies, 'D1'] } : c,
    );
    render(panel({ ...fullPayload, components: satisfiesD1 }));
    fireEvent.click(within(screen.getByTestId('components')).getByRole('button', { name: 'D1' }));
    expect(
      within(screen.getByRole('dialog')).getByText('Invoice numbers must be unique.'),
    ).toBeTruthy();
  });

  it('opens the real file when a citation is clicked, scrolled to the cited line', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          Response.json(
            { data: { content: 'function dispatch() {\n  // named operation\n}\n' } },
            { status: 200 },
          ),
        ),
      ),
    );
    render(panel(fullPayload));
    // Every component in `fullPayload` cites the same `CITATION` — any one
    // instance proves the wiring.
    const citationButton = mustFind(
      screen.getAllByRole('button', { name: 'src/index.js:3' }),
      () => true,
    );
    fireEvent.click(citationButton);
    expect(await screen.findByText('function dispatch() {')).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it('groups components by area, unmapped last, each with its own area pill', () => {
    render(panel(fullPayload));
    const groups = screen.getAllByTestId('area-group');
    expect(groups.map((g) => g.dataset['area'])).toEqual(['engine', 'billing', 'unmapped']);

    const engineGroup = mustFind(groups, (g) => g.dataset['area'] === 'engine');
    const billingGroup = mustFind(groups, (g) => g.dataset['area'] === 'billing');
    const unmappedGroup = mustFind(groups, (g) => g.dataset['area'] === 'unmapped');

    // Declared area: muted, no suffix.
    const enginePill = within(engineGroup).getByTestId('area-pill');
    expect(enginePill.textContent).toBe('engine');
    expect(enginePill.className).toContain('bg-muted');

    // An area this design's OWN proposal adds: the distinct map-change tone,
    // with the `proposed` suffix.
    const billingPill = within(billingGroup).getByTestId('area-pill');
    expect(billingPill.textContent).toBe('billing · proposed');
    expect(billingPill.className).toContain('bg-accent');

    // `unmapped`: warning tone.
    const unmappedPill = within(unmappedGroup).getByTestId('area-pill');
    expect(unmappedPill.textContent).toBe('unmapped');
    expect(unmappedPill.className).toContain('bg-warning');
  });

  it('stays a flat list when every placed component shares one area', () => {
    const oneArea = fullPayload.components.map((c) => ({ ...c, areas: ['engine'] }));
    render(panel({ ...fullPayload, components: oneArea }));
    expect(screen.queryAllByTestId('area-group')).toHaveLength(0);
    expect(screen.getAllByTestId('area-pill')).toHaveLength(3);
    expect(screen.getByText('Entry point')).toBeTruthy();
    expect(screen.getByText('Invoice writer')).toBeTruthy();
  });

  it('renders a flat list with no area pill for a design from before the map', () => {
    const unplaced = minimalPayload.components.map(({ areas: _areas, ...c }) => c);
    render(panel({ ...minimalPayload, components: unplaced, mapProposal: [] }));
    expect(screen.queryAllByTestId('area-group')).toHaveLength(0);
    expect(screen.queryAllByTestId('area-pill')).toHaveLength(0);
    expect(screen.getByText('Entry point')).toBeTruthy();
  });

  it('places a multi-area component in every area group it names, with one pill each', () => {
    const spanning = fullPayload.components.map((c, i) =>
      i === 0 ? { ...c, areas: ['engine', 'billing'] } : c,
    );
    render(panel({ ...fullPayload, components: spanning }));
    const groups = screen.getAllByTestId('area-group');
    expect(groups.map((g) => g.dataset['area'])).toEqual(['engine', 'billing', 'unmapped']);

    const engineGroup = mustFind(groups, (g) => g.dataset['area'] === 'engine');
    const billingGroup = mustFind(groups, (g) => g.dataset['area'] === 'billing');
    expect(within(engineGroup).getByText('Entry point')).toBeTruthy();
    expect(within(billingGroup).getByText('Entry point')).toBeTruthy();
    expect(within(engineGroup).getAllByTestId('area-pill')).toHaveLength(2);
  });

  // 15-functional-domain-gates (15.5): a design with the change request's functional area list shows
  // its new and amended entries as the code map changes.
  it('shows a design’s functional area list’s new and amended entries as its map changes', () => {
    render(
      panel({
        ...minimalPayload,
        mapProposal: [],
        functionalAreas: [
          { status: 'existing', functionalAreaId: 'engine', role: 'primary', reason: 'r' },
          {
            status: 'new',
            functionalAreaId: 'rounding',
            role: 'touched',
            reason: 'rounding is its own capability',
            name: 'Rounding',
            purpose: 'Rounds a sum.',
            parent: 'engine',
            dir: 'src/rounding',
          },
        ],
      }),
    );
    expect(screen.getByText('Code map changes (1)')).toBeTruthy();
    const proposal = screen.getByTestId('map-proposal');
    expect(within(proposal).getByText('rounding')).toBeTruthy();
    expect(within(proposal).getByText('new functional area')).toBeTruthy();
    expect(within(proposal).getByText('Parent: engine')).toBeTruthy();
  });

  it('renders one fold per code-map change — a new functional area and an amendment', () => {
    render(panel(fullPayload));
    expect(screen.getByText('Code map changes (2)')).toBeTruthy();
    expect(
      screen.getByText('Proposed, not applied: approving the design writes it into the code map.'),
    ).toBeTruthy();

    const proposal = screen.getByTestId('map-proposal');
    const rows = within(proposal).getAllByText(/new functional area|amendment/);
    expect(rows).toHaveLength(2);

    // The new area: dir, name, purpose, features, parent, both floors, reason,
    // and the component this design places into it.
    expect(within(proposal).getByText('billing')).toBeTruthy();
    expect(within(proposal).getByText('new functional area')).toBeTruthy();
    expect(within(proposal).getByText('apps/api/src/billing')).toBeTruthy();
    expect(within(proposal).getByText('Billing')).toBeTruthy();
    expect(within(proposal).getByText('Invoices customers.')).toBeTruthy();
    expect(within(proposal).getByText(/Features: Send an invoice/)).toBeTruthy();
    expect(within(proposal).getByText('Parent: engine')).toBeTruthy();
    expect(within(proposal).getByText('rigor full')).toBeTruthy();
    expect(within(proposal).getByText('sensitivity critical')).toBeTruthy();
    expect(within(proposal).getByText(/invoicing is a capability of its own/)).toBeTruthy();
    expect(within(proposal).getByText(/Places: Invoice writer/)).toBeTruthy();

    // The amendment: only the changed field and the reason, no dir/floors.
    expect(within(proposal).getByText('web')).toBeTruthy();
    expect(within(proposal).getByText('amendment')).toBeTruthy();
    expect(within(proposal).getByText('The web app and its review surface.')).toBeTruthy();
    expect(within(proposal).getByText(/purpose predates the review surface/)).toBeTruthy();
    // An amendment that does not move the functional area says nothing of
    // its place, and one that names no folder points none.
    expect(within(proposal).queryByText('Top level')).toBeNull();
    expect(within(proposal).queryByText(/^Points /)).toBeNull();
  });

  // functional-area-hierarchy 2.7: a functional area may be proposed at any
  // level with no folder of its own, and an amendment may point a folder at
  // one and set that folder's labels.
  it('shows a folderless addition, its place in the hierarchy, and a folder an amendment points', () => {
    render(
      panel({
        ...fullPayload,
        mapProposal: [
          {
            kind: 'add',
            functionalArea: 'retrying-a-step',
            name: 'Retrying a step',
            purpose: 'Runs a failed step again.',
            parent: 'running-steps',
            reason: 'A capability of its own.',
          },
          {
            kind: 'add',
            dir: 'apps/reports',
            functionalArea: 'reports',
            name: 'Reports',
            purpose: 'Monthly reports.',
            coversSubfolders: false,
            reason: 'Nothing covers reporting.',
          },
          {
            kind: 'amend',
            functionalArea: 'web',
            dir: 'apps/docs',
            changes: { maturity: 'greenfield', rigor: 'full' },
            reason: 'The docs site is part of the web app.',
          },
        ],
      }),
    );
    const proposal = screen.getByTestId('map-proposal');
    // The folderless one: no folder, under its parent, reading its files.
    expect(within(proposal).getByText('retrying-a-step')).toBeTruthy();
    expect(within(proposal).getByText('no folder')).toBeTruthy();
    expect(within(proposal).getByText('Parent: running-steps')).toBeTruthy();
    expect(
      within(proposal).getByText(/No folder of its own — it reads running-steps's files/),
    ).toBeTruthy();
    // A top-level one on its own folder, keeping its functional areas to it.
    expect(within(proposal).getByText('apps/reports')).toBeTruthy();
    expect(within(proposal).getByText('Top level')).toBeTruthy();
    expect(within(proposal).getByText(/own files only \(coversSubfolders: false\)/)).toBeTruthy();
    // The amendment: the folder it points, and that folder's labels.
    expect(within(proposal).getByText('apps/docs')).toBeTruthy();
    expect(within(proposal).getByText('Points apps/docs at it')).toBeTruthy();
    expect(within(proposal).getByText('rigor full')).toBeTruthy();
    expect(within(proposal).getByText('Labels: maturity greenfield')).toBeTruthy();
  });

  it('renders nothing for the code map when the design proposes no changes', () => {
    render(panel({ ...minimalPayload }));
    expect(screen.queryByText(/Code map changes/)).toBeNull();
    expect(screen.queryByTestId('map-proposal')).toBeNull();
  });
});

describe('SolutionDesignPanel — the design in full', () => {
  afterEach(cleanup);

  it('renders the narrative and draws its diagrams', async () => {
    render(panel(fullPayload));
    expect(screen.getByText('How it works, in full')).toBeTruthy();
    expect(screen.getByText('The entry point dispatches to a new invoice writer.')).toBeTruthy();
    expect(screen.getByText('Dispatch flow')).toBeTruthy();
    expect(screen.getByText('Diagram (mermaid)')).toBeTruthy();
    expect(await screen.findByTestId('drawn-diagram')).toBeTruthy();
    // The source stays under its disclosure.
    expect(screen.getByText('graph TD; A-->B;')).toBeTruthy();
  });

  it('renders the contracted analyses as tables, each red cell with its resolution', () => {
    render(panel(fullPayload));
    expect(screen.getByText('Analyses (3)')).toBeTruthy();
    const analyses = screen.getByTestId('analyses');
    expect(within(analyses).getByText('STRIDE (1)')).toBeTruthy();
    expect(within(analyses).getByText('Dispatch path')).toBeTruthy();
    expect(within(analyses).getByText('tampering')).toBeTruthy();
    expect(
      within(analyses).getByText('Mitigation — Validate invoice numbers server-side.'),
    ).toBeTruthy();

    expect(within(analyses).getByText('Failure modes (1)')).toBeTruthy();
    expect(within(analyses).getByText('Database')).toBeTruthy();
    expect(within(analyses).getByText('Accepted risk — RISK1')).toBeTruthy();

    expect(within(analyses).getByText('Capacity math (1)')).toBeTruthy();
    expect(within(analyses).getByText('invoices/min')).toBeTruthy();
    expect(within(analyses).getByText(/jobs\/min=5 \(src\/index\.js:3\)/)).toBeTruthy();
    expect(within(analyses).getByText('10x')).toBeTruthy();
  });

  it('renders nothing for analyses when the design has none', () => {
    render(panel(minimalPayload));
    expect(screen.queryByTestId('analyses')).toBeNull();
  });

  it('shows risks with their owner and trigger', () => {
    render(panel(fullPayload));
    expect(screen.getByText('Risks (1)')).toBeTruthy();
    expect(screen.getByText('Invoice numbers could collide under concurrent writes.')).toBeTruthy();
    expect(
      screen.getByText('owner design · trigger: Two invoices created in the same request window.'),
    ).toBeTruthy();
  });

  it('opens alternatives to their tradeoffs, and closes with the rejection reason', () => {
    render(panel(fullPayload));
    expect(screen.getByText('Alternatives weighed (3)')).toBeTruthy();
    expect(screen.getByText('Do nothing')).toBeTruthy();
    expect(
      screen.getByText('Rejected: Manual invoicing does not scale past a handful of customers.'),
    ).toBeTruthy();
    expect(screen.getByText('Keep invoicing a manual process.')).toBeTruthy();
    expect(screen.getByText('No engineering work')).toBeTruthy();
    expect(screen.getByText('Stays manual forever')).toBeTruthy();
  });

  it('shows the verification method, shape and strategy per requirement', () => {
    render(panel(fullPayload));
    expect(screen.getByText('How it will be verified (1)')).toBeTruthy();
    expect(screen.getByText('test')).toBeTruthy();
    expect(screen.getByText('example')).toBeTruthy();
    expect(screen.getByText('Unit test the writer under concurrency.')).toBeTruthy();
  });

  it('renders assumptions, or says there were none and why', () => {
    render(panel(fullPayload));
    expect(screen.getByText('Assumptions')).toBeTruthy();
    expect(screen.getByText('Invoice numbers are unique per tenant.')).toBeTruthy();

    cleanup();
    render(panel(minimalPayload));
    expect(screen.getByText('Nothing needed clarifying.')).toBeTruthy();
  });

  it('folds goals, coverage and the non-blocking leftovers together, last', () => {
    render(panel(fullPayload));
    expect(screen.getByText(/Goals, coverage and other questions/)).toBeTruthy();
    expect(screen.getByText('Send an invoice for a completed job.')).toBeTruthy();
    expect(screen.getByText('Handle refunds.')).toBeTruthy();
    expect(screen.getByText('Invoice numbering')).toBeTruthy();
    expect(screen.getByText('Should invoice numbers be zero-padded?')).toBeTruthy();
  });
});

// The design's agent lists when a list holds more than one fact: the summary
// (the first entry) is the line and the rest is folded — the approach summary,
// an alternative's approach, a derived requirement's statement — or, on a
// row that is already a fold, the summary is on the row's line and the rest
// in its body: a component's responsibility, an alternative's rejection
// reasons (_plans/reason-lists-headline-first.md). Plain objects spread over
// the parsed fixture, so only the lists differ.
describe('SolutionDesignPanel — lists of more than one fact', () => {
  afterEach(cleanup);

  const multi = {
    ...fullPayload,
    approach: {
      ...fullPayload.approach,
      summary: ['Add a dedicated invoice writer.', 'The entry point dispatches to it.'],
    },
    components: [
      {
        ...fullPayload.components[0],
        responsibility: ['Dispatch the named operation.', 'Reject an unknown one.'],
      },
      ...fullPayload.components.slice(1),
    ],
    alternatives: [
      {
        ...fullPayload.alternatives[0],
        whyRejected: ['Manual invoicing does not scale.', 'Customers wait a week for a bill.'],
      },
      ...fullPayload.alternatives.slice(1),
    ],
    derivedRequirements: [
      {
        id: 'D1',
        statement: ['Invoice numbers are unique.', 'A collision is refused, not retried.'],
        rationale: 'Ledger integrity.',
        fromDecisionId: 'D1',
      },
    ],
  };

  it('draws a two-fact approach summary as its line, the other fact folded', () => {
    render(panel(multi));
    const brief = expectFolded('Add a dedicated invoice writer.', [
      'The entry point dispatches to it.',
    ]);
    expect(brief.parentElement?.closest('details')).toBeNull();
  });

  it('puts a responsibility’s summary on the component row’s line, the rest in its body', () => {
    render(panel(multi));
    const summary = screen.getByText('Dispatch the named operation.');
    expect(summary.dataset['testid']).toBe('component-summary');
    const row = summary.closest('details');
    expect(row?.querySelector('summary')?.textContent).toContain('Entry point');
    expect(summary.closest('summary')).not.toBeNull();
    const rest = screen.getByText('Reject an unknown one.');
    expect(rest.closest('details')).toBe(row);
    expect(rest.closest('summary')).toBeNull();
  });

  it('puts the first rejection reason on the alternative row, only the rest inside', () => {
    render(panel(multi));
    const line = screen.getByText(/^Rejected: Manual invoicing does not scale\./);
    expect(line.textContent).toBe('Rejected: Manual invoicing does not scale. …');
    const rest = screen.getByText('Customers wait a week for a bill.');
    expect(rest.closest('summary')).toBeNull();
    expect(rest.closest('details')).toBe(line.closest('details'));
    expect(screen.getAllByText(/Manual invoicing does not scale\./)).toHaveLength(1);
  });

  it('draws a two-fact derived requirement statement as its line, the other fact folded', () => {
    render(panel(multi));
    expectFolded('Invoice numbers are unique.', ['A collision is refused, not retried.']);
  });
});
