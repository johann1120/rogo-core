// @vitest-environment jsdom
// Characterization (_plans/activity-view-rework/implementation-plan.md 0.2): the cycle picker as
// the activity data model left it, read from the run tree — one chip per STORED round of the
// workflow step in the current run. A redo's round back at gate cycle 1 is a chip of its own; a
// retry inside one round shares its round's chip; a restarted run's rounds are no chips. Kept
// green through the rework: only how a round is reached may change.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { runTreeReader } from '../../lib/runTree';
import type { CrSnapshot } from '../../lib/snapshotTypes';
import { DESIGN_REVIEW } from './__fixtures__/designGateRuns';
import { withoutRunTree } from './__fixtures__/finalReviewRuns';
import {
  asking,
  failedTry,
  REVIEW,
  redone,
  redoRound,
  rerun,
  restarted,
  retried,
  retry,
  round1,
  round2,
  supersededInRound,
  twoRounds,
} from './__fixtures__/stepCardRounds';
import { CyclePicker, cycleOptions } from './CyclePicker';

// The review step's options, read the way the card reads them.
function optionsOf(snap: CrSnapshot) {
  const step = runTreeReader(snap).step(DESIGN_REVIEW, null);
  const records = step.records.filter((r) => r.activityType === REVIEW);
  return cycleOptions(records, step);
}

describe('cycleOptions — one chip per stored round (characterization)', () => {
  it('two rounds: a chip each, labelled by the round’s gate cycle', () => {
    const options = optionsOf(twoRounds());
    expect(options.map((o) => o.label)).toEqual(['cycle 1', 'cycle 2']);
    expect(options.map((o) => o.record.id)).toEqual([round1.id, round2.id]);
  });

  it('a redo’s round back at gate cycle 1 is a chip of its own, not merged with round 1', () => {
    const options = optionsOf(redone());
    expect(options.map((o) => o.label)).toEqual(['cycle 1', 'cycle 2', 'cycle 1']);
    expect(options.map((o) => o.record.id)).toEqual([round1.id, round2.id, redoRound.id]);
    expect(options.map((o) => o.replaced)).toEqual([[], [], []]);
    expect(options.map((o) => o.key)).toEqual([1, 2, 3]);
  });

  it('without the run tree the same records fold by told cycle: the redo replaces round 1', () => {
    const options = optionsOf(withoutRunTree(redone()));
    expect(options.map((o) => o.label)).toEqual(['cycle 1', 'cycle 2']);
    expect(options[0]?.record.id).toBe(redoRound.id);
    expect(options[0]?.replaced.map((r) => r.id)).toEqual([round1.id]);
  });

  it('a retry inside one stored round shares its chip, the failed try kept as replaced', () => {
    const options = optionsOf(retried());
    expect(options.map((o) => o.label)).toEqual(['cycle 1', 'cycle 2']);
    expect(options[1]?.record.id).toBe(retry.id);
    expect(options[1]?.replaced.map((r) => r.id)).toEqual([failedTry.id]);
  });

  it('a superseded provisional verdict in a stored round keeps a chip of its own', () => {
    const options = optionsOf(supersededInRound());
    expect(options.map((o) => o.label)).toEqual(['cycle 1 · superseded', 'cycle 1', 'cycle 2']);
    expect(options.map((o) => o.record.id)).toEqual([asking.id, rerun.id, round2.id]);
    expect(options.map((o) => o.superseded)).toEqual([true, false, false]);
  });

  it('a restarted run’s rounds are no chips: only the current run’s', () => {
    const options = optionsOf(restarted());
    expect(options.map((o) => o.label)).toEqual(['cycle 1', 'cycle 2']);
    expect(options.map((o) => o.record.id)).toEqual([round1.id, round2.id]);
  });

  it('the round’s stored gate cycle names the chip over the cycle the record was told', () => {
    const told = { ...round2, inputData: { parameters: { cycle: 5 }, stepKey: 's1/cycle-5' } };
    const snap = twoRounds({ crActivityRecords: [round1, told] });
    expect(optionsOf(snap).map((o) => o.label)).toEqual(['cycle 1', 'cycle 2']);
  });
});

describe('CyclePicker — rendering stored rounds (characterization)', () => {
  afterEach(cleanup);

  it('renders the redo’s round as a third chip and reports its own key', () => {
    const onSelect = vi.fn();
    render(<CyclePicker options={optionsOf(redone())} selected={3} onSelect={onSelect} />);
    const chips = screen.getAllByTestId('cycle-chip');
    expect(chips.map((c) => c.textContent)).toEqual(['cycle 1', 'cycle 2', 'cycle 1']);
    expect(chips.map((c) => c.getAttribute('aria-current'))).toEqual([null, null, 'true']);
    const [first] = chips;
    if (first === undefined) throw new Error('no chip');
    fireEvent.click(first);
    expect(onSelect).toHaveBeenCalledWith(1);
  });

  it('titles a retried round’s chip with the run it replaced', () => {
    render(<CyclePicker options={optionsOf(retried())} selected={2} onSelect={vi.fn()} />);
    const title = screen.getAllByTestId('cycle-chip')[1]?.getAttribute('title') ?? '';
    expect(title).toContain('replaced an earlier run: failed, attempt 1');
  });
});
