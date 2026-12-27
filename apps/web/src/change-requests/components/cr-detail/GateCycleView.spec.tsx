// @vitest-environment jsdom
// The gate cycle view (in-session-doer-validation 11.3): one gate cycle as a spine, in the order
// it happened; each stage a way into its card; a stage that did not happen one muted line; the
// stage that decided the cycle the one thing highlighted.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  definition,
  gateBudget,
  gateStep,
  phase,
  record,
} from '../../../shared/lib/__fixtures__/snapshot';
import {
  designOne,
  GATE_ID,
  gateSnapshot,
  JUDGE_QUOTE,
  JUDGE_SENTENCE,
  L3,
  LAST_REJECTION,
  LEDGER,
  m2,
  OBLIGATION,
  PRODUCER,
  SECURITY,
  securityOne,
} from './__fixtures__/gateCycle';
import { GateCycleView } from './GateCycleView';
import { type GateCyclePick, gatesWithCycles } from './gateCycleModel';
import {
  codeFixSnapshot,
  GATE_NODE,
  handoffSnapshot,
} from './review/__fixtures__/developerReviewAndFix';

afterEach(cleanup);

const CYCLE_ONE_PICK: GateCyclePick = { gateKey: GATE_ID, cycle: 1 };
const REVIEWER_REFUSAL =
  'upstreamConformance confirms check.harness-change#10 but gives no reason.';

function renderView(pick: GateCyclePick | null = CYCLE_ONE_PICK, snap = gateSnapshot()) {
  const onSelect = vi.fn();
  const onSelectMember = vi.fn();
  const onPick = vi.fn();
  render(
    <GateCycleView
      snapshot={snap}
      gates={gatesWithCycles(snap)}
      agents={[{ id: 'agent-architect', name: 'Architect' }]}
      pick={pick}
      onPick={onPick}
      onSelect={onSelect}
      onSelectMember={onSelectMember}
    />,
  );
  return { onSelect, onSelectMember, onPick };
}

function stage(key: string): HTMLElement {
  return screen.getByTestId(`gate-stage-${key}`);
}

describe('GateCycleView', () => {
  it('shows every stage of a cycle in order, numbered, under a header that counts', () => {
    renderView();
    const spine = screen.getByTestId('gate-spine');
    expect(
      within(spine)
        .getAllByRole('listitem')
        .filter((li) => li.dataset['testid']?.startsWith('gate-stage-') === true)
        .map((li) => li.dataset['testid']),
    ).toEqual([
      'gate-stage-doer',
      'gate-stage-validators',
      'gate-stage-answers',
      'gate-stage-reruns',
      'gate-stage-decision',
    ]);
    expect(screen.getByTestId('gate-cycle-title').textContent).toBe(
      'Design gate · attempt 1 · reviews 1/3 · local check failures 0/5',
    );
    expect(screen.getByTestId('gate-cycle-decision').textContent).toBe('revise');
    expect(screen.getByTestId('gate-cycle-counts').textContent).toBe(
      '2 refused submits · 2 judged, 1 fixed · 2 disputes',
    );
    expect(screen.queryByTestId('gate-count-reasonless')).toBeNull();

    const doer = stage('doer');
    expect(within(doer).getByTestId('gate-stage-doer-open').textContent).toContain(
      'Solution Architect · Architect · claude-sonnet-5-5 · 41m',
    );
    expect(within(doer).getByTestId('gate-doer-state').textContent).toBe('accepted');
    expect(
      within(doer)
        .getAllByTestId('gate-doer-refusal')
        .map((li) => li.textContent),
    ).toEqual([
      expect.stringContaining('submit 1 refused — citation_line_out_of_range, quote_line_mismatch'),
      expect.stringContaining('submit 2 refused — too_big'),
    ]);
    expect(within(doer).getByTestId('gate-doer-ready-check').textContent).toBe(
      'ready check — 3 asked (1 must), 1 changed',
    );
    expect(
      within(doer)
        .getAllByTestId('gate-doer-judge-round')
        .map((li) => li.textContent),
    ).toEqual([
      expect.stringContaining(
        'judge round 1 — 2 calls · check.harness-change#10 contradicts → fixed',
      ),
      expect.stringContaining('judge round 2 — 1 call'),
    ]);
    // No `submitAttempts` on the fixture, and its checks may each have led to a resubmit: the
    // accepted submit is not numbered rather than numbered wrong.
    expect(within(doer).getByTestId('gate-doer-accepted').textContent).toBe('submit accepted');
    expect(within(doer).queryByTestId('gate-doer-submits')).toBeNull();
    expect(within(stage('validators')).queryByTestId('gate-reviewer-checks')).toBeNull();

    expect(
      within(stage('validators'))
        .getAllByTestId('gate-reviewer-verdict')
        .map((p) => p.textContent),
    ).toEqual(['revision requested', 'approved (provisional)']);
    expect(within(stage('validators')).getByTestId('gate-panel-overruled').textContent).toBe(
      '1 member dispute confirmed',
    );
    expect(within(stage('answers')).getByTestId('gate-stage-answers-open').textContent).toContain(
      '2 questions from Design Review — Security, all answered',
    );
    expect(within(stage('reruns')).getByTestId('gate-reviewer-verdict').textContent).toBe(
      'revision requested',
    );
    expect(within(stage('decision')).getByTestId('gate-stage-decision-next').textContent).toContain(
      'revise → cycle 2',
    );
    expect(within(stage('decision')).getByTestId('gate-decision-words').textContent).toBe(
      '2 disputes on 1 obligation',
    );
  });

  it('numbers the accepted submit by the run’s own count, with the resubmits a check led to', () => {
    const snap = gateSnapshot();
    snap.crActivityRecords = snap.crActivityRecords.map((r) =>
      r.id === designOne.id ? { ...r, submitAttempts: 5 } : r,
    );
    renderView(CYCLE_ONE_PICK, snap);
    const doer = stage('doer');
    expect(within(doer).getByTestId('gate-doer-accepted').textContent).toBe('submit 5 accepted');
    expect(within(doer).getByTestId('gate-doer-submits').textContent).toBe(
      '5 submits: 2 refused, 2 after a check',
    );
  });

  it('lists a reviewer’s and a panel member’s refused submits, and counts them in the header', () => {
    const refusal = {
      kind: 'gate' as const,
      issues: [],
      codes: [
        'attestation_confirm_reason_missing',
        'attestation_contradicted_confirm_reason_missing',
      ],
    };
    const snap = gateSnapshot();
    snap.crActivityRecords = snap.crActivityRecords.map((r) => {
      if (r.id === securityOne.id) {
        return {
          ...r,
          submitRejections: [refusal],
          lastRejection: REVIEWER_REFUSAL,
          submitAttempts: 2,
        };
      }
      if (r.id === m2.id) return { ...r, submitRejections: [refusal], submitAttempts: 2 };
      return r;
    });
    renderView(CYCLE_ONE_PICK, snap);
    expect(screen.getByTestId('gate-count-refused').textContent).toBe(
      '4 refused submits (2 by reviewers)',
    );
    const validators = stage('validators');
    expect(
      within(validators)
        .getAllByTestId('gate-reviewer-refusal')
        .map((li) => li.textContent),
    ).toEqual([
      expect.stringContaining(
        'L3 m2: submit 1 refused — attestation_confirm_reason_missing, attestation_contradicted_confirm_reason_missing',
      ),
      expect.stringContaining('Security: submit 1 refused — attestation_confirm_reason_missing'),
    ]);
    expect(
      within(validators)
        .getAllByTestId('gate-reviewer-accepted')
        .map((li) => li.textContent),
    ).toEqual(['L3 m2: submit 2 accepted', 'Security: submit 2 accepted']);
    // The doer's refusals stay the doer's.
    expect(within(stage('doer')).getAllByTestId('gate-doer-refusal')).toHaveLength(2);

    const [, security] = within(validators).getAllByTestId('gate-refusal-reason');
    if (security === undefined) throw new Error('no security refusal');
    fireEvent.click(security);
    const dialog = screen.getByTestId('gate-refusal-dialog');
    expect(dialog.textContent).toContain('attestation_contradicted_confirm_reason_missing');
    expect(screen.getByTestId('gate-refusal-text').textContent).toBe(REVIEWER_REFUSAL);
    expect(screen.getByRole('dialog').textContent).toContain('Security · submit 1 refused');
  });

  it('says so when every refused submit was a reviewer’s', () => {
    const snap = gateSnapshot();
    snap.crActivityRecords = snap.crActivityRecords.map((r) => {
      if (r.id === designOne.id) return { ...r, submitRejections: [], submitAttempts: 1 };
      if (r.id === securityOne.id) {
        return { ...r, submitRejections: [{ kind: 'gate', issues: [], codes: ['x'] }] };
      }
      return r;
    });
    renderView(CYCLE_ONE_PICK, snap);
    expect(screen.getByTestId('gate-count-refused').textContent).toBe(
      '1 refused submit (1 by a reviewer)',
    );
  });

  it('highlights only the stage that decided the cycle', () => {
    renderView();
    expect(stage('reruns').className).toContain('bg-warning/10');
    expect(stage('reruns').dataset['deciding']).toBe('true');
    for (const key of ['doer', 'validators', 'answers', 'decision']) {
      expect(stage(key).dataset['deciding']).toBeUndefined();
      expect(stage(key).className).not.toContain('/10');
    }
  });

  it('marks an exhausted gate destructive', () => {
    renderView(
      { gateKey: GATE_ID, cycle: 1 },
      gateSnapshot(
        {
          gateBudgets: [
            gateBudget({
              stepId: GATE_ID,
              stepKey: `cr/${GATE_ID}`,
              maxCycles: 1,
              exhaustedBudget: 'review',
              exhaustedResumeAt: 'revise',
            }),
          ],
        },
        1,
      ),
    );
    expect(screen.getByTestId('gate-cycle-decision').textContent).toBe('exhausted');
    expect(stage('reruns').className).toContain('bg-destructive/10');
    expect(within(stage('decision')).getByTestId('gate-decision-words').textContent).toContain(
      'exhausted after 1 cycle',
    );
  });

  it('renders a stage that did not happen as one muted line, keeping the numbering', () => {
    renderView({ gateKey: GATE_ID, cycle: 2 });
    expect(within(stage('answers')).getByTestId('gate-stage-empty').textContent).toBe(
      'No answer round this cycle',
    );
    expect(stage('answers').textContent).toContain('3');
    expect(stage('answers').dataset['outcome']).toBe('none');
    expect(within(stage('reruns')).getByTestId('gate-stage-empty').textContent).toBe(
      'No re-runs this cycle',
    );
    expect(screen.getByTestId('gate-cycle-decision').textContent).toBe('approved');
    expect(screen.getByTestId('gate-cycle-counts').textContent).toBe(
      '0 refused submits · 0 judged · 0 disputes',
    );
    expect(document.querySelector('[data-deciding]')).toBeNull();
  });

  it("each stage's first line opens its card; a panel member opens its own run", () => {
    const { onSelect, onSelectMember } = renderView();
    fireEvent.click(screen.getByTestId('gate-stage-doer-open'));
    expect(onSelect).toHaveBeenLastCalledWith(GATE_ID, PRODUCER);
    fireEvent.click(within(stage('validators')).getByTestId(`gate-reviewer-open-${L3}`));
    expect(onSelect).toHaveBeenLastCalledWith(GATE_ID, L3);
    fireEvent.click(screen.getByTestId('gate-stage-answers-open'));
    expect(onSelect).toHaveBeenLastCalledWith(GATE_ID, 'answer_review_questions');
    fireEvent.click(within(stage('reruns')).getByTestId(`gate-reviewer-open-${SECURITY}`));
    expect(onSelect).toHaveBeenLastCalledWith(GATE_ID, SECURITY);
    fireEvent.click(screen.getByTestId('gate-panel-consolidator'));
    expect(onSelect).toHaveBeenLastCalledWith(`${GATE_ID}--${L3}~consolidator`, L3);

    fireEvent.click(screen.getByRole('button', { name: 'panel member m2' }));
    expect(onSelectMember).toHaveBeenCalledWith(`${GATE_ID}--${L3}~member-${m2.id}`, {
      activityType: L3,
      phaseId: null,
      memberRecordId: m2.id,
    });
  });

  it('opens a refusal and a judge round in a dialog', () => {
    renderView();
    const [, last] = screen.getAllByTestId('gate-refusal-reason');
    if (last === undefined) throw new Error('no second refusal');
    fireEvent.click(last);
    expect(screen.getByTestId('gate-refusal-text').textContent).toBe(LAST_REJECTION);

    const [round] = screen.getAllByTestId('gate-judge-round-open');
    if (round === undefined) throw new Error('no judge round');
    fireEvent.click(round);
    const dialog = screen.getByTestId('gate-judge-round-dialog');
    // The call names its obligation by title; an unlabelled one-sentence rule is its own title,
    // so there is no body to fold.
    const [title] = within(dialog).getAllByTestId('judge-call-title');
    expect(title?.textContent).toBe('A harness adds no compose service');
    expect(within(dialog).queryAllByTestId('judge-call-body')).toHaveLength(0);
    expect(dialog.textContent).toContain(JUDGE_SENTENCE);
    expect(dialog.textContent).toContain(JUDGE_QUOTE);
    expect(dialog.textContent).toContain('judged by openrouter/deepseek-v4-flash');
  });

  it('shows a labelled rule’s title on the judge call and folds its body, as Markdown', () => {
    const snap = gateSnapshot();
    const ledger = {
      ...LEDGER,
      obligations: LEDGER.obligations.map((o) =>
        o.id === OBLIGATION
          ? {
              ...o,
              text: '**No compose service.** A harness ships in `harness-runtimes/`, never in compose.',
              title: 'No compose service',
            }
          : o,
      ),
    };
    renderView(CYCLE_ONE_PICK, {
      ...snap,
      crActivityRecords: snap.crActivityRecords.map((r) =>
        r.id === designOne.id
          ? { ...r, outputData: { ...r.outputData, obligationLedger: ledger } }
          : r,
      ),
    });
    const [round] = screen.getAllByTestId('gate-judge-round-open');
    if (round === undefined) throw new Error('no judge round');
    fireEvent.click(round);
    const dialog = screen.getByTestId('gate-judge-round-dialog');
    const [title] = within(dialog).getAllByTestId('judge-call-title');
    expect(title?.textContent).toBe('No compose service');
    const [body] = within(dialog).getAllByTestId('judge-call-body');
    if (body === undefined) throw new Error('no body');
    expect(body.hasAttribute('open')).toBe(false);
    expect(body.textContent).toContain('A harness ships in harness-runtimes/, never in compose.');
    expect(body.textContent).not.toContain('`');
    expect(body.querySelector('code')?.textContent).toBe('harness-runtimes/');
  });

  it('picks the cycle and the next cycle from the decision; hides the gate picker for one gate', () => {
    const { onPick } = renderView();
    expect(screen.queryByTestId('gate-cycle-gate-picker')).toBeNull();
    const cycles = screen.getByRole('radiogroup', { name: 'Cycle' });
    fireEvent.click(within(cycles).getByRole('radio', { name: 'cycle 2' }));
    expect(onPick).toHaveBeenLastCalledWith({ gateKey: GATE_ID, cycle: 2 });
    onPick.mockClear();
    fireEvent.click(screen.getByTestId('gate-stage-decision-next'));
    expect(onPick).toHaveBeenLastCalledWith({ gateKey: GATE_ID, cycle: 2 });
  });

  it('picks the gate when several ran, a phase gate at its own latest cycle', () => {
    const codeGate = gateStep({
      id: 'step-code-gate',
      config: {
        producerActivityType: 'developer',
        validatorActivityTypes: ['code_review_l2'],
        maxCycles: 2,
        approvalPolicy: 'all',
        onBlock: 'notify_human',
      },
    });
    const snap = gateSnapshot({
      phaseWorkflowDefinition: definition([codeGate]),
      phases: [
        {
          phase: phase({ id: 'ph1', phaseNumber: 1 }),
          activityRecords: [
            record({
              id: 'rec-code-review',
              phaseId: 'ph1',
              activityType: 'code_review_l2',
              inputData: { parameters: { cycle: 1 } },
            }),
          ],
        },
      ],
    });
    const { onPick } = renderView(null, snap);
    // No pick: the gate that ran last.
    expect(screen.getByTestId('gate-cycle-title').textContent).toBe(
      'Phase 1 · developer gate · attempt 1 · reviews 1/2 · local check failures 0/5',
    );
    // One cycle: no cycle picker.
    expect(screen.queryByRole('radiogroup', { name: 'Cycle' })).toBeNull();
    const gates = screen.getByRole('radiogroup', { name: 'Gate' });
    fireEvent.click(within(gates).getByRole('radio', { name: 'Design gate' }));
    expect(onPick).toHaveBeenLastCalledWith({ gateKey: GATE_ID, cycle: 2 });
    expect(within(gates).getAllByRole('radio')).toHaveLength(2);
    expect(within(gates).getByRole('radio', { name: 'Phase 1 · developer gate' })).toBeTruthy();
  });
});

describe('GateCycleView — a review and its fix', () => {
  it('says the reviewer fixed it and a fresh review follows, never that it went back', () => {
    const { onPick } = renderView({ gateKey: GATE_NODE, cycle: 1 }, codeFixSnapshot());
    expect(screen.getByTestId('gate-cycle-decision').textContent).toBe('corrected by the reviewer');
    expect(
      within(stage('validators'))
        .getAllByTestId('gate-reviewer-verdict')
        .map((p) => p.textContent),
    ).toEqual(['approved', 'corrected by the reviewer']);
    const next = within(stage('decision')).getByTestId('gate-stage-decision-next');
    expect(next.textContent).toContain('fixed by the reviewer → cycle 2');
    expect(within(stage('decision')).getByTestId('gate-decision-words').textContent).toBe(
      'the reviewer fixed it, a fresh review follows',
    );
    expect(screen.getByTestId('gate-spine').textContent).not.toContain('revise');
    fireEvent.click(next);
    expect(onPick).toHaveBeenCalledWith({ gateKey: GATE_NODE, cycle: 2 });
  });

  it('a handoff reads as before', () => {
    renderView({ gateKey: GATE_NODE, cycle: 1 }, handoffSnapshot());
    expect(screen.getByTestId('gate-cycle-decision').textContent).toBe('revise');
    expect(within(stage('decision')).getByTestId('gate-stage-decision-next').textContent).toContain(
      'revise → cycle 2',
    );
  });
});
