// @vitest-environment jsdom
// The rail renders the CR's whole pipeline, seeded steps included. A CR
// started from a dev seed runs only the steps after the boundary, but the
// seed copied the earlier steps' records and documents onto it, so those
// rows are real, selectable, and tagged — not missing, and not silently
// passed off as work this run did.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  activityStep,
  gateStep,
  panelConsolidator,
  panelMember,
  record,
  snapshot,
  ticket,
} from '@/shared/lib/__fixtures__/snapshot';

import type { ActivityRecordRow } from '../../lib/snapshotTypes';

import { type RedoContextValue, RedoScope } from './RedoHost';
import {
  codeFixSnapshot,
  handoffReview,
  phaseSnapshot,
  verified,
} from './review/__fixtures__/developerReviewAndFix';
import { StepRail } from './StepRail';

// The rail's selection callback; these cases assert on what it RENDERS.
const noop = vi.fn();

function threeStepSnapshot(over?: Parameters<typeof snapshot>[0]) {
  return snapshot({
    workflowDefinition: {
      id: 'wf-1',
      name: 'default',
      kind: 'cr',
      version: 1,
      scopeLevel: 'global',
      scopeId: null,
      steps: [
        activityStep({ id: 's0', stepIndex: 0, activityType: 'solution_architect' }),
        activityStep({ id: 's1', stepIndex: 1, activityType: 'release_planner' }),
        activityStep({ id: 's2', stepIndex: 2, activityType: 'cr_closer' }),
      ],
    },
    crActivityRecords: [
      record({ id: 'r0', activityType: 'solution_architect', status: 'success' }),
      record({ id: 'r1', activityType: 'release_planner', status: 'success' }),
    ],
    ...over,
  });
}

function gated(cycles: readonly number[]) {
  return snapshot({
    workflowDefinition: {
      id: 'wf-1',
      name: 'default',
      kind: 'cr',
      version: 1,
      scopeLevel: 'global',
      scopeId: null,
      steps: [
        activityStep({ id: 's0', stepIndex: 0, activityType: 'design' }),
        gateStep({ id: 's1', stepIndex: 1 }),
      ],
    },
    crActivityRecords: cycles.flatMap((cycle) => [
      record({
        id: `d${String(cycle)}`,
        activityType: 'design',
        status: 'success',
        inputData: { parameters: { cycle } },
      }),
      record({
        id: `v${String(cycle)}`,
        activityType: 'design_review',
        status: 'success',
        inputData: { parameters: { cycle } },
      }),
    ]),
  });
}

function multiValidatorGate(openTicketFor: string | null) {
  return snapshot({
    workflowDefinition: {
      id: 'wf-1',
      name: 'default',
      kind: 'cr',
      version: 1,
      scopeLevel: 'global',
      scopeId: null,
      steps: [
        activityStep({ id: 's0', stepIndex: 0, activityType: 'design' }),
        gateStep({
          id: 's1',
          stepIndex: 1,
          config: {
            producerActivityType: 'design',
            validatorActivityTypes: ['design_review_l2', 'design_review_security'],
            maxCycles: 3,
            approvalPolicy: 'all',
            onBlock: 'notify_human',
          },
        }),
      ],
    },
    crActivityRecords: [
      record({ id: 'd1', activityType: 'design', status: 'success' }),
      record({ id: 'v1', activityType: 'design_review_l2', status: 'success' }),
      // design_review_security has no record at all.
    ],
    activities: [
      { activityType: 'design_review_l2', displayName: 'Design Review L2' },
      { activityType: 'design_review_security', displayName: 'Design Review Security' },
    ],
    openTickets:
      openTicketFor === null ? [] : [ticket({ activityType: openTicketFor, kind: 'human' })],
  });
}

describe('StepRail', () => {
  afterEach(cleanup);

  it('renders every step of the definition', () => {
    render(<StepRail snapshot={threeStepSnapshot()} selectedNodeId={null} onSelect={noop} />);
    expect(screen.getAllByTestId('step-rail-item')).toHaveLength(3);
  });

  it('tags the steps a seed stood in for, and only those', () => {
    render(
      <StepRail
        snapshot={threeStepSnapshot({ seededThroughStepIndex: 1 })}
        selectedNodeId={null}
        onSelect={noop}
      />,
    );
    const tagged = screen.getAllByTestId('step-rail-seeded');
    expect(tagged).toHaveLength(2);
    // Still selectable: the seeded step's stored document is on this CR.
    expect(screen.getAllByTestId('step-rail-item')).toHaveLength(3);
  });

  it('tags nothing on a normally started CR', () => {
    render(<StepRail snapshot={threeStepSnapshot()} selectedNodeId={null} onSelect={noop} />);
    expect(screen.queryAllByTestId('step-rail-seeded')).toHaveLength(0);
  });
  // "We went design → review → design → review" is the fact the rail could not
  // tell. A round-2 record is the whole evidence for it, so the row says ×2 and
  // nothing else changes — a gate that passed first time carries no badge,
  // because a ×1 on every step is noise and tells the reader nothing.
  describe('cycles', () => {
    it('shows no badge while the gate has turned once', () => {
      render(<StepRail snapshot={gated([1])} selectedNodeId={null} onSelect={noop} />);
      expect(screen.queryAllByTestId('step-rail-cycle')).toHaveLength(0);
    });

    it('marks the producer AND its gate once the work went round again', () => {
      render(<StepRail snapshot={gated([1, 2])} selectedNodeId={null} onSelect={noop} />);
      const badges = screen.getAllByTestId('step-rail-cycle');
      // The gate turns as a unit: the design and the review both read ×2, so
      // the rail never implies only the review repeated.
      expect(badges).toHaveLength(2);
      for (const b of badges) expect(b.textContent).toBe('×2');
    });
  });

  // A gate with 2+ validators expands into one row per reviewer. A reviewer
  // with no record yet used to hardcode `blocked` even when that reviewer's
  // own ticket is open right now (audit finding H, cr-step-state-consolidation
  // plan) — the mirror image of the "waiting hides invalid" bug fixed
  // elsewhere: here nothing could ever surface "waiting" at all.
  describe('gate reviewer rows', () => {
    it('reads blocked for a missing reviewer with no open ticket', () => {
      render(
        <StepRail snapshot={multiValidatorGate(null)} selectedNodeId={null} onSelect={noop} />,
      );
      const items = screen.getAllByTestId('step-rail-item');
      const securityRow = items.find((el) => el.textContent.includes('Security'));
      expect(securityRow?.querySelector('[class*="text-warning"]')?.textContent).toBe('⚠');
    });

    it('reads waiting, not blocked, for a missing reviewer whose own ticket is open', () => {
      render(
        <StepRail
          snapshot={multiValidatorGate('design_review_security')}
          selectedNodeId={null}
          onSelect={noop}
        />,
      );
      const items = screen.getAllByTestId('step-rail-item');
      const securityRow = items.find((el) => el.textContent.includes('Security'));
      expect(securityRow?.querySelector('[class*="text-info"]')?.textContent).toBe('⚑');
    });

    // pipeline-efficiency #10 — the phase gate runs its check first and the
    // review only on a pass, so a round whose check failed has no review in
    // it. That reviewer was never asked: not "no result", not blocked.
    it('reads skipped, not blocked, for a review left out behind a failed check', () => {
      const snap = snapshot({
        workflowDefinition: {
          id: 'wf-1',
          name: 'default',
          kind: 'cr',
          version: 1,
          scopeLevel: 'global',
          scopeId: null,
          steps: [
            activityStep({ id: 's0', stepIndex: 0, activityType: 'developer' }),
            gateStep({
              id: 's1',
              stepIndex: 1,
              config: {
                producerActivityType: 'developer',
                validatorActivityTypes: ['code_review_l1', 'local_verification'],
                maxCycles: 3,
                approvalPolicy: 'all',
                onBlock: 'notify_human',
              },
            }),
          ],
        },
        crActivityRecords: [
          record({ id: 'd1', activityType: 'developer', status: 'success' }),
          record({
            id: 'lv1',
            activityType: 'local_verification',
            status: 'success',
            inputData: { parameters: { cycle: 1 } },
            outputData: { shape: 'system_result', decision: 'rejected', checks: [] },
          }),
        ],
        activities: [
          { activityType: 'code_review_l1', displayName: 'Code Review L1' },
          { activityType: 'local_verification', displayName: 'Local Verification' },
        ],
      });
      render(<StepRail snapshot={snap} selectedNodeId={null} onSelect={noop} />);
      const items = screen.getAllByTestId('step-rail-item');
      const reviewRow = items.find((el) => el.textContent.includes('Code Review L1'));
      expect(reviewRow?.textContent).toContain('not run — checks failed');
      expect(reviewRow?.querySelector('[class*="text-warning"]')).toBeNull();
      const gateRow = items.find((el) => el.textContent.includes('review not run'));
      expect(gateRow).toBeDefined();
    });
  });
});

// pipeline-efficiency #8 — the design gate runs only the concern lenses the
// change needs (`lenses-by-change`). A lens it left out says why on its own
// row, and the gate's row does not count it among the reviews it owes.
describe('StepRail — a concern lens the change did not need', () => {
  it('reads "not needed — <why>" on the lens row, and the gate row does not count it', () => {
    const reason = 'nothing metered or growing: no capacity analysis';
    const snap = snapshot({
      workflowDefinition: {
        id: 'wf-1',
        name: 'default',
        kind: 'cr',
        version: 1,
        scopeLevel: 'global',
        scopeId: null,
        steps: [
          activityStep({ id: 's0', stepIndex: 0, activityType: 'solution_architect' }),
          gateStep({
            id: 's1',
            stepIndex: 1,
            config: {
              producerActivityType: 'solution_architect',
              validatorActivityTypes: ['design_review_l2', 'design_review_cost'],
              maxCycles: 3,
              approvalPolicy: 'all',
              onBlock: 'notify_human',
            },
          }),
        ],
      },
      crActivityRecords: [
        record({ id: 'sa1', activityType: 'solution_architect', status: 'success' }),
        record({
          id: 'l2',
          activityType: 'design_review_l2',
          status: 'success',
          inputData: {
            parameters: {
              cycle: 1,
              assuranceLevel: 2,
              skippedLenses: [{ activityType: 'design_review_cost', reason }],
            },
          },
          outputData: { decision: 'approved' },
        }),
      ],
      activities: [
        { activityType: 'design_review_l2', displayName: 'Design Review L2' },
        { activityType: 'design_review_cost', displayName: 'Design Review — Cost' },
      ],
    });
    render(<StepRail snapshot={snap} selectedNodeId={null} onSelect={noop} />);
    const gateRow = screen
      .getAllByTestId('step-rail-item')
      .find((el) => el.textContent.includes('1 review in, 1 lens not needed'));
    expect(gateRow).toBeDefined();
    if (gateRow !== undefined) fireEvent.click(gateRow);
    const items = screen.getAllByTestId('step-rail-item');
    // The lens's own row, not the gate row whose title names every validator.
    const costRow = items.find(
      (el) => el.textContent.includes('Design Review — Cost') && !el.textContent.includes(' + '),
    );
    expect(costRow?.textContent).toContain(`not needed — ${reason}`);
    // Left out on purpose: not the warning a missing reviewer gets.
    expect(costRow?.querySelector('[class*="text-warning"]')).toBeNull();
    expect(items.some((el) => el.textContent.includes('no result'))).toBe(false);
  });
});

// in-session-doer-validation 11.2 — a panel step folds out into its members
// and its consolidator. On CR-5 the operator could not find m1 and m2: the
// only place they appeared was inside the step's card.

// A finalized review: its contract's verdict, and the decision hoisted from it.
function reviewed(verdict: 'approve' | 'revise') {
  return {
    outputData: {
      contractId: 'design_review@1',
      payload: { verdict },
      decision: verdict === 'approve' ? 'approved' : 'rejected',
    },
  };
}

// design → its gate, whose one reviewer ran as a panel of two.
function panelled(records: readonly ActivityRecordRow[]) {
  return snapshot({
    workflowDefinition: {
      id: 'wf-1',
      name: 'default',
      kind: 'cr',
      version: 1,
      scopeLevel: 'global',
      scopeId: null,
      steps: [
        activityStep({ id: 's0', stepIndex: 0, activityType: 'design' }),
        gateStep({ id: 's1', stepIndex: 1 }),
      ],
    },
    crActivityRecords: [record({ id: 'd1', activityType: 'design' }), ...records],
    activities: [{ activityType: 'design_review', displayName: 'Design Review' }],
  });
}

const m1 = panelMember('m1', 1, reviewed('approve'));
const m2 = panelMember('m2', 1, reviewed('revise'));
const delivered = [m1, m2, panelConsolidator([m1, m2], 1, reviewed('approve'))];

function panelGateRow(): HTMLElement {
  const row = screen
    .getAllByTestId('step-rail-item')
    .find((el) => el.textContent.includes('Design Review'));
  if (row === undefined) throw new Error('no gate row');
  return row;
}

describe('StepRail — a panel step', () => {
  afterEach(cleanup);

  it('adds no step: the step rows are the definition’s, the panel badge on the gate row', () => {
    render(<StepRail snapshot={panelled(delivered)} selectedNodeId={null} onSelect={noop} />);
    expect(screen.getAllByTestId('step-rail-item')).toHaveLength(2);
    const shape = screen.getByTestId('step-rail-panel-shape');
    expect(shape.textContent).toBe('2 + 1');
    // On the gate's card, beside its button — not in the button's name.
    expect(shape.closest('[data-testid="step-rail-card"]')?.contains(panelGateRow())).toBe(true);
    expect(panelGateRow().textContent).not.toContain('2 + 1');
    // Folded by default, like a gate's reviewers.
    expect(screen.queryAllByTestId('step-rail-member')).toHaveLength(0);
    fireEvent.click(panelGateRow());
    expect(screen.getAllByTestId('step-rail-item')).toHaveLength(2);
  });

  it('unfolds to one row per member — key, family, verdict — and the consolidator', () => {
    render(<StepRail snapshot={panelled(delivered)} selectedNodeId={null} onSelect={noop} />);
    fireEvent.click(panelGateRow());
    const members = screen.getAllByTestId('step-rail-member');
    expect(members.map((el) => el.textContent)).toEqual([
      expect.stringContaining('m1'),
      expect.stringContaining('m2'),
    ]);
    expect(members[0]?.textContent).toContain('ran on anthropic');
    expect(members[1]?.textContent).toContain('ran on openai');
    expect(members[0]?.querySelector('[data-slot="pill"]')?.textContent).toBe('approved');
    expect(members[1]?.querySelector('[data-slot="pill"]')?.textContent).toBe('revision requested');
    const consolidator = screen.getByTestId('step-rail-consolidator');
    expect(consolidator.textContent).toContain('consolidator');
    expect(consolidator.querySelector('[data-slot="pill"]')?.textContent).toBe('approved');
  });

  it('selects a member’s own run through the member key, the step through the consolidator', () => {
    const onSelect = vi.fn();
    const onSelectMember = vi.fn();
    render(
      <StepRail
        snapshot={panelled(delivered)}
        selectedNodeId={null}
        onSelect={onSelect}
        onSelectMember={onSelectMember}
      />,
    );
    fireEvent.click(panelGateRow());
    onSelect.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'panel member m2' }));
    expect(onSelectMember).toHaveBeenCalledWith(`s1~member-${m2.id}`, {
      activityType: 'design_review',
      phaseId: null,
      memberRecordId: m2.id,
    });
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'panel consolidator' }));
    expect(onSelect).toHaveBeenCalledWith('s1~consolidator', 'design_review');
  });

  it('keeps a selected member’s row on screen and marks it', () => {
    render(
      <StepRail
        snapshot={panelled(delivered)}
        selectedNodeId={`s1~member-${m1.id}`}
        onSelect={noop}
      />,
    );
    const item = screen.getByRole('button', { name: 'panel member m1' });
    expect(item.getAttribute('aria-current')).toBe('step');
  });

  it('reads the step’s state from the consolidator, not a member that sent it back', () => {
    render(<StepRail snapshot={panelled(delivered)} selectedNodeId={null} onSelect={noop} />);
    // ✓ — the consolidator approved; m2's revise is its own row's, not the step's.
    expect(panelGateRow().querySelector('[class*="text-success"]')?.textContent).toBe('✓');
    fireEvent.click(panelGateRow());
    const m2Row = screen.getByRole('button', { name: 'panel member m2' });
    expect(m2Row.querySelector('[class*="text-warning"]')?.textContent).toBe('!');
  });

  it('lists the members of a panel whose consolidator has not run (its stand-in)', () => {
    const running = { status: 'in_progress', completedAt: null } as const;
    render(
      <StepRail
        snapshot={panelled([panelMember('m1', 1, running), panelMember('m2', 1)])}
        selectedNodeId={null}
        onSelect={noop}
      />,
    );
    expect(screen.getAllByTestId('step-rail-item')).toHaveLength(2);
    fireEvent.click(panelGateRow());
    expect(screen.getAllByTestId('step-rail-member')).toHaveLength(2);
    const consolidator = screen.getByTestId('step-rail-consolidator');
    expect(consolidator.textContent).toContain('runs once every member has delivered');
    // A note, not a target: there is no consolidator run to open.
    expect(consolidator.querySelector('button')).toBeNull();
  });
});

// A page's redo scope whose step rows read `refused` (step index → the api's reason).
function redoScopeOf(refused: ReadonlyMap<number, string> = new Map()): RedoContextValue & {
  open: ReturnType<typeof vi.fn>;
} {
  const open = vi.fn();
  return {
    offered: true,
    open,
    targetOf: () => null,
    dispatchLabel: () => null,
    stepRedo: (stepIndex, phaseId) =>
      phaseId === null
        ? { label: `step ${String(stepIndex)}`, refusal: refused.get(stepIndex) ?? null }
        : null,
  };
}

// "Redo from here" on every step row (_plans/one-redo-always-available.md 4.1): beside the row's
// own button, never inside it; it opens the page's redo on that step; a step the api refuses is
// greyed, its reason the tooltip and the accessible description. Outside a page's redo scope the
// rail offers none.
describe('StepRail — Redo from here', () => {
  afterEach(cleanup);

  it('offers none outside a page’s redo scope', () => {
    render(<StepRail snapshot={threeStepSnapshot()} selectedNodeId={null} onSelect={noop} />);
    expect(screen.queryAllByTestId('step-rail-redo')).toHaveLength(0);
  });

  it('puts one beside every step row, not inside its button, and opens the redo on that step', () => {
    const redo = redoScopeOf();
    const onSelect = vi.fn();
    render(
      <RedoScope redo={redo}>
        <StepRail snapshot={threeStepSnapshot()} selectedNodeId={null} onSelect={onSelect} />
      </RedoScope>,
    );
    const buttons = screen.getAllByTestId('step-rail-redo');
    expect(buttons).toHaveLength(3);
    for (const button of buttons) {
      expect(button.closest('[data-testid="step-rail-item"]')).toBeNull();
      expect(button.getAttribute('aria-label')).toMatch(/^Redo from here: /);
    }
    const second = buttons[1];
    expect(second?.getAttribute('aria-label')).toMatch(/^Redo from here: /);
    if (second !== undefined) fireEvent.click(second);
    expect(redo.open).toHaveBeenCalledWith({ at: { stepIndex: 1, phaseId: null } });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('greys a refused step with its reason, and opens nothing', () => {
    const redo = redoScopeOf(
      new Map([[2, 'The step before it, cr/s1, is pending, not finished.']]),
    );
    render(
      <RedoScope redo={redo}>
        <StepRail snapshot={threeStepSnapshot()} selectedNodeId={null} onSelect={noop} />
      </RedoScope>,
    );
    const [first, , last] = screen.getAllByTestId('step-rail-redo');
    expect(first).toHaveProperty('disabled', false);
    expect(last).toHaveProperty('disabled', true);
    const why = 'Cannot redo from here: The step before it, cr/s1, is pending, not finished.';
    const described = document.querySelector(
      `[id="${last?.getAttribute('aria-describedby') ?? ''}"]`,
    );
    expect(described?.textContent).toBe(why);
    expect(last?.parentElement?.getAttribute('title')).toBe(why);
    // The reason's sr-only span is held by its row: inside the rail's scroll box it must not
    // stretch the page from a row scrolled out of view.
    expect(last?.parentElement?.className).toContain('relative');
    if (last !== undefined) fireEvent.click(last);
    expect(redo.open).not.toHaveBeenCalled();
  });
});

describe('StepRail — a review and its fix', () => {
  const texts = (snap: ReturnType<typeof snapshot>) => {
    const { container, unmount } = render(
      <StepRail snapshot={snap} selectedNodeId={null} onSelect={noop} />,
    );
    const gate = screen
      .getAllByRole('button')
      .find((row) => row.getAttribute('aria-expanded') === 'false');
    if (gate === undefined) throw new Error('no gate row to unfold');
    fireEvent.click(gate);
    const said = container.textContent;
    unmount();
    return said;
  };

  it('says what the reviewer did beside its row, and names the published fix', () => {
    const said = texts(codeFixSnapshot({ second: null }));
    expect(said).toContain('Corrected by the reviewer');
    expect(said).toContain('Reviewer revision');
  });

  it('an approval and a handoff read as before', () => {
    expect(texts(codeFixSnapshot())).not.toContain('Corrected by the reviewer');
    const handed = texts(phaseSnapshot([[verified(1), handoffReview()]]));
    expect(handed).toContain('revision requested');
    expect(handed).not.toContain('Corrected by the reviewer');
  });
});
