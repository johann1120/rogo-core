// The round's failed list on the gate cycle model (obligation-list-review-and-scoped-revision
// 2.2): read from the next doer's revise record, else from the rejecting reviewers' own stamps;
// nothing at all on records from before it.

import { describe, expect, it } from 'vitest';

import { phase, record } from '../../../shared/lib/__fixtures__/snapshot';
import type { CrSnapshot } from '../../lib/snapshotTypes';
import {
  designTwoHanded,
  failedSnapshot,
  l3Entry,
  personEntry,
  ROUND_ONE,
  securityEntry,
  siblingSnapshot,
  stamped,
  upstreamEntry,
  verifierEntry,
} from './__fixtures__/failedList';
import {
  CYCLE_ONE,
  designOne,
  designTwo,
  gateSnapshot,
  l3One,
  OBLIGATION,
  securityOne,
} from './__fixtures__/gateCycle';
import {
  deriveGateCycle,
  failedListIn,
  gatesWithCycles,
  roundFailedListFor,
} from './gateCycleModel';

function failedListAt(snap: CrSnapshot, cycle: number) {
  const gate = gatesWithCycles(snap)[0];
  if (gate === undefined) throw new Error('no gate');
  return deriveGateCycle(snap, gate, cycle)?.failedList;
}

describe('the failed list of a gate cycle', () => {
  it('reads the exact augmented plan scope from the revise output before the original review list', () => {
    const plan = {
      source: 'plan',
      phaseId: 'P1',
      stepId: 'S2',
      deliveryRecordId: 'developer-base',
      reason: 'The payment step remains blocked.',
      files: ['src/payment.ts'],
    } as const;
    const snap = failedSnapshot();
    snap.crActivityRecords = snap.crActivityRecords.map((record) =>
      record.id === designTwoHanded.id
        ? {
            ...record,
            outputData: { ...record.outputData, reviseFailedList: [...ROUND_ONE, plan] },
          }
        : record,
    );
    expect(failedListAt(snap, 1)?.entries).toEqual([...ROUND_ONE, plan]);
    expect(designTwoHanded.inputData?.['failedList']).toEqual(ROUND_ONE);
    expect(failedListIn({ failedList: [{ ...plan, deliveryRecordId: 7 }] })).toEqual([]);
  });

  it("reads the round's whole list off the revise record of the next cycle", () => {
    expect(failedListAt(failedSnapshot(), 1)).toEqual({
      from: 'revise_record',
      entries: ROUND_ONE,
    });
  });

  it('falls back to the rejecting reviewers’ stamps before the revise record exists', () => {
    // The standing verdicts only: the security re-run's, never the first verdict it superseded.
    const snap = gateSnapshot({
      crActivityRecords: stamped(CYCLE_ONE).map((r) =>
        r.id === securityOne.id
          ? { ...r, outputData: { ...r.outputData, failedList: [personEntry] } }
          : r,
      ),
    });
    expect(failedListAt(snap, 1)).toEqual({
      from: 'reviewers',
      entries: [l3Entry, securityEntry, upstreamEntry],
    });
  });

  it('falls back to the stamps when the revise record carries none', () => {
    const snap = gateSnapshot({ crActivityRecords: [...stamped(CYCLE_ONE), designTwo] });
    expect(failedListAt(snap, 1)?.from).toBe('reviewers');
  });

  it('is null on records from before the failed list', () => {
    expect(failedListAt(gateSnapshot(), 1)).toBeNull();
    expect(failedListAt(gateSnapshot(), 2)).toBeNull();
    // Cycle 2 approved: no reviewer stamped a list and no cycle 3 exists.
    expect(failedListAt(failedSnapshot(), 2)).toBeNull();
  });

  it('is an empty list when every standing reviewer stamped `[]` (approved)', () => {
    const snap = gateSnapshot({
      crActivityRecords: CYCLE_ONE.map((r) =>
        r.id === l3One.id ? { ...r, outputData: { ...r.outputData, failedList: [] } } : r,
      ),
    });
    expect(failedListAt(snap, 1)).toEqual({ from: 'reviewers', entries: [] });
  });
});

describe('failedListIn — parsed entry by entry', () => {
  it('is null when nothing is stored, and a list otherwise', () => {
    expect(failedListIn(null)).toBeNull();
    expect(failedListIn({})).toBeNull();
    expect(failedListIn({ failedList: 'oops' })).toBeNull();
    expect(failedListIn({ failedList: [] })).toEqual([]);
  });

  // The shared schema (`failedEntrySchema`, `@rogo/api-schemas`) decides what reads: an entry
  // the api's writer writes has every field, a nullable one null — one that left one out, or
  // stored a field in another type, does not read and is dropped.
  it('drops an entry that does not read, an entry missing a field included', () => {
    const complete = {
      source: 'reviewer',
      reviewer: 'code_review_l2',
      producer: 'developer@phase-2',
      obligationId: 'rule.logger-only#1',
      ledgerDigest: null,
      deliveryRecordId: null,
      reason: 'console.log on line 3.',
      toHold: null,
      anchor: null,
      findingId: null,
    } as const;
    expect(
      failedListIn({
        failedList: [
          { source: 'reviewer', reviewer: 'design_review_l2' },
          { source: 'robot', text: 'no such source' },
          'not an entry',
          { source: 'verifier', reviewer: 'local_verification', output: 'FAIL', files: 'x' },
          { source: 'person', reviewer: 'design_review_l2', comment: 'Sent back.' },
          {
            source: 'reviewer',
            reviewer: 'code_review_l2',
            producer: 'developer@phase-2',
            obligationId: 'rule.logger-only#1',
            reason: 'console.log on line 3.',
          },
          complete,
        ],
      }),
    ).toEqual([complete]);
  });

  it('keeps what the view shows of an entry, a field it does not show left out', () => {
    expect(
      failedListIn({ failedList: [{ ...personEntry, file: 'src/a.ts', target: 'file src/a.ts' }] }),
    ).toEqual([personEntry]);
  });

  it('keeps every entry as stored, the verifier’s files included', () => {
    expect(failedListIn({ failedList: [verifierEntry] })).toEqual([verifierEntry]);
  });
});

describe('roundFailedListFor — the round that judged a doer record', () => {
  const snap = failedSnapshot();

  it("hands the first design its round's list (the unstamped first run is cycle 1's)", () => {
    expect(roundFailedListFor(designOne, snap)?.entries).toEqual(ROUND_ONE);
  });

  it('is null for the revised design, whose round rejected nothing, and for a non-doer', () => {
    expect(roundFailedListFor(designTwoHanded, snap)).toBeNull();
    expect(roundFailedListFor(l3One, snap)).toBeNull();
  });

  it('is null on records from before the failed list', () => {
    expect(roundFailedListFor(designOne, gateSnapshot())).toBeNull();
  });
});

// A ledger of one obligation, stamped with a title unless `title` is undefined.
function ledgerOf(id: string, text: string, title?: string) {
  return {
    digest: 'feedfacefeedface',
    obligations: [
      {
        id,
        documentId: id.split('#')[0],
        n: Number(id.split('#')[1]),
        text,
        ...(title !== undefined && { title }),
        level: 'must',
        evidence: 'quote_line',
        digest: 'cccccccc',
      },
    ],
  };
}

function titlesAt(snap: CrSnapshot, cycle: number): ReadonlyMap<string, string> {
  const gate = gatesWithCycles(snap)[0];
  if (gate === undefined) throw new Error('no gate');
  const model = deriveGateCycle(snap, gate, cycle);
  if (model === null) throw new Error('no model');
  return model.obligationTitles;
}

const LOGGER = 'rule.logger-only#1';

// The failed list with a dispute on phase 2's developer, and the records whose ledgers say what
// its obligations are: the release plan, and a developer in each of two phases.
function upstreamSnapshot(): CrSnapshot {
  const developerEntry = {
    ...upstreamEntry,
    reviewer: 'code_review_l2',
    producer: 'developer@phase-2',
    obligationId: LOGGER,
  };
  const snap = failedSnapshot();
  const developer = (n: number, title: string) =>
    record({
      id: `rec-developer-${String(n)}`,
      phaseId: `ph${String(n)}`,
      activityType: 'developer',
      outputData: { obligationLedger: ledgerOf(LOGGER, 'Log through the logger.', title) },
    });
  return {
    ...snap,
    crActivityRecords: [
      ...snap.crActivityRecords.map((r) =>
        r.id === designTwoHanded.id
          ? { ...r, inputData: { ...r.inputData, failedList: [...ROUND_ONE, developerEntry] } }
          : r,
      ),
      record({
        id: 'rec-plan-1',
        activityType: 'release_planner',
        outputData: {
          obligationLedger: ledgerOf(
            'plan.migration#1',
            '**The plan names its migration.** Each stored-shape change names its migration.',
          ),
        },
      }),
    ],
    phases: [1, 2].map((n) => ({
      phase: phase({ id: `ph${String(n)}`, phaseNumber: n }),
      activityRecords: [developer(n, `Phase ${String(n)} logs through the logger`)],
    })),
  };
}

describe('the obligation titles of a cycle’s failed list', () => {
  it('titles a dispute from the doer’s ledger, and leaves one no record lists untitled', () => {
    const titles = titlesAt(failedSnapshot(), 1);
    // The fixture's ledger carries no stamped title: it is split from the text.
    expect(titles.get(OBLIGATION)).toBe('A harness adds no compose service');
    expect(titles.has('plan.migration#1')).toBe(false);
  });

  it('reads another producer’s ledger, a phase-scoped key from that phase', () => {
    const titles = titlesAt(upstreamSnapshot(), 1);
    expect(titles.get('plan.migration#1')).toBe('The plan names its migration');
    expect(titles.get(LOGGER)).toBe('Phase 2 logs through the logger');
    expect(titles.get(OBLIGATION)).toBe('A harness adds no compose service');
  });

  it('takes the wording of the exact delivery a dispute names', () => {
    const snap = failedSnapshot();
    const delivery = record({
      id: 'rec-design-delivered',
      activityType: 'design_triage',
      outputData: {
        obligationLedger: ledgerOf(OBLIGATION, 'No compose service, ever.', 'No compose service'),
      },
    });
    const pointed = { ...securityEntry, deliveryRecordId: delivery.id };
    const titles = titlesAt(
      {
        ...snap,
        crActivityRecords: [
          ...snap.crActivityRecords.map((r) =>
            r.id === designTwoHanded.id
              ? { ...r, inputData: { ...r.inputData, failedList: [pointed] } }
              : r,
          ),
          delivery,
        ],
      },
      1,
    );
    expect(titles.get(OBLIGATION)).toBe('No compose service');
  });
});

it.each([false, true])('joins by origin, not text or obligation (%s)', (revised) => {
  const shown = failedListAt(siblingSnapshot(revised), 1)?.entries.flatMap((entry) =>
    entry.source === 'reviewer' && entry.history ? [entry.history] : [],
  );
  expect(shown).toMatchObject([
    { findingId: 'a', status: 'closed' },
    { findingId: 'b', owner: 'person' },
  ]);
});
