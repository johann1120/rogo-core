// The api's readers of a level record's parts read a record the same in either layout (plan-review-
// on-the-shared-doer-reviewer-base 2.6): every real record captured from the copy of prod
// (`behaviour-baseline/doer-reviewer/records/`), as it was stored (the flat legacy layout) and moved
// into the delivery layout (`deliveryLayoutOf`, the reader's one legacy module), through each api
// reader that moved onto the delivery reader:
//
// - the review protocol, the failed list, convergence and the code reviews over the whole CR in
//   the delivery layout answer exactly what `pinned/` holds for the stored records (the same pinned
//   files `stored-review-records-baseline.spec.ts` and `code-review-stored-legacy.spec.ts` check);
// - every per-record reader gives the same answer for the record in both layouts;
// - a prior output reads the same whichever layout was stored (`unwrapPriorOutput`) — key for key
//   here, since a captured row's key order is Postgres's (jsonb), not its contract's; the byte-for-
//   byte order of a record its contract wrote is the behaviour baseline's prompts.

import {
  type DeliveryExtension,
  deliveryExtensionOf,
  deliveryLayoutOf,
  isDeliveryLayout,
} from '@rogo/api-schemas';
import { beforeAll, describe, expect, it } from 'vitest';

import { designReviewTargets } from '../../../src/change-requests/core/activities/design-review/targets.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { recordReviewAsks } from '../../../src/change-requests/core/decide/gate-ledger/review-asks.js';
import { designRevisions } from '../../../src/change-requests/core/design-review/review-state.js';
import { passedDownOf } from '../../../src/change-requests/core/doer-reviewer/passed-down.js';
import {
  integrationDecisionOf,
  reviewDecisionOf,
} from '../../../src/change-requests/core/domain/activity-output.js';
import { deliverySizeIn } from '../../../src/change-requests/core/domain/delivery-size.js';
import { unwrapPriorOutput } from '../../../src/change-requests/core/domain/prior-output.js';
import { reviewerClosedRowsOf } from '../../../src/change-requests/core/domain/snapshot-checkpoints.js';
import {
  designedAreasOf,
  designOutputsOf,
} from '../../../src/change-requests/core/pipeline/in-flight/areas.js';
import {
  NO_CHANGES,
  workFilesOf,
} from '../../../src/change-requests/core/pipeline/in-flight/work-files.js';
import { escapedEntriesIn } from '../../../src/change-requests/core/review-protocol/escape-rule.js';
import { reviseBaseFromDelivery } from '../../../src/change-requests/core/review-protocol/revise-run.js';
import { storedClaimChallengesOf } from '../../../src/change-requests/core/structured-contract/claim-challenges.js';
import {
  memberPayloadOf,
  memberRejected,
} from '../../../src/change-requests/core/structured-contract/panel/member-payload.js';
import {
  designProposedAreas,
  detailedDesignAreas,
  detailedDesignFiles,
  priorPayload,
  reviewConditions,
} from '../../../src/change-requests/core/structured-contract/prior-outputs.js';
import { protocolContractLookup } from '../../../src/change-requests/core/structured-contract/protocol-lookup.js';
import { reviewProtocolReads } from '../../../src/change-requests/core/structured-contract/review-protocol-reads.js';
import { producersOf } from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import { rejectingReviews } from '../../../src/shared/core/domain/problem.js';
import {
  type ConvergenceRound,
  doerReviewerCodeReviewsOf,
  doerReviewerConvergenceOf,
  doerReviewerFailedListsOf,
  doerReviewerProtocolOf,
} from '../../fixtures/behaviour-baseline/doer-reviewer/pins.js';
import {
  type CapturedCr,
  type CapturedRecord,
  capturedCrs,
} from '../../fixtures/behaviour-baseline/doer-reviewer/records.js';
import { pinnedJson } from '../../fixtures/behaviour-baseline/pinned.js';

type Json = Record<string, unknown>;

beforeAll(() => {
  registerActivityContracts();
});

// The declaration a level record's contract registered; none for a non-level record.
function extensionOf(output: Json | null): DeliveryExtension | undefined {
  return output === null ? undefined : deliveryExtensionOf(output['contractId']);
}

// A captured record's output in the delivery layout; a non-level record's as stored.
function inDeliveryLayout(output: Json | null): Json | null {
  const extension = extensionOf(output);
  if (output === null || extension === undefined) return output;
  return deliveryLayoutOf(output, { side: extension.side, extension }).layout;
}

function deliveryCr(cr: CapturedCr): CapturedCr {
  return {
    ...cr,
    records: cr.records.map((record) => ({
      ...record,
      outputData: inDeliveryLayout(record.outputData),
    })),
  };
}

function levelRecords(): { key: string; record: CapturedRecord; output: Json; moved: Json }[] {
  return capturedCrs().flatMap((cr) =>
    cr.records.flatMap((record) => {
      const output = record.outputData;
      const moved = inDeliveryLayout(output);
      return output === null || moved === null || extensionOf(output) === undefined
        ? []
        : [{ key: `cr-${String(cr.crNumber)}/${record.name}`, record, output, moved }];
    }),
  );
}

function gateRecordOf(record: CapturedRecord, outputData: Json) {
  return {
    id: record.id,
    activityType: record.activityType,
    status: record.status,
    inputData: record.inputData,
    outputData,
    phaseId: record.phaseId,
    completedAt: record.completedAt === null ? null : new Date(record.completedAt),
    createdAt: new Date(record.createdAt),
  };
}

// A CR's record by its captured name.
function byName(crOf: CapturedCr) {
  return (name: string): CapturedRecord => {
    const found = crOf.records.find((record) => record.name === name);
    if (found === undefined) throw new Error(`no record ${name}`);
    return found;
  };
}

// A CR's records as the gate's readers take them.
function rows(crOf: CapturedCr) {
  return crOf.records.map((record) => gateRecordOf(record, record.outputData ?? {}));
}

// `read` over every level record as stored and in the delivery layout: the same answer.
function both(read: (output: Json, record: CapturedRecord) => unknown): void {
  for (const { key, record, output, moved } of levelRecords()) {
    expect(read(moved, record), key).toEqual(read(output, record));
  }
}

describe('the captured records', () => {
  it('every level record moves into the delivery layout', () => {
    const records = levelRecords();
    expect(records.length).toBeGreaterThan(40);
    for (const { key, output, moved } of records) {
      expect(isDeliveryLayout(output), key).toBe(false);
      expect(isDeliveryLayout(moved), key).toBe(true);
    }
  });
});

describe('the gate readers over a whole CR in the delivery layout answer what is pinned', () => {
  for (const cr of capturedCrs()) {
    const n = String(cr.crNumber);
    it(`cr-${n}: the review protocol`, () => {
      pinnedJson(
        `doer-reviewer/pinned/review-protocol/cr-${n}.json`,
        doerReviewerProtocolOf(deliveryCr(cr)),
      );
    });
    it(`cr-${n}: the failed list`, () => {
      pinnedJson(
        `doer-reviewer/pinned/failed-list/cr-${n}.json`,
        doerReviewerFailedListsOf(deliveryCr(cr)),
      );
    });
  }
  for (const cr of capturedCrs().filter((one) => [2, 13, 17].includes(one.crNumber))) {
    const n = String(cr.crNumber);
    it(`cr-${n}: the code reviews`, () => {
      pinnedJson(
        `doer-reviewer/pinned/code-review/cr-${n}.json`,
        doerReviewerCodeReviewsOf(deliveryCr(cr)),
      );
    });
  }
  it('convergence reads the delivery-layout rounds as the stored ones', () => {
    for (const cr of capturedCrs()) {
      const moved = deliveryCr(cr);
      const reviewers = cr.records.filter((record) => /_l\d$/u.test(record.activityType));
      const doer = cr.records.find((record) => extensionOf(record.outputData)?.side === 'doer');
      const rounds: ConvergenceRound[] = reviewers.map((record) => ({
        gate: record.name,
        round: 2,
        handedBy: [record.name],
        revise: doer?.name ?? null,
        verdicts: [record.name],
        rejected: [],
      }));
      expect(
        doerReviewerConvergenceOf(moved, rounds, byName(moved)),
        `cr-${String(cr.crNumber)}`,
      ).toEqual(doerReviewerConvergenceOf(cr, rounds, byName(cr)));
    }
  });
});

describe('each per-record reader answers the same in both layouts', () => {
  it('the envelope and verdict readers (activity-output, the panel member, review asks)', () => {
    both((output) => ({
      decision: reviewDecisionOf(output as never),
      integration: integrationDecisionOf({ outputData: output }),
      member: memberPayloadOf(output),
      rejected: memberRejected(output),
    }));
    both((output, record) => recordReviewAsks(record.activityType, output));
  });

  it('the delivered parts (size, escapes, claim challenges, closed rows)', () => {
    both((output) => ({
      size: deliverySizeIn(output),
      escapes: escapedEntriesIn(output),
      challenges: storedClaimChallengesOf(output),
      closedRows: reviewerClosedRowsOf(output),
    }));
  });

  it('a prior output: unwrapped the same, key for key, and its readers', () => {
    both((output) => unwrapPriorOutput(output));
    both((output, record) => {
      // Raw, not unwrapped: the readers take a record in either layout.
      const prior = { [record.activityType]: output };
      return {
        payload: priorPayload(prior, record.activityType),
        proposedAreas: designProposedAreas(prior),
        files: detailedDesignFiles(prior),
        areas: detailedDesignAreas(prior),
        conditions: reviewConditions(prior, record.activityType, 'plan'),
        producers: producersOf(prior),
        targets: designReviewTargets(prior, record.activityType),
      };
    });
  });

  it('the revise base, a passed-down note and the problem lists', () => {
    both((output, record) => reviseBaseFromDelivery(gateRecordOf(record, output), {}, []));
    both((output) => passedDownOf({ reviewer: 'r', level: 'l' }, output, protocolContractLookup));
    both((output, record) =>
      rejectingReviews({
        view: {
          state: {
            park: { stepKey: 'gate' },
            gates: { gate: { decisions: { x: { verdict: 'rejected', recordId: record.id } } } },
          },
        } as never,
        records: [{ ...gateRecordOf(record, output), deliveryError: null }],
      }),
    );
  });

  it('the review surface, in-flight areas and work files over a CR', () => {
    for (const cr of capturedCrs()) {
      const moved = deliveryCr(cr);
      for (const producer of ['solution_architect', 'detailed_design']) {
        expect(designRevisions(rows(moved), producer)).toEqual(designRevisions(rows(cr), producer));
      }
      const design = designOutputsOf(rows(moved));
      const stored = designOutputsOf(rows(cr));
      expect(designedAreasOf(null, design)).toEqual(designedAreasOf(null, stored));
      expect(workFilesOf(design, NO_CHANGES)).toEqual(workFilesOf(stored, NO_CHANGES));
    }
  });

  it('the run audit adapter of the review protocol', () => {
    for (const cr of capturedCrs()) {
      const doers = cr.records.filter(
        (record) => record.outputData !== null && extensionOf(record.outputData)?.side === 'doer',
      );
      for (const [previous, next] of doers.slice(0, -1).map((one, i) => [one, doers[i + 1]])) {
        if (previous === undefined || next === undefined) continue;
        const before = previous.outputData ?? {};
        const after = next.outputData ?? {};
        expect(
          reviewProtocolReads.changedParts(
            inDeliveryLayout(before) ?? {},
            inDeliveryLayout(after) ?? {},
          ),
          `${previous.name} → ${next.name}`,
        ).toEqual(reviewProtocolReads.changedParts(before, after));
      }
    }
  });
});
