// @vitest-environment jsdom
// The Panel section of a step card (review-panels 5.2) and the rail's reviewer rows over a
// panel (5.1): each member's agent, the family it ran on, its outcome, its items and folder;
// the consolidator; what it dropped and why; a note when the panel ran on one family; a
// member that failed with no consolidator reading as the step failed; and the members against
// the consolidator per obligation, an overruled member dispute first with its disposition
// (in-session-doer-validation 11.6). A doer's panel — the design panel (mvp-rework 09) — links
// each member's documents and shows what became of every item it raised; a design the
// consolidator revised alone shows the panel that made it first.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CrProvider } from '@/change-requests/components/CrContext';
import {
  panelIsDoer,
  panelRunFor,
  panelViewFor,
  revisedPanelOrigin,
} from '@/change-requests/lib/panel';
import type { ActivityRecordRow } from '@/change-requests/lib/snapshotTypes';
import {
  activityStep,
  definition,
  gateStep,
  panelConsolidator,
  panelMember,
  record,
  resolvedAgent,
  snapshot,
} from '@/shared/lib/__fixtures__/snapshot';

import { ActivityDetailPanel } from './ActivityDetailPanel';
import { PanelSection } from './PanelSection';
import { panelComparison } from './panelComparison';
import { StepRail } from './StepRail';

const L2 = 'design_review_l2';
const COST = 'design_review_cost';
const steps = [
  activityStep({ id: 's0', stepIndex: 0, activityType: 'design' }),
  gateStep({
    id: 's1',
    stepIndex: 1,
    config: {
      producerActivityType: 'design',
      validatorActivityTypes: [L2, COST],
      maxCycles: 3,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
    },
  }),
];
const running = { status: 'in_progress', completedAt: null } as const;

function review(verdict: string, decision: string, comments: unknown[] = []) {
  return { contractId: 'design_review@1', decision, payload: { verdict, comments } };
}

const mustFix = { id: 'c1', kind: 'must_fix', sectionId: 's', comment: 'add a rollback' };
const suggestion = { id: 'c2', kind: 'suggestion', sectionId: 's', comment: 'rename it' };

function member(key: string, over?: Partial<ActivityRecordRow>) {
  return panelMember(key, 1, { activityType: L2, ...over });
}

function withFamily(row: ActivityRecordRow, family: string): ActivityRecordRow {
  return {
    ...row,
    inputData: {
      ...row.inputData,
      execution: { agentId: row.agentId, family },
    },
  };
}

function card(records: ActivityRecordRow[], agents = AGENTS): ReactElement {
  return (
    <CrProvider crId="cr-1" apiUrl="http://api.test" accessToken="t">
      <ActivityDetailPanel
        snapshot={snapshot({
          workflowDefinition: definition(steps),
          crActivityRecords: records,
          activities: [
            { activityType: L2, displayName: 'Design Review L2' },
            { activityType: COST, displayName: 'Design Review Cost' },
          ],
          resolvedAgents: [
            resolvedAgent({
              activityType: L2,
              agentId: 'agent-consolidator',
              agentName: 'Opus consolidator',
              panelMemberIds: ['agent-m1', 'agent-m2'],
            }),
          ],
        })}
        activityType={L2}
        apiUrl="http://api.test"
        accessToken="t"
        agents={agents}
      />
    </CrProvider>
  );
}

// The step card rendered on its Detail tab, where the Panel section is (the card opens on Summary).
function renderDetail(ui: ReactElement): void {
  render(ui);
  fireEvent.click(screen.getByTestId('step-tab-detail'));
}

const AGENTS = [
  { id: 'agent-m1', name: 'Sonnet reviewer' },
  { id: 'agent-m2', name: 'Sol reviewer' },
];

function consolidated(families?: {
  m1: string;
  m2: string;
  consolidator: string;
}): [ActivityRecordRow, ActivityRecordRow, ActivityRecordRow] {
  let m1 = member('m1', { outputData: review('revise', 'rejected', [mustFix, suggestion]) });
  let m2 = member('m2', { outputData: review('approve', 'approved') });
  let consolidator = panelConsolidator([m1, m2], 1, {
    activityType: L2,
    outputData: {
      ...review('approve', 'approved'),
      panel: {
        role: 'consolidator',
        disposition: [
          { member: 'm1', itemId: 'c1', outcome: 'dropped', reason: 'the design has one already' },
          { member: 'm1', outcome: 'dropped', reason: 'its only blocker is met' },
        ],
      },
    },
  });
  if (families !== undefined) {
    m1 = withFamily(m1, families.m1);
    m2 = withFamily(m2, families.m2);
    consolidator = withFamily(consolidator, families.consolidator);
  }
  return [m1, m2, consolidator];
}

describe('the Panel section', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ data: { dir: 'x', files: [] } }))),
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('lists each member — agent, family, outcome, items, folder — and the consolidator', () => {
    renderDetail(card(consolidated()));
    const section = screen.getByTestId('panel-section');
    const runs = within(section).getAllByTestId('panel-run');
    expect(runs).toHaveLength(3);
    const [m1, m2, consolidator] = runs as [HTMLElement, HTMLElement, HTMLElement];
    expect(m1.textContent).toContain('m1');
    expect(m1.textContent).toContain('Sonnet reviewer');
    expect(m1.textContent).toContain('ran on anthropic');
    expect(m1.textContent).toContain('revision requested');
    // The suggestion is no item.
    expect(m1.textContent).toContain('1 item');
    expect(m1.textContent).toContain('step-gate--design_review_l2~m1/cycle-1');
    expect(m2.textContent).toContain('Sol reviewer');
    expect(m2.textContent).toContain('ran on openai');
    expect(m2.textContent).toContain('approved');
    expect(consolidator.textContent).toContain('consolidator');
    expect(consolidator.textContent).toContain('Opus consolidator');
  });

  it('shows what the consolidator dropped, with its reasons, and an overturned rejection', () => {
    renderDetail(card(consolidated()));
    const drops = screen.getByTestId('panel-drops');
    expect(drops.textContent).toContain('m1 · c1');
    expect(drops.textContent).toContain('the design has one already');
    expect(drops.textContent).toContain('rejection overturned');
    expect(drops.textContent).toContain('its only blocker is met');
    expect(screen.queryByTestId('panel-one-family')).toBeNull();
  });

  it('says so when every member and the consolidator ran on one family', () => {
    renderDetail(
      card(consolidated({ m1: 'anthropic', m2: 'anthropic', consolidator: 'anthropic' })),
    );
    expect(screen.getByTestId('panel-one-family').textContent).toContain('ran on anthropic');
  });

  it('names a member by its model when the page has no agents list', () => {
    const [m1, ...rest] = consolidated();
    const withModel = {
      ...m1,
      inputData: { ...m1.inputData, execution: { agentId: 'agent-m1', model: 'sonnet-5.5' } },
    };
    renderDetail(card([withModel, ...rest], []));
    const [first] = within(screen.getByTestId('panel-section')).getAllByTestId('panel-run');
    expect(first?.textContent).toContain('sonnet-5.5');
  });

  it('a member failed and no consolidator ran: the step reads failed, naming the member', () => {
    renderDetail(
      card([member('m1', running), member('m2', { status: 'failed', errorMessage: 'no submit' })]),
    );
    // The header's chip, first on the card.
    expect(screen.getAllByTestId('step-state')[0]?.textContent).toBe('failed');
    expect(screen.getByTestId('step-failed').textContent).toContain(
      'Panel member m2 failed: no submit',
    );
    expect(screen.getByTestId('panel-no-consolidator').textContent).toContain('did not run');
    expect(within(screen.getByTestId('panel-section')).getAllByTestId('panel-run')).toHaveLength(2);
  });

  it('a single agent’s step has no Panel section', () => {
    renderDetail(card([record({ activityType: L2, outputData: review('approve', 'approved') })]));
    expect(screen.queryByTestId('panel-section')).toBeNull();
  });
});

// ── Members against the consolidator, per obligation (11.6) ──────────────────────────────

function attest(obligationId: string, assessment: 'confirmed' | 'disputed', reason?: string) {
  return {
    obligationId,
    documentId: 'chk.retry',
    activityType: 'design',
    assessment,
    ...(reason !== undefined && { reason }),
  };
}

function attesting(verdict: string, decision: string, rows: unknown[]) {
  return {
    contractId: 'design_review@1',
    decision,
    payload: { verdict, comments: [], upstreamConformance: rows },
    upstreamConformance: rows,
    attestedLedgers: { design: 'a1b2c3d4e5f60718' },
  };
}

const OVERRULE_REASON = 'The cap is in §3; m1 read the revision before it.';

// m1 disputes chk.retry#2, the consolidator confirms it; m2 confirms both. With `entry`, the
// disposition accounts for the overrule.
function attested(entry: boolean): ActivityRecordRow[] {
  const m1 = member('m1', {
    outputData: attesting('revise', 'rejected', [
      attest('chk.retry#1', 'confirmed', 'Bounded at 5.'),
      attest('chk.retry#2', 'disputed', 'No cap on the retry.'),
    ]),
  });
  const m2 = member('m2', {
    outputData: attesting('approve', 'approved', [
      attest('chk.retry#1', 'confirmed', 'Bounded.'),
      attest('chk.retry#2', 'confirmed'),
    ]),
  });
  const consolidator = panelConsolidator([m1, m2], 1, {
    activityType: L2,
    outputData: {
      ...attesting('approve', 'approved', [
        attest('chk.retry#1', 'confirmed', 'Bounded at 5, design §2.'),
        attest('chk.retry#2', 'confirmed', 'Capped in design §3.'),
      ]),
      panel: {
        role: 'consolidator',
        disposition: [
          { member: 'm1', outcome: 'dropped', reason: 'its one dispute does not hold' },
          ...(entry
            ? [
                {
                  kind: 'attestation',
                  member: 'm1',
                  producer: 'design',
                  obligationId: 'chk.retry#2',
                  reason: OVERRULE_REASON,
                },
              ]
            : []),
        ],
      },
    },
  });
  return [m1, m2, consolidator];
}

function sectionOf(records: ActivityRecordRow[]): ReactElement {
  const shown = records.at(-1) ?? null;
  const run = panelRunFor(shown, records);
  if (run === null) throw new Error('the records make no panel run');
  return <PanelSection run={run} agentNameOf={(r) => r.agentId ?? 'agent'} />;
}

function comparisonRows(): HTMLElement[] {
  return screen.getAllByTestId('panel-comparison-row');
}

function firstRow(): HTMLElement {
  const [first] = comparisonRows();
  if (first === undefined) throw new Error('no comparison row');
  return first;
}

describe('members against the consolidator, per obligation', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ data: { dir: 'x', files: [] } }))),
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('the review card puts a member dispute the consolidator confirmed first, with its reason', () => {
    renderDetail(card(attested(true)));
    const comparison = screen.getByTestId('panel-comparison');
    expect(comparison.dataset['producer']).toBe('design');
    expect(comparison.textContent).toContain('1 member dispute overruled');
    const first = firstRow();
    expect(first.dataset['obligationId']).toBe('chk.retry#2');
    expect(first.dataset['overruled']).toBe('true');
    const overrule = within(first).getByTestId('panel-overrule');
    expect(overrule.dataset['member']).toBe('m1');
    expect(overrule.dataset['entry']).toBe('present');
    expect(overrule.textContent).toContain(OVERRULE_REASON);
    // The obligation no run disputed is folded below it.
    const agreed = screen.getByTestId('panel-comparison-agreed');
    expect(agreed.textContent).toContain('No run disputed (1)');
    expect(within(agreed).getByTestId('panel-comparison-row').dataset['obligationId']).toBe(
      'chk.retry#1',
    );
    // The finding disposition still reads as before.
    expect(screen.getByTestId('panel-drops').textContent).toContain(
      'its one dispute does not hold',
    );
  });

  it('flags an overruled dispute whose record carries no disposition entry', () => {
    render(sectionOf(attested(false)));
    const first = firstRow();
    expect(first.dataset['obligationId']).toBe('chk.retry#2');
    const overrule = within(first).getByTestId('panel-overrule');
    expect(overrule.dataset['entry']).toBe('missing');
    expect(overrule.textContent).toContain('no entry');
    expect(screen.getByTestId('panel-comparison').textContent).toContain('1 with no entry');
  });

  it('renders the members’ column and the consolidator’s side by side, stacked when narrow', () => {
    render(sectionOf(attested(true)));
    const row = firstRow();
    const members = within(row).getByTestId('panel-comparison-members');
    const consolidator = within(row).getByTestId('panel-comparison-consolidator');
    // Two columns from 40rem of the card's width, one below it.
    expect(members.parentElement).toBe(consolidator.parentElement);
    expect(members.parentElement?.className).toContain('grid-cols-1');
    expect(members.parentElement?.className).toContain('@min-[40rem]:grid-cols-2');
    expect(row.closest(String.raw`.\@container`)).not.toBeNull();
    const words = (el: HTMLElement) =>
      within(el)
        .getAllByTestId('panel-comparison-word')
        .map((w) => `${w.dataset['run'] ?? ''}:${w.dataset['state'] ?? ''}`);
    // m2 confirmed without a reason: told apart.
    expect(words(members)).toEqual(['m1:disputed', 'm2:confirmed_no_reason']);
    expect(words(consolidator)).toEqual(['consolidator:confirmed']);
    expect(members.textContent).toContain('No cap on the retry.');
    expect(consolidator.textContent).toContain('Capped in design §3.');
  });

  it('a dispute the consolidator shares is no overrule; a panel that attests nothing shows none', () => {
    const [m1, m2, consolidator] = attested(false) as [
      ActivityRecordRow,
      ActivityRecordRow,
      ActivityRecordRow,
    ];
    const sharing = {
      ...consolidator,
      outputData: {
        ...consolidator.outputData,
        upstreamConformance: [attest('chk.retry#2', 'disputed', 'No cap.')],
      },
    };
    const run = panelRunFor(sharing, [m1, m2, sharing]);
    const [comparison] = run === null ? [] : panelComparison(run);
    const [row] = comparison?.rows ?? [];
    expect(row?.id).toBe('chk.retry#2');
    expect(row?.disputed).toBe(true);
    expect(row?.overrules).toEqual([]);

    render(sectionOf(consolidated()));
    expect(screen.queryByTestId('panel-comparison')).toBeNull();
  });

  it('shows the members’ words while the consolidator has not run', () => {
    const [m1, m2] = attested(false) as [ActivityRecordRow, ActivityRecordRow];
    // A stand-in's run: the members, no consolidator yet.
    const run = { consolidator: null, members: [m1, m2], disposition: [], overruledDisputes: [] };
    render(<PanelSection run={run} agentNameOf={() => 'agent'} />);
    const first = firstRow();
    expect(first.dataset['overruled']).toBe('false');
    expect(within(first).getByTestId('panel-comparison-consolidator').textContent).toContain(
      'has not run',
    );
  });
});

describe('the rail over a panel', () => {
  afterEach(cleanup);

  it('one reviewer row per validator, the panel’s failed through its stand-in', () => {
    render(
      <StepRail
        snapshot={snapshot({
          workflowDefinition: definition(steps),
          crActivityRecords: [
            record({ id: 'd1', activityType: 'design' }),
            member('m1', running),
            member('m2', { status: 'failed' }),
            record({ id: 'cost', activityType: COST, inputData: { parameters: { cycle: 1 } } }),
          ],
          activities: [
            { activityType: L2, displayName: 'Design Review L2' },
            { activityType: COST, displayName: 'Design Review Cost' },
          ],
        })}
        selectedNodeId={null}
        onSelect={vi.fn()}
      />,
    );
    const gateRow = screen
      .getAllByTestId('step-rail-item')
      .find((el) => el.getAttribute('aria-expanded') !== null);
    if (gateRow !== undefined) fireEvent.click(gateRow);
    // The design, the gate, and one row per validator — no row for a member.
    const items = screen.getAllByTestId('step-rail-item');
    expect(items).toHaveLength(4);
    const l2Rows = items.filter(
      (el) => el.textContent.includes('Design Review L2') && !el.textContent.includes('+'),
    );
    expect(l2Rows).toHaveLength(1);
    expect(l2Rows[0]?.querySelector('[class*="text-destructive"]')?.textContent).toBe('✕');
  });
});

// ── A doer's panel: the design panel (mvp-rework 09, "Web") ──────────────────────────────────

const DESIGN = 'solution_architect';
const DETAILED = 'detailed_design';
const DOCS = '_rogo/change-requests/CR-1-pay';

// A design run's output as a record keeps it: its stored payload and the documents it wrote.
function designOutput(documents: string[], extra: Record<string, unknown> = {}) {
  return {
    shape: 'structured',
    contractId: 'solution_design@1',
    payload: { depth: 'minimal', decisions: [{ id: 'dd-1' }] },
    documents,
    ...extra,
  };
}

function designMember(type: string, key: string, docName: string): ActivityRecordRow {
  return panelMember(key, 1, {
    activityType: type,
    outputData: designOutput([`${DOCS}/steps/step-gate--${type}~${key}/cycle-1/${docName}`]),
  });
}

// Two designers and the consolidator that merged them, on `type`.
function designPanel(type: string, docName: string) {
  const m1 = designMember(type, 'm1', docName);
  const m2 = designMember(type, 'm2', docName);
  const consolidator = panelConsolidator([m1, m2], 1, {
    activityType: type,
    outputData: designOutput([`${DOCS}/design/${docName}`], {
      panel: {
        role: 'consolidator',
        disposition: [
          { member: 'm1', itemId: 'decision:dd-1', outcome: 'kept', into: 'decision:dd-1' },
          { member: 'm1', itemId: 'risk:RISK-1', outcome: 'merged', into: 'risk:R1' },
          { member: 'm2', itemId: 'decision:dd-1', outcome: 'merged', into: 'decision:dd-1' },
          {
            member: 'm2',
            itemId: 'decision:reuse-invoices',
            outcome: 'dropped',
            reason: 'A payment is not an invoice line.',
          },
        ],
      },
    }),
  });
  return { m1, m2, consolidator };
}

function doerSection(records: ActivityRecordRow[], shown: ActivityRecordRow) {
  const view = panelViewFor(shown, records);
  if (view === null) throw new Error('no panel');
  const opened: string[] = [];
  render(
    <PanelSection
      run={view.run}
      revisedBy={view.revisedBy}
      agentNameOf={(r) => r.agentId ?? 'unknown'}
      onOpenDocument={(path) => {
        opened.push(path);
      }}
    />,
  );
  return { view, opened };
}

describe('a doer’s Panel section (the design panel)', () => {
  afterEach(cleanup);

  it.each([
    [DESIGN, 'design.md'],
    [DETAILED, 'detailed-design.md'],
  ])('%s: each member links the documents its record lists, and opens them', (type, docName) => {
    const { m1, m2, consolidator } = designPanel(type, docName);
    const { opened } = doerSection([m1, m2, consolidator], consolidator);
    const section = screen.getByTestId('panel-section');
    expect(section.dataset['panel']).toBe('doer');
    const members = within(section).getAllByTestId('panel-run');
    expect(members.map((m) => m.dataset['member'])).toEqual(['m1', 'm2']);
    const [m1Run] = members;
    if (m1Run === undefined) throw new Error('no m1');
    const [m1Link] = within(m1Run).getAllByTestId('panel-member-document');
    // The name below its own step folder, never a fixed file name.
    expect(m1Link?.textContent).toBe(docName);
    if (m1Link === undefined) throw new Error('no link');
    fireEvent.click(m1Link);
    expect(opened).toEqual([`${DOCS}/steps/step-gate--${type}~m1/cycle-1/${docName}`]);
    // The consolidator's own document links too.
    const consolidatorRow = screen.getByTestId('panel-consolidator');
    expect(within(consolidatorRow).getByTestId('panel-member-document').textContent).toBe(
      `${DOCS}/design/${docName}`,
    );
    // No reviewer view: no verdicts, no per-obligation comparison.
    expect(screen.queryByTestId('panel-drops')).toBeNull();
    expect(screen.queryByTestId('panel-comparison')).toBeNull();
  });

  it('shows what became of each member item: kept, merged into, dropped with its reason', () => {
    const { m1, m2, consolidator } = designPanel(DESIGN, 'design.md');
    doerSection([m1, m2, consolidator], consolidator);
    const fates = screen.getAllByTestId('panel-item-fate').map((el) => ({
      member: el.dataset['member'],
      item: el.dataset['item'],
      outcome: el.dataset['outcome'],
      text: el.textContent,
    }));
    expect(
      fates.map(
        ({ member, item, outcome }) => `${String(member)}/${String(item)}=${String(outcome)}`,
      ),
    ).toEqual([
      'm1/decision:dd-1=kept',
      'm1/risk:RISK-1=merged',
      'm2/decision:dd-1=merged',
      'm2/decision:reuse-invoices=dropped',
    ]);
    expect(fates[1]?.text).toContain('into risk:R1');
    expect(fates[3]?.text).toContain('A payment is not an invoice line.');
    expect(fates[3]?.text).not.toContain('into');
    // Each member's items sit under that member.
    const [first] = within(screen.getByTestId('panel-section')).getAllByTestId('panel-run');
    if (first === undefined) throw new Error('no member');
    expect(within(first).getAllByTestId('panel-item-fate')).toHaveLength(2);
  });

  it('a design the consolidator revised alone shows the panel that made it first', () => {
    const { m1, m2, consolidator } = designPanel(DESIGN, 'design.md');
    // The send-back's revise: the consolidator alone, cycle 2, naming no members.
    const revise = panelConsolidator([], 2, {
      id: 'rec-revise',
      activityType: DESIGN,
      outputData: designOutput([`${DOCS}/design/design.md`]),
    });
    const { view } = doerSection([m1, m2, consolidator, revise], revise);
    expect(view.revisedBy?.id).toBe('rec-revise');
    expect(view.run.consolidator?.id).toBe(consolidator.id);
    expect(screen.getByTestId('panel-revised').textContent).toContain('revised this output alone');
    const members = within(screen.getByTestId('panel-section')).getAllByTestId('panel-run');
    expect(members.map((m) => m.dataset['member'])).toEqual(['m1', 'm2']);
    expect(screen.getAllByTestId('panel-item-fate')).toHaveLength(4);
  });

  it('a single run between the revise and the panel breaks the walk: no panel to show', () => {
    const { m1, m2, consolidator } = designPanel(DESIGN, 'design.md');
    const single = record({ id: 'rec-single', activityType: DESIGN, outputData: designOutput([]) });
    const revise = panelConsolidator([], 2, { id: 'rec-revise', activityType: DESIGN });
    const records = [m1, m2, consolidator, single, revise];
    expect(revisedPanelOrigin(revise, records)).toBeNull();
    expect(panelViewFor(revise, records)?.run.members).toEqual([]);
    expect(revisedPanelOrigin(revise, [m1, m2, consolidator, revise])?.id).toBe(consolidator.id);
  });

  it('a review panel keeps the reviewer view', () => {
    const [m1, m2, consolidator] = consolidated();
    const run = panelRunFor(consolidator, [m1, m2, consolidator]);
    if (run === null) throw new Error('no run');
    expect(panelIsDoer(run)).toBe(false);
    expect(panelIsDoer(designPanelRun())).toBe(true);
  });

  it('the step card links the members’ documents of a design step', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ data: { dir: 'x', files: [] } }))),
    );
    try {
      const { m1, m2, consolidator } = designPanel(DESIGN, 'design.md');
      render(
        <CrProvider crId="cr-1" apiUrl="http://api.test" accessToken="t">
          <ActivityDetailPanel
            snapshot={snapshot({
              workflowDefinition: definition([
                activityStep({ id: 's0', stepIndex: 0, activityType: DESIGN }),
              ]),
              crActivityRecords: [m1, m2, consolidator],
              activities: [{ activityType: DESIGN, displayName: 'High-level design' }],
            })}
            activityType={DESIGN}
            apiUrl="http://api.test"
            accessToken="t"
            agents={[]}
          />
        </CrProvider>,
      );
      fireEvent.click(screen.getByTestId('step-tab-detail'));
      const section = screen.getByTestId('panel-section');
      expect(section.dataset['panel']).toBe('doer');
      expect(within(section).getAllByTestId('panel-member-document')).toHaveLength(3);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

function designPanelRun() {
  const { m1, m2, consolidator } = designPanel(DESIGN, 'design.md');
  const run = panelRunFor(consolidator, [m1, m2, consolidator]);
  if (run === null) throw new Error('no run');
  return run;
}
