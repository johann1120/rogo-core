// @vitest-environment jsdom
// A revise's carried judge calls on the CR page (obligation-list-review-and-scoped-revision 3.3):
// a revise's validation record starts from its base's calls, each marked `carriedFrom` — made in
// that record's run. Every view of the judge shows them marked as carried from that record and
// never as one of this run's rounds or counts: the record's reader, the "Checks before it
// delivered" timeline, the gate cycle's doer stage and header, the obligation ledger's judge cell.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ActivityRecordRow, CrSnapshot } from '../../lib/snapshotTypes';
import { deliveredValidationOf, validationRecordOf } from '../../lib/validationRecord';
import {
  checkedDoerRecord,
  DELIVERED_VALIDATION,
  VALIDATION_RECORD,
} from './__fixtures__/doerChecks';
import {
  GATE_ID,
  VALIDATION_RECORD as GATE_VALIDATION_RECORD,
  gateSnapshot,
  OBLIGATION,
} from './__fixtures__/gateCycle';
import { GateCycleView } from './GateCycleView';
import { deriveGateCycle, type GateCycleModel, gatesWithCycles } from './gateCycleModel';
import { ObligationLedger } from './ObligationLedger';
import { doerOf } from './obligationLedgerModel';
import { ValidationTimeline } from './ValidationTimeline';
import { validationTimelineOf } from './validationTimelineModel';

afterEach(cleanup);

const BASE = 'rec-design-0';

type Row = Record<string, unknown>;

// Round 1's calls (and replies) marked as carried from the base; round 1 itself is the base's.
function carriedRecord<T extends { judge: { rounds: Row[]; results: Row[]; replies: Row[] } }>(
  record: T,
): T {
  const carry = (entry: Row): Row =>
    entry['round'] === 1 ? { ...entry, carriedFrom: BASE } : entry;
  return {
    ...record,
    judge: {
      rounds: record.judge.rounds.filter((round) => round['round'] !== 1),
      results: record.judge.results.map((entry) => carry(entry)),
      replies: record.judge.replies.map((entry) => carry(entry)),
    },
  };
}

// The doer-checks run as a revise wrote it: round 1 (`#1` contradicts, `#2` unsupported with the
// doer's reply) was the base's; round 2 (`#1` supports) is this run's own.
function revisedDoer(): ActivityRecordRow {
  const answers = DELIVERED_VALIDATION.judge.answers.map((answer) =>
    answer.round === 1 ? { ...answer, carriedFrom: BASE } : answer,
  );
  return checkedDoerRecord({
    outputData: {
      ...checkedDoerRecord().outputData,
      validationRecord: carriedRecord(VALIDATION_RECORD as never),
      validation: {
        ...DELIVERED_VALIDATION,
        judge: { rounds: 1, calls: 1, answers },
      },
    },
  });
}

describe('the record reader keeps the mark', () => {
  it('on every judged entry, reply and delivered judgement', () => {
    const record = validationRecordOf(revisedDoer());
    expect(record?.judge.results.map((entry) => [entry.round, entry.carriedFrom])).toEqual([
      [1, BASE],
      [1, BASE],
      [2, undefined],
    ]);
    expect(record?.judge.replies.map((reply) => reply.carriedFrom)).toEqual(
      record?.judge.replies.map(() => BASE),
    );
    expect(
      deliveredValidationOf(revisedDoer())?.judge?.answers.map((answer) => answer.carriedFrom),
    ).toEqual([undefined, BASE]);
  });
});

describe('Checks before it delivered, on a revise', () => {
  it('opens with the carried calls, never a round of this run, and counts them apart', () => {
    const model = validationTimelineOf(revisedDoer());
    expect(model?.entries.map((entry) => entry.kind)).toEqual([
      'judge_carried',
      'refused',
      'refused',
      'ready_check',
      'judge_round',
      'accepted',
    ]);
    const carried = model?.entries[0];
    if (carried?.kind !== 'judge_carried') throw new Error('no carried entry');
    expect(carried.from).toBe(BASE);
    expect(carried.calls.map((call) => [call.entry.obligationId, call.aftermath])).toEqual([
      // Fixed by this run: its round 2 supports the new answer.
      ['check.harness-change#1', 'fixed'],
      ['check.harness-change#2', 'replied'],
    ]);
    const round = model?.entries.find((entry) => entry.kind === 'judge_round');
    if (round?.kind !== 'judge_round') throw new Error('no round');
    expect(round.calls.map((call) => call.entry.obligationId)).toEqual(['check.harness-change#1']);
    expect(model?.counts).toEqual({
      refused: 2,
      changed: 1,
      judged: 0,
      fixed: 0,
      replied: 0,
      carried: 2,
    });
  });

  it('shows the carried calls marked as carried from their record', () => {
    render(<ValidationTimeline record={revisedDoer()} />);
    expect(screen.getByTestId('validation-timeline-counts').textContent).toBe(
      '2 refused · 1 changed · 0 judged · 2 carried',
    );
    const line = screen.getByTestId('validation-judge-carried');
    expect(within(line).getByTestId('judge-carried-from').textContent).toBe(`carried from ${BASE}`);
    expect(line.textContent).toContain('2 answers keep their judgement');
    const entry = screen
      .getAllByTestId('validation-entry')
      .find((e) => e.dataset['kind'] === 'judge_carried');
    if (entry === undefined) throw new Error('no carried entry');
    fireEvent.click(within(entry).getByRole('button', { name: '› round' }));
    const dialog = within(entry).getByTestId('validation-round-dialog');
    expect(within(dialog).getAllByTestId('judge-carried-from')).toHaveLength(2);
  });

  it('a run that carried nothing shows no carried entry and no carried count', () => {
    render(<ValidationTimeline record={checkedDoerRecord()} />);
    expect(screen.queryByTestId('validation-judge-carried')).toBeNull();
    expect(screen.getByTestId('validation-timeline-counts').textContent).toBe(
      '2 refused · 1 changed · 2 judged, 1 fixed, 1 answered',
    );
  });
});

describe('the obligation ledger’s judge cell', () => {
  it('marks a delivered call and an earlier call the revise carried', () => {
    const doer = doerOf(revisedDoer());
    if (doer === null) throw new Error('fixture is a doer');
    render(<ObligationLedger doer={doer} reviewers={[]} />);
    const rowFor = (id: string): HTMLElement => {
      const row = screen
        .getAllByTestId('obligation-row')
        .find((r) => r.dataset['obligationId'] === id);
      if (row === undefined) throw new Error(`no row ${id}`);
      return row;
    };
    const kept = within(rowFor('check.harness-change#2')).getByTestId('obligation-judge');
    expect(within(kept).getByTestId('obligation-judge-call').textContent).toBe('unsupported');
    expect(within(kept).getByTestId('judge-carried-from').textContent).toBe(`carried from ${BASE}`);
    const fixed = within(rowFor('check.harness-change#1'));
    expect(
      within(fixed.getByTestId('obligation-judge')).queryByTestId('judge-carried-from'),
    ).toBeNull();
    expect(fixed.getByTestId('obligation-judge-earlier').textContent).toBe(
      `carried from ${BASE}: contradicts on an earlier answer`,
    );
  });
});

// The gate cycle fixture's doer as a revise: round 1 carried.
function revisedGateSnapshot(): CrSnapshot {
  const snap = gateSnapshot();
  return {
    ...snap,
    crActivityRecords: snap.crActivityRecords.map((record) =>
      record.id === 'rec-design-1'
        ? {
            ...record,
            outputData: {
              ...record.outputData,
              validationRecord: carriedRecord(GATE_VALIDATION_RECORD as never),
            },
          }
        : record,
    ),
  };
}

function cycleOne(snap: CrSnapshot): GateCycleModel {
  const gate = gatesWithCycles(snap)[0];
  if (gate === undefined) throw new Error('no gate');
  const model = deriveGateCycle(snap, gate, 1);
  if (model === null) throw new Error('no model');
  return model;
}

describe('the gate cycle on a revise', () => {
  it('keeps the carried calls off the doer’s rounds and counts them apart', () => {
    const model = cycleOne(revisedGateSnapshot());
    expect(model.doer.judgeRounds.map((round) => [round.round, round.results.length])).toEqual([
      [2, 1],
    ]);
    expect(
      model.doer.judgeCarried.map((carried) => [
        carried.from,
        carried.results.map((call) => [call.obligationId, call.carriedFrom, call.resolution]),
      ]),
    ).toEqual([
      [
        BASE,
        [
          [OBLIGATION, BASE, 'fixed'],
          ['std.naming#1', BASE, null],
        ],
      ],
    ]);
    // Each carried call names its obligation as the doer's ledger states it: title and body.
    expect(
      model.doer.judgeCarried.flatMap((carried) =>
        carried.results.map((call) => [call.obligationId, call.title, call.body]),
      ),
    ).toEqual([
      [OBLIGATION, 'A harness adds no compose service', 'A harness adds no compose service.'],
      ['std.naming#1', 'Files are kebab-case', 'Files are kebab-case.'],
    ]);
    expect(model.counts).toMatchObject({ judged: 1, fixed: 0, answered: 0, carried: 2 });
    // The same cycle without the mark: nothing carried.
    const plain = cycleOne(gateSnapshot());
    expect(plain.doer.judgeCarried).toEqual([]);
    expect(plain.counts.carried).toBe(0);
  });

  it('shows them on the doer stage as carried from their record, and in the header', () => {
    const snap = revisedGateSnapshot();
    render(
      <GateCycleView
        snapshot={snap}
        gates={gatesWithCycles(snap)}
        agents={[]}
        pick={{ gateKey: GATE_ID, cycle: 1 }}
        onPick={vi.fn()}
        onSelect={vi.fn()}
        onSelectMember={vi.fn()}
      />,
    );
    expect(screen.getByTestId('gate-count-judged').textContent).toBe('1 judged, 2 carried');
    const line = screen.getByTestId('gate-doer-judge-carried');
    expect(within(line).getByTestId('judge-carried-from').textContent).toBe(`carried from ${BASE}`);
    expect(line.textContent).toContain('2 calls kept, not judged again');
    expect(screen.getAllByTestId('gate-doer-judge-round')).toHaveLength(1);
    fireEvent.click(within(line).getByTestId('gate-judge-carried-open'));
    const dialog = screen.getByTestId('gate-judge-carried-dialog');
    expect(within(dialog).getAllByTestId('judge-carried-from')).toHaveLength(2);
    expect(
      within(dialog)
        .getAllByTestId('judge-call-title')
        .map((t) => t.textContent),
    ).toEqual(['A harness adds no compose service', 'Files are kebab-case']);
  });
});
