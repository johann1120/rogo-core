// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActivityRecordRow } from '../../lib/snapshotTypes';
import {
  COST,
  L3,
  LENS_GATE_RECORDS,
  LENSES,
  lensGateSnapshot,
  OPS,
  PRODUCER,
  SECURITY,
} from './__fixtures__/lensCycles';
import { CyclePicker, cycleOptions, leftOutCycles } from './CyclePicker';
import { fixingReview, independentApproval } from './review/__fixtures__/developerReviewAndFix';
import { stepHeadline } from './stepHeadline';

function record(over: Partial<ActivityRecordRow> & { id: string }): ActivityRecordRow {
  return {
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'design_review_l3',
    agentId: null,
    status: 'completed',
    attemptNumber: 1,
    inputData: null,
    outputData: null,
    errorMessage: null,
    startedAt: '2026-09-11T10:00:00.000Z',
    completedAt: '2026-09-11T10:10:00.000Z',
    ...over,
  };
}

function atCycle(id: string, cycle: number): ActivityRecordRow {
  return record({ id, inputData: { parameters: { cycle } } });
}

// The chip labels of one reviewer of the lens-cycles gate.
function labelsOf(type: string): string[] {
  return cycleOptions(LENS_GATE_RECORDS.filter((r) => r.activityType === type)).map((o) => o.label);
}

describe('cycleOptions', () => {
  it('groups a gate step by the cycle its records name', () => {
    const options = cycleOptions([atCycle('a', 1), atCycle('b', 2)]);
    expect(options.map((o) => o.label)).toEqual(['cycle 1', 'cycle 2']);
    expect(options.map((o) => o.key)).toEqual([1, 2]);
  });

  it('keeps the LAST record of a cycle — a redo inside one cycle is the one that stood', () => {
    const options = cycleOptions([atCycle('first', 1), atCycle('redone', 1)]);
    expect(options).toHaveLength(1);
    expect(options[0]?.record.id).toBe('redone');
  });

  it('keeps every replaced run at its cycle, oldest first', () => {
    const a = atCycle('a', 1);
    const b = atCycle('b', 1);
    const c = atCycle('c', 2);
    const options = cycleOptions([a, b, c]);
    expect(options[0]?.record).toBe(b);
    expect(options[0]?.replaced).toEqual([a]);
    expect(options[1]?.replaced).toEqual([]);
    const d = atCycle('d', 1);
    expect(cycleOptions([a, b, c, d])[0]?.replaced).toEqual([a, b]);
  });

  it('numbers unstamped records by position, because no record may be dropped', () => {
    const options = cycleOptions([record({ id: 'a' }), record({ id: 'b' })]);
    expect(options.map((o) => o.label)).toEqual(['cycle 1', 'cycle 2']);
    expect(options.map((o) => o.record.id)).toEqual(['a', 'b']);
  });

  // CR-8's `solution_architect`: the producer's first run happens before the
  // gate loop, so nothing stamps a cycle on it. Skipping it left one option
  // and the picker hid — the first design as unreachable as before.
  it("keeps a gate producer's unstamped first run alongside its numbered redo", () => {
    const options = cycleOptions([record({ id: 'first' }), atCycle('redo', 2)]);
    expect(options.map((o) => o.label)).toEqual(['cycle 1', 'cycle 2']);
    expect(options.map((o) => o.record.id)).toEqual(['first', 'redo']);
  });

  // in-session-doer-validation 11.7, on a past CR's records (the questions round is gone, 5.3). A
  // reviewer that asked the doer questions ran again in the same cycle with the answers, and the
  // re-run names the record it supersedes. Folded into the
  // re-run's chip, the provisional verdict — the reviewer's own first word on that revision —
  // could not be opened: on CR-5 the lenses asked and re-ran, L3 did not, so exactly the lenses
  // lost their earlier runs.
  it("gives a provisional verdict its re-run superseded a chip of its own, before the re-run's", () => {
    const asking = atCycle('asking', 1);
    const rerun = record({
      id: 'rerun',
      inputData: { parameters: { cycle: 1, supersedesRecordId: 'asking' } },
    });
    const options = cycleOptions([asking, rerun, atCycle('next', 2)]);
    expect(options.map((o) => o.label)).toEqual(['cycle 1 · superseded', 'cycle 1', 'cycle 2']);
    expect(options.map((o) => o.record.id)).toEqual(['asking', 'rerun', 'next']);
    expect(options.map((o) => o.superseded)).toEqual([true, false, false]);
    expect(options.map((o) => o.replaced)).toEqual([[], [], []]);
    expect(options.map((o) => o.cycle)).toEqual([1, 1, 2]);
  });

  it('still folds a redo inside a cycle when nothing names what it supersedes', () => {
    const asking = atCycle('asking', 1);
    const rerun = record({
      id: 'rerun',
      inputData: { parameters: { cycle: 1, supersedesRecordId: 'asking' } },
    });
    const redone = atCycle('redone', 1);
    const options = cycleOptions([asking, rerun, redone]);
    expect(options.map((o) => o.label)).toEqual(['cycle 1 · superseded', 'cycle 1']);
    expect(options[1]?.record.id).toBe('redone');
    expect(options[1]?.replaced).toEqual([rerun]);
  });

  it('shows every cycle of every reviewer of a design gate as the workflow writes it', () => {
    expect(labelsOf(L3)).toEqual(['cycle 1', 'cycle 2', 'cycle 3']);
    expect(labelsOf(SECURITY)).toEqual([
      'cycle 1 · superseded',
      'cycle 1',
      'cycle 2 · superseded',
      'cycle 2',
      'cycle 3',
    ]);
    expect(labelsOf(OPS)).toEqual(['cycle 1 · superseded', 'cycle 1', 'cycle 2', 'cycle 3']);
    expect(labelsOf(COST)).toEqual(['cycle 2', 'cycle 3']);
    // The architect's first run is unstamped; its revise turns are cycles 2 and 3.
    expect(labelsOf(PRODUCER)).toEqual(['cycle 1', 'cycle 2', 'cycle 3']);
  });

  it('yields one option for a step that ran once', () => {
    expect(cycleOptions([record({ id: 'a' })])).toHaveLength(1);
  });

  it('yields nothing for a step that never ran', () => {
    expect(cycleOptions([])).toEqual([]);
  });
});

describe('leftOutCycles', () => {
  const snap = lensGateSnapshot();
  const leftOut = (type: string) =>
    leftOutCycles(type, snap.workflowDefinition.steps, snap.crActivityRecords);

  it('names the cycle a lens was not asked in, and why', () => {
    expect(leftOut(COST)).toEqual([{ cycle: 1, why: 'not needed — no new spend' }]);
  });

  it('is empty for a reviewer asked in every cycle, and for the producer', () => {
    for (const type of [L3, ...LENSES.filter((lens) => lens !== COST), PRODUCER]) {
      expect(leftOut(type)).toEqual([]);
    }
  });

  it('is empty for a step that is no gate validator, or a level the gate did not run', () => {
    expect(leftOut('design_triage')).toEqual([]);
    expect(leftOut('design_review_l1')).toEqual([]);
  });

  it('names a reviewer left out behind a failed check', () => {
    const steps = [
      {
        id: 'gate',
        stepIndex: 0,
        nextStepIndex: null,
        kind: 'gate_cycle' as const,
        activityType: null,
        config: {
          producerActivityType: 'developer',
          validatorActivityTypes: ['local_verification', 'code_review_l1'],
          maxCycles: 3,
          approvalPolicy: 'all' as const,
          onBlock: 'notify_human' as const,
        },
      },
    ];
    const records = [
      record({
        id: 'check-1',
        activityType: 'local_verification',
        status: 'failed',
        inputData: { parameters: { cycle: 1 } },
        outputData: { shape: 'system_result', decision: 'rejected' },
      }),
      record({
        id: 'check-2',
        activityType: 'local_verification',
        inputData: { parameters: { cycle: 2 } },
        outputData: { shape: 'system_result', decision: 'approved' },
      }),
      record({
        id: 'review-2',
        activityType: 'code_review_l1',
        inputData: { parameters: { cycle: 2 } },
      }),
    ];
    expect(leftOutCycles('code_review_l1', steps, records)).toEqual([
      { cycle: 1, why: 'not run — checks failed' },
    ]);
  });
});

describe('CyclePicker', () => {
  afterEach(cleanup);

  it('keeps titles timezone-free on the server, then adds start times and replaced runs', () => {
    const a = record({
      ...atCycle('a', 1),
      status: 'failed',
      startedAt: '2026-09-11T09:00:00.000Z',
    });
    const b = record({
      ...atCycle('b', 1),
      attemptNumber: 2,
      activityType: 'local_verification',
      outputData: { shape: 'system_result', decision: 'approved' },
    });
    const c = record({ ...atCycle('c', 2), startedAt: '2026-09-12T10:00:00.000Z' });
    const picker = (
      <CyclePicker options={cycleOptions([a, b, c])} selected={2} onSelect={vi.fn()} />
    );
    const server = document.createElement('div');
    server.innerHTML = renderToString(picker);
    const serverChips = server.querySelectorAll('[data-testid="cycle-chip"]');
    expect(Array.from(serverChips, (chip) => chip.getAttribute('title'))).toEqual([
      stepHeadline(b),
      stepHeadline(c),
    ]);
    for (const run of [a, b, c]) {
      expect(server.innerHTML).not.toContain(new Date(run.startedAt ?? '').toLocaleString());
    }

    render(picker);
    const chips = screen.getAllByTestId('cycle-chip');
    const first = chips[0]?.getAttribute('title');
    expect(first).toContain(stepHeadline(b));
    expect(first).toContain('replaced an earlier run: failed, attempt 1');
    for (const run of [a, b]) {
      expect(first).toContain(new Date(run.startedAt ?? '').toLocaleString());
    }
    expect(chips[1]?.getAttribute('title')).toContain(new Date(c.startedAt ?? '').toLocaleString());
  });

  it('keeps unstamped runs separate and handles missing start times', () => {
    const a = record({ id: 'a', startedAt: null });
    const b = record({ id: 'b', startedAt: null });
    const options = cycleOptions([a, b]);
    expect(options.map((option) => option.replaced)).toEqual([[], []]);
    render(<CyclePicker options={options} selected={2} onSelect={vi.fn()} />);
    expect(screen.getAllByTestId('cycle-chip').map((chip) => chip.getAttribute('title'))).toEqual([
      null,
      null,
    ]);
  });

  it('renders nothing when there is only one run to look at', () => {
    const { container } = render(
      <CyclePicker options={cycleOptions([record({ id: 'a' })])} selected={1} onSelect={vi.fn()} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('renders a chip per cycle and marks the one on screen', () => {
    render(
      <CyclePicker
        options={cycleOptions([atCycle('a', 1), atCycle('b', 2)])}
        selected={2}
        onSelect={vi.fn()}
      />,
    );
    const chips = screen.getAllByTestId('cycle-chip');
    expect(chips.map((c) => c.textContent)).toEqual(['cycle 1', 'cycle 2']);
    expect(chips[0]?.getAttribute('aria-current')).toBeNull();
    expect(chips[1]?.getAttribute('aria-current')).toBe('true');
  });

  it('reports the cycle that was clicked', () => {
    const onSelect = vi.fn();
    render(
      <CyclePicker
        options={cycleOptions([atCycle('a', 1), atCycle('b', 2)])}
        selected={2}
        onSelect={onSelect}
      />,
    );
    fireEvent.click(screen.getByText('cycle 1'));
    expect(onSelect).toHaveBeenCalledWith(1);
  });

  it('puts a left-out cycle in its place, as a chip that says why and opens nothing', () => {
    const onSelect = vi.fn();
    render(
      <CyclePicker
        options={cycleOptions([atCycle('b', 2), atCycle('c', 3)])}
        leftOut={[{ cycle: 1, why: 'not needed — no new spend' }]}
        selected={2}
        onSelect={onSelect}
      />,
    );
    const nav = screen.getByTestId('cycle-picker');
    expect(Array.from(nav.children, (chip) => chip.textContent)).toEqual([
      'cycle 1: not needed',
      'cycle 2',
      'cycle 3',
    ]);
    const leftOut = screen.getByTestId('cycle-chip-left-out');
    expect(leftOut.tagName).toBe('SPAN');
    expect(leftOut.getAttribute('title')).toBe('not needed — no new spend');
    fireEvent.click(leftOut);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('shows the picker for one run beside a cycle the gate left it out of', () => {
    render(
      <CyclePicker
        options={cycleOptions([atCycle('b', 2)])}
        leftOut={[{ cycle: 1, why: 'not needed — no new spend' }]}
        selected={1}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getAllByTestId('cycle-chip').map((c) => c.textContent)).toEqual(['cycle 2']);
    expect(screen.getByTestId('cycle-chip-left-out').textContent).toBe('cycle 1: not needed');
  });

  it('renders nothing for a step with no run, whatever was left out', () => {
    const { container } = render(
      <CyclePicker
        options={[]}
        leftOut={[
          { cycle: 1, why: 'not needed — no new spend' },
          { cycle: 2, why: 'not needed — no new spend' },
        ]}
        selected={null}
        onSelect={vi.fn()}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("titles a superseded verdict's chip with what replaced it", () => {
    const options = cycleOptions([
      atCycle('asking', 1),
      record({
        id: 'rerun',
        inputData: { parameters: { cycle: 1, supersedesRecordId: 'asking' } },
      }),
    ]);
    render(<CyclePicker options={options} selected={2} onSelect={vi.fn()} />);
    const [superseded, rerun] = screen.getAllByTestId('cycle-chip');
    expect(superseded?.textContent).toBe('cycle 1 · superseded');
    expect(superseded?.getAttribute('title')).toContain('superseded by a later run of its cycle');
    expect(rerun?.getAttribute('title') ?? '').not.toContain('superseded');
  });
});

describe('CyclePicker — a review and its fix', () => {
  afterEach(cleanup);

  it('names what each cycle’s review did on its chip', () => {
    const options = cycleOptions([fixingReview(), independentApproval()]);
    render(<CyclePicker options={options} selected={2} onSelect={vi.fn()} />);
    const titles = screen
      .getAllByRole('button')
      .map((b) => b.getAttribute('title')?.split('\n').at(0));
    expect(titles).toEqual(['Corrected by the reviewer', 'approved, 0 findings']);
  });
});
