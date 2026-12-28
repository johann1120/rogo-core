// @vitest-environment jsdom
// The proposal pane's parts: a part's state (Needs you, Changed by your
// answer) and its comment; a card's Drop and its title once submitted; the
// coverage of each "Done when" line; the decisions, an assumed one with
// Challenge; and the progress.

import type { IntakeQuestionView, Proposal, ProposalVersionView } from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { proposalEpicPlan } from '@/change-requests/components/high-level-design/__fixtures__/high-level-design';
import { expectFolded } from '@/shared/lib/__fixtures__/brief';
import { IntakeProgress } from './IntakeProgress';
import { areaLabelOf, rawAreaLabel } from './intake-areas';
import { ProposalView, type ProposalViewProps } from './ProposalView';

afterEach(cleanup);

vi.mock(
  '@/change-requests/components/high-level-design/HighLevelDesign',
  async () =>
    import('@/change-requests/components/high-level-design/__fixtures__/high-level-design-stub'),
);

function cr(key: string, derivedFrom = 'DW1'): Proposal['changeRequests'][number] {
  return {
    key,
    repositoryId: `repo-${key}`,
    title: `Title ${key}`,
    covers: [derivedFrom],
    after: [],
    requirements: [
      {
        id: 'R1',
        title: 'It works',
        type: 'functional',
        statement: ['It works.'],
        acceptanceCriteria: [{ id: 'R1-AC1', criterion: 'It does work.', shape: 'example' }],
        derivedFrom,
      },
    ],
    scope: { in: ['The screen'], out: [] },
    areas: [{ area: 'invoicing', role: 'primary', reason: 'Where invoices are' }],
    constraints: [],
    openQuestions: [],
    smells: [],
  };
}

function version(
  crs: Proposal['changeRequests'],
  over: Partial<ProposalVersionView> = {},
): ProposalVersionView {
  return {
    intakeId: 'i',
    version: 3,
    proposal: {
      verdict: { outcome: 'proceed', reason: ['r'] },
      understood: ['An operator reopens a cancelled change request.'],
      changeRequests: crs,
      decisions: [],
      notes: {},
    },
    changed: [],
    submitted: false,
    createdAt: '2026-09-28T10:00:00.000Z',
    ...over,
  };
}

function question(id: string, over: Partial<IntakeQuestionView> = {}): IntakeQuestionView {
  return {
    intakeId: 'i',
    id,
    batch: 1,
    question: `${id}?`,
    why: 'why',
    affects: ['C1.scope'],
    location: null,
    options: [],
    answer: null,
    answeredBy: null,
    answeredAt: null,
    history: [],
    callId: null,
    askedAt: 'x',
    ...over,
  };
}

function renderView(over: Partial<ProposalViewProps> = {}) {
  const props: ProposalViewProps = {
    version: version([cr('C1')]),
    workItemRef: 'RQ-22',
    workItemText: [{ label: 'Description', text: 'Reopen it.' }],
    doneWhen: [
      { id: 'DW1', text: 'It reopens' },
      { id: 'DW2', text: 'It comes back where it was' },
    ],
    questions: [],
    waiting: [],
    decisions: [],
    comments: [],
    readOnly: false,
    lit: new Set(),
    titles: {},
    onTitle: vi.fn(),
    repositoryName: (id) => id.replace('repo-', 'repo '),
    areaLabel: rawAreaLabel,
    onComment: vi.fn(() => Promise.resolve()),
    onDrop: vi.fn(() => Promise.resolve()),
    ...over,
  };
  render(<ProposalView {...props} />);
  return props;
}

function decision(id: string, source: 'code' | 'owner'): ProposalViewProps['decisions'][number] {
  return {
    intakeId: 'i',
    id,
    decision: `${id} decided`,
    chosen: 'so',
    reason: 'why',
    source,
    questionId: null,
    location: null,
  };
}

describe('what the owner approves', () => {
  it('leaves out the notes heading when there is nothing else to say about the requirements', () => {
    const change = cr('C1');
    const shown = version([change], { submitted: true });
    renderView({
      version: { ...shown, proposal: { ...shown.proposal, needs: change.requirements } },
    });
    expect(
      screen.queryByRole('region', { name: "Intake's Requirements", hidden: true }),
    ).toBeNull();
    expect(screen.getAllByText('It works')).toHaveLength(1);
  });

  it('shows matching text once and keeps the code notes', () => {
    const change = cr('C1');
    const requirement = the(change.requirements[0]);
    const need = { ...requirement };
    requirement.currentBehavior = { description: 'Shows no invoice', citation: 'invoice.ts' };
    requirement.proposedBehavior = { description: 'Show the invoice', citation: 'view.ts' };
    requirement.rationale = 'Restore visibility';
    requirement.derivedFrom = 'DW1 via invoice.ts';
    const shown = version([change], { submitted: true });
    renderView({ version: { ...shown, proposal: { ...shown.proposal, needs: [need] } } });
    expect(screen.getAllByText('It works')).toHaveLength(1);
    expect(screen.getAllByText(/It does work/)).toHaveLength(1);
    const notes = within(the(screen.getByText("Intake's notes").closest('details')));
    expect(notes.getByText('invoice.ts')).toBeTruthy();
    expect(notes.getByText('view.ts')).toBeTruthy();
    expect(notes.getByText('Restore visibility')).toBeTruthy();
  });

  it('shows what the owner needs and folds what intake noted for itself', () => {
    const shown = version([cr('C1')], { submitted: true });
    renderView({
      version: {
        ...shown,
        proposal: {
          ...shown.proposal,
          needs: [
            {
              id: 'R1',
              title: 'Reopen a request',
              type: 'functional',
              statement: ['A cancelled request can be opened again.'],
              acceptanceCriteria: [
                { id: 'R1-AC1', criterion: 'It is open again.', shape: 'example' },
              ],
            },
          ],
        },
      },
      decisions: [decision('D1', 'code'), decision('D2', 'owner')],
    });
    const notes = screen.getByText("Intake's notes").closest('details');
    expect(notes?.open).toBe(false);
    expect(notes?.contains(screen.getByText('Reopen a request'))).toBe(false);
    expect(notes?.contains(screen.getByText('It works'))).toBe(true);
    expect(notes?.contains(screen.getByText('Where invoices are'))).toBe(true);
    expect(notes?.contains(screen.getByText(/^D1 decided/))).toBe(true);
    expect(notes?.contains(screen.getByText(/^D2 decided/))).toBe(false);
  });
});

function the<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('not on the page');
  return value;
}

const list = () => screen.queryByRole('list', { name: 'Everything this intake tried' });

describe('what intake tried', () => {
  const TRIED = [
    {
      path: 'repository/src/reopen.test.ts',
      content: 'it("reopens", () => {});\n',
      at: '2026-12-26T10:00:00.000Z',
      results: [
        {
          check: 'unit-tests',
          state: 'failed',
          output: 'still cancelled',
          at: '2026-12-26T10:01:00.000Z',
        },
      ],
    },
    {
      path: 'repository/src/reopen.ts',
      content: 'export const REOPEN = true;\n',
      at: '2026-12-26T10:02:00.000Z',
      results: [],
    },
  ];
  const NEED = {
    id: 'R1',
    title: 'Reopen a request',
    type: 'functional' as const,
    statement: ['A cancelled request can be opened again.'],
    acceptanceCriteria: [
      { id: 'R1-AC1', criterion: 'It is open again.', shape: 'example' as const },
    ],
  };

  it('with needs: inside intake’s notes, labelled as everything this intake tried', () => {
    const shown = version([cr('C1')], { submitted: true });
    renderView({
      version: { ...shown, proposal: { ...shown.proposal, needs: [NEED] } },
      tried: TRIED,
    });
    const notes = screen.getByText("Intake's notes").closest('details');
    const trials = list();
    expect(trials).not.toBeNull();
    expect(notes?.contains(trials)).toBe(true);
    expect(screen.getByText('Everything this intake tried (2)')).toBeTruthy();
    const rows = within(the(trials)).getAllByTestId('experiment');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('repository/src/reopen.test.ts');
    expect(rows[0]?.textContent).toContain('failed');
    expect(within(the(rows[1])).getByText('not run')).toBeTruthy();
  });

  it('without needs, where that fold does not exist: a fold of its own', () => {
    renderView({ version: version([cr('C1')], { submitted: true }), tried: TRIED });
    expect(screen.queryByText("Intake's notes")).toBeNull();
    const fold = screen.getByText('Everything this intake tried (2)').closest('details');
    expect(fold?.open).toBe(false);
    expect(fold?.contains(list())).toBe(true);
  });

  it('shows nothing when it tried nothing, or on an intake read from before trials were sent', () => {
    renderView({ version: version([cr('C1')], { submitted: true }), tried: [] });
    expect(screen.queryByText(/Everything this intake tried/)).toBeNull();
    cleanup();
    renderView({ version: version([cr('C1')], { submitted: true }) });
    expect(screen.queryByText(/Everything this intake tried/)).toBeNull();
    cleanup();
    const shown = version([cr('C1')], { submitted: true });
    renderView({ version: { ...shown, proposal: { ...shown.proposal, needs: [NEED] } } });
    expect(screen.queryByText(/Everything this intake tried/)).toBeNull();
  });
});

describe('change markers follow what the owner approves', () => {
  const NEEDS = [
    {
      id: 'R1',
      title: 'Reopen a request',
      type: 'functional' as const,
      statement: ['A cancelled request can be opened again.'],
      acceptanceCriteria: [
        { id: 'R1-AC1', criterion: 'It is open again.', shape: 'example' as const },
      ],
    },
  ];
  const withNeeds = (changed: string[]) => {
    const shown = version([cr('C1')], { submitted: true, changed });
    return { ...shown, proposal: { ...shown.proposal, needs: NEEDS } };
  };

  it('marks "What you need" when the needs changed', () => {
    renderView({ version: withNeeds(['needs']) });
    const needs = screen.getByRole('region', { name: 'What you need' });
    expect(within(needs).getByText(/Changed by the analyst/i)).toBeTruthy();
  });

  it("does not mark it when only intake's own requirements changed", () => {
    renderView({ version: withNeeds(['C1.requirements']) });
    const needs = screen.getByRole('region', { name: 'What you need' });
    expect(within(needs).queryByText(/Changed by/i)).toBeNull();
  });

  it('still marks the requirements of a proposal without needs', () => {
    renderView({ version: version([cr('C1')], { changed: ['C1.requirements'] }) });
    const requirements = screen.getByRole('region', { name: 'Requirements' });
    expect(within(requirements).getByText(/Changed by the analyst/i)).toBeTruthy();
  });
});

describe('ProposalView', () => {
  it('marks a part a waiting question changes: Needs you', () => {
    renderView({ waiting: [question('Q1')] });
    const scope = screen.getByRole('region', { name: 'Scope' });
    expect(within(scope).getByText('Needs you')).toBeTruthy();
  });

  it('marks a part the latest version changed by an answer', () => {
    renderView({
      version: version([cr('C1')], { changed: ['C1.scope'] }),
      questions: [question('Q2', { answer: { optionId: 'a' } })],
    });
    const scope = screen.getByRole('region', { name: 'Scope' });
    expect(within(scope).getByText('Changed by your answer to Q2')).toBeTruthy();
  });

  it('sends a comment pinned to the part', async () => {
    const props = renderView();
    const understood = screen.getByRole('region', { name: 'What we understood' });
    await userEvent.click(within(understood).getByRole('button', { name: 'Comment' }));
    await userEvent.type(within(understood).getByRole('textbox'), 'Also credit notes');
    await userEvent.click(within(understood).getByRole('button', { name: 'Send comment' }));
    expect(props.onComment).toHaveBeenCalledWith('understood', 'Also credit notes');
  });

  it('shows each line of Done when and what delivers it', () => {
    renderView();
    const lines = screen.getByRole('list', { name: 'Done when, and what delivers each line' });
    expect(within(lines).getByText('by C1 › R1')).toBeTruthy();
    expect(within(lines).getByText('no requirement yet')).toBeTruthy();
  });

  // The analyst's lists, `understood` and a requirement's `statement`: the
  // summary (the first entry) as the line, the rest folded.
  it('draws a two-fact understood and a two-fact requirement statement summary first, the rest folded', () => {
    const one = cr('C1');
    const base = version([
      {
        ...one,
        requirements: one.requirements.map((r) => ({
          ...r,
          statement: ['It reopens.', 'Its history stays.'],
        })),
      },
    ]);
    renderView({
      version: {
        ...base,
        proposal: {
          ...base.proposal,
          understood: [
            'An operator reopens a cancelled change request.',
            'It returns to the step it left.',
          ],
        },
      },
    });
    const understood = screen.getByRole('region', { name: 'What we understood' });
    expectFolded(
      'An operator reopens a cancelled change request.',
      ['It returns to the step it left.'],
      understood,
    );
    expectFolded('It reopens.', ['Its history stays.']);
  });

  // A constraint's `why`: its summary after the constraint, the rest folded.
  it('draws a two-fact constraint why as its summary after the constraint, the rest folded', () => {
    renderView({
      version: version([
        {
          ...cr('C1'),
          constraints: [
            { constraint: 'Rebase first.', why: ['Main moved.', 'The lockfile changed.'] },
          ],
        },
      ]),
    });
    const constraints = screen.getByRole('region', { name: 'Constraints' });
    const why = expectFolded('Main moved.', ['The lockfile changed.'], constraints);
    expect(why.className).toContain('text-muted-foreground');
  });

  it('several: each card opens on its own and offers Drop', async () => {
    const props = renderView({ version: version([cr('C1'), cr('C2', 'DW2')]) });
    expect(screen.getByText('2 change requests to create')).toBeTruthy();
    const card = screen.getByRole('article', { name: /C2/ });
    await userEvent.click(within(card).getByText('C2'));
    await userEvent.click(within(card).getByRole('button', { name: 'Drop C2' }));
    expect(props.onDrop).toHaveBeenCalledWith('C2');
  });

  it('once submitted, a card’s title is editable', async () => {
    const props = renderView({ version: version([cr('C1')], { submitted: true }) });
    const title = screen.getByRole('textbox', { name: 'Title of C1' });
    await userEvent.type(title, '!');
    expect(props.onTitle).toHaveBeenCalledWith('C1', 'Title C1!');
  });

  it('an assumed decision can be challenged; read only offers nothing', async () => {
    const decision = {
      intakeId: 'i',
      id: 'D1',
      decision: 'Where it goes',
      chosen: 'Under the address',
      reason: 'Usual',
      source: 'default' as const,
      questionId: null,
      location: null,
    };
    const props = renderView({ decisions: [decision] });
    expect(screen.getByText('Assumed')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Challenge' }));
    expect(props.onComment).toHaveBeenCalledWith('decisions', expect.stringContaining('D1'));
    cleanup();
    renderView({ decisions: [decision], readOnly: true });
    expect(screen.queryByRole('button', { name: 'Challenge' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Comment' })).toBeNull();
  });

  // _plans/intake-reruns-and-ask-about-intake.md 3.6: a shape the owner decided shows as theirs.
  it('a shape the person decided shows as theirs, in words', () => {
    renderView({
      decisions: [
        {
          intakeId: 'i',
          id: 'D-shape',
          decision: 'One change request or an Epic',
          chosen: 'one',
          reason: 'Decided by ada on the intake.',
          source: 'owner',
          questionId: null,
          location: null,
        },
      ],
    });
    expect(screen.getByText('You decided one change request')).toBeTruthy();
    expect(screen.getByText('One change request or an Epic: one change request')).toBeTruthy();
  });
});

// functional-area-hierarchy 4.5: a proposed change request's functional areas by name, from its
// repository's code map, the path on hover; the id while the map is not there.
// An Epic's proposal version: two change requests and the plan with its high-level design.
function epic(over: Partial<ProposalVersionView> = {}): ProposalVersionView {
  const base = version([cr('C1'), cr('C2')], over);
  return {
    ...base,
    proposal: {
      ...base.proposal,
      epicPlan: proposalEpicPlan as unknown as NonNullable<Proposal['epicPlan']>,
    },
  };
}

// high-level-design 8.3: an Epic's high-level design is a part like any other — a comment on it
// reaches the analyst, and a version that changed it says so.
describe('ProposalView — an Epic’s high-level design', () => {
  it('takes a comment pinned to plan.highLevel', async () => {
    const props = renderView({ version: epic(), workItemRef: 'E-7' });
    const hld = screen.getByRole('region', { name: 'High-level design' });
    expect(within(hld).getByRole('button', { name: 'High-level design' })).toBeTruthy();
    await userEvent.click(within(hld).getByRole('button', { name: 'Comment' }));
    await userEvent.type(within(hld).getByRole('textbox'), 'Show the ledger flow');
    await userEvent.click(within(hld).getByRole('button', { name: 'Send comment' }));
    expect(props.onComment).toHaveBeenCalledWith('plan.highLevel', 'Show the ledger flow');
  });

  it('says when the latest version changed it', () => {
    renderView({ version: epic({ changed: ['plan.highLevel'] }), workItemRef: 'E-7' });
    const hld = screen.getByRole('region', { name: 'High-level design' });
    expect(within(hld).getByText('Changed by the analyst')).toBeTruthy();
  });
});

describe('ProposalView — functional areas', () => {
  const MAP = {
    repositoryId: 'repo-C1',
    repositoryName: 'ledgerly',
    hasCodeMap: true,
    areas: [
      {
        id: 'billing',
        name: 'Billing',
        purpose: '',
        features: [],
        dirs: [],
        parent: null,
        depth: 0,
        crossCutting: false,
        formerly: [],
      },
      {
        id: 'invoicing',
        name: 'Invoices',
        purpose: 'Where invoices are made',
        features: [],
        dirs: ['src/invoices'],
        parent: 'billing',
        depth: 1,
        crossCutting: false,
        formerly: [],
      },
    ],
    warnings: [],
    refreshedAt: '2026-10-10T00:00:00.000Z',
  };

  it('names each functional area, its path on hover', () => {
    renderView({ areaLabel: areaLabelOf([MAP]) });
    const areas = screen.getByRole('region', { name: 'Functional areas' });
    const chip = within(areas).getByText('Invoices');
    expect(chip.title).toContain('Billing › Invoices (invoicing) in ledgerly');
    expect(within(areas).queryByText('invoicing')).toBeNull();
  });

  it('keeps the id while the code map is not there', () => {
    renderView();
    const areas = screen.getByRole('region', { name: 'Functional areas' });
    expect(within(areas).getByText('invoicing')).toBeTruthy();
  });
});

describe('IntakeProgress', () => {
  it('marks the step it is on and counts the questions to answer', () => {
    render(<IntakeProgress step={1} openQuestions={3} />);
    const current = screen.getByRole('listitem', { current: 'step' });
    expect(current.textContent).toContain('Questions');
    expect(current.textContent).toContain('3 to answer');
  });
});
