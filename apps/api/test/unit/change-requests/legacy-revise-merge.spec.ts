// Whole and person/file submissions through the one revise merge (`structured-contract/
// revise-merge.ts`), on CR-14's recorded detailed-design revise (_plans/design-review-rework/
// verified-review-cycle.md, step 0.0 — the legacy paths). Cycle 1 is the base, cycle 2 what the
// doer delivered after the L3 review sent it back; neither carries `claims`. Pinned in
// `behaviour-baseline/legacy/revise-merge.json`:
//
//   whole      cycle 2 handed in whole — by the tool on a revise run, by the tool on a first run,
//              and as a person's or a `user_session`'s `result.json` text — passes through
//              unchanged
//   merged     cycle 2 handed in as the envelope a revise run submits: one edit per part cycle 2
//              changed (`whatChanged` — the parts its `fixes` rows name), its `fixes`, its answers
//              and weakest points on top. By the tool, and as a file's text. What it merges to is
//              compared with cycle 2 as delivered, part by part and by digest
//   refused    an envelope on a run that is no revise, on a stale base, with an edit that cannot
//              apply; an envelope that fails its own shape
//   answers    `mergeAnswers` of cycle 2's answer rows onto cycle 1's
//   variant    the revise variant `contractForRun` builds (`{ revise: true }`) and the whole
//              contract: their submit tools and schemas, by digest
//   scope      the revise scope rule (`reviseScopeOf`) on the delivered cycle 2: what it permits,
//              what lies outside, and what is accepted or unjustified
//
// Re-record: `UPDATE_BEHAVIOUR_BASELINE=1 pnpm exec vitest run --project default <this file>`,
// then `pnpm exec biome format --write test/fixtures/behaviour-baseline` (README.md).

import type { ReviseEdit } from '@rogo/api-schemas';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as z4mini from 'zod/v4-mini';

import { detailedDesignContract } from '../../../src/change-requests/core/activities/detailed-design/index.js';
import type { SubmitDetailedDesignInput } from '../../../src/change-requests/core/activities/detailed-design/schema.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import type { DoerProtocolAdapter } from '../../../src/change-requests/core/review-protocol/adapter.js';
import { reviewerFailedEntries } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import type { ReviseBase } from '../../../src/change-requests/core/review-protocol/revise-base.js';
import { reviseBaseFromDelivery } from '../../../src/change-requests/core/review-protocol/revise-run.js';
import { reviseScopeOf } from '../../../src/change-requests/core/review-protocol/revise-scope-rule.js';
import {
  contractForRun,
  getStructuredContract,
  outputSchemaSection,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  isReviseEnvelope,
  mergeAnswers,
  mergeRevise,
  type ReviseMerge,
} from '../../../src/change-requests/core/structured-contract/revise-merge.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import {
  answeredLedger,
  detailGateContext,
  detailOutput,
  gateRecord,
  PRODUCER,
  RECORD,
  REVIEW_CONTRACT_ID,
  REVIEWER,
  recorded,
  STEP,
  storedDetail,
  storedReview,
} from '../../fixtures/behaviour-baseline/cr-14.js';
import { pinnedJson } from '../../fixtures/behaviour-baseline/pinned.js';

beforeAll(() => {
  registerActivityContracts();
});

const adapter = detailedDesignContract.reviewProtocol as DoerProtocolAdapter<
  SubmitDetailedDesignInput,
  unknown
>;

// What a merge came to, without the payload itself: its kind, and the payload by digest.
function summary(merge: ReviseMerge, cycle2: SubmitDetailedDesignInput | null) {
  switch (merge.kind) {
    case 'whole': {
      return { kind: merge.kind, payloadDigest: payloadDigest(merge.payload) };
    }
    case 'merged': {
      const parsed = (
        detailedDesignContract.storedSchema ?? detailedDesignContract.schema
      ).safeParse(merge.payload);
      return {
        kind: merge.kind,
        payloadDigest: payloadDigest(merge.payload),
        keys: Object.keys(merge.payload),
        baseRecordId: merge.base.baseRecordId,
        storedSchemaReadsIt: parsed.success,
        ...(parsed.success &&
          cycle2 !== null && {
            differsFromCycle2At: adapter.whatChanged(parsed.data, cycle2),
            equalsCycle2: payloadDigest(parsed.data) === payloadDigest(cycle2),
          }),
      };
    }
    case 'refused': {
      return { kind: merge.kind, code: merge.code, reason: merge.reason };
    }
    case 'invalid': {
      return {
        kind: merge.kind,
        issues: merge.issues.map((issue) => `${issue.path.join('.')}: ${issue.code}`),
      };
    }
    default: {
      return merge satisfies never;
    }
  }
}

// The envelope a revise run would have submitted for cycle 2: an edit per changed part — a
// replace where the base has the part, an insert after its predecessor where it does not, a
// delete where cycle 2 dropped it — and cycle 2's protocol fields.
function envelopeOf(
  base: ReviseBase,
  dd1: SubmitDetailedDesignInput,
  dd2: SubmitDetailedDesignInput,
): Record<string, unknown> {
  const before = new Set(adapter.partsOf?.(dd1));
  const afterParts = adapter.partsOf?.(dd2) ?? [];
  const edits: ReviseEdit[] = adapter.whatChanged(dd1, dd2).map((part): ReviseEdit => {
    if (!afterParts.includes(part)) return { op: 'delete', part };
    const value = adapter.partValue?.(dd2, part);
    if (before.has(part)) return { op: 'replace', part, value };
    const at = afterParts.indexOf(part);
    const after = at > 0 ? afterParts[at - 1] : undefined;
    return { op: 'insert', part, value, ...(after !== undefined && { after }) };
  });
  const raw2 = dd2 as unknown as Record<string, unknown>;
  return {
    base: { recordId: base.baseRecordId, digest: base.baseDigest },
    edits,
    fixes: raw2['fixes'] ?? [],
    documentConformance: dd2.documentConformance,
    ...(raw2['weakestPoints'] !== undefined && { weakestPoints: raw2['weakestPoints'] }),
  };
}

// Exactly what the MCP SDK publishes for a tool's raw shape.
function published(shape: z.ZodRawShape): unknown {
  return z4mini.toJSONSchema(z.object(shape), { target: 'draft-7', io: 'input' });
}

function submitToolDigest(contract: typeof detailedDesignContract): Record<string, string> {
  const tools = contract.buildTools({
    worktreePath: '/work/tree',
    crDocsDir: '/work/tree/_rogo/change-requests/CR-14-x',
    activityRecordId: 'ar-1',
    changeRequestId: 'cr-14',
    phaseId: null,
    planPhaseId: null,
    persister: new FakeArtifactPersister(createInMemoryStore()),
    priorOutputs: {},
  });
  const submit = tools.sessionTools.tools.find((tool) => tool.name === contract.submitTool);
  return {
    description: payloadDigest(submit?.description ?? null),
    inputSchema: payloadDigest(published(submit?.inputSchema ?? {})),
    outputSchemaSection: payloadDigest(outputSchemaSection(contract)),
    fileSchemaSection: payloadDigest(outputSchemaSection(contract, 'file')),
  };
}

describe("CR-14's detailed-design revise through the one merge", () => {
  it('whole, merged, refused and file submissions merge as they do today', async () => {
    const raw1 = recorded('detailed_design.cycle-1');
    const raw2 = recorded('detailed_design.cycle-2');
    const dd1 = storedDetail(raw1);
    const dd2 = storedDetail(raw2);
    const ledger = await answeredLedger(dd1);
    const review = storedReview(recorded('detailed_design_review_l3.cycle-1'));
    const reviewer = getStructuredContract(REVIEW_CONTRACT_ID).attestsObligations;
    if (reviewer === undefined) throw new Error('the detailed review attests nothing');
    const failedList = reviewerFailedEntries({
      reviewer: REVIEWER,
      attestations: reviewer.attestationsOf(review),
      findings: reviewer.findingsOf(review),
      producers: [
        {
          producer: PRODUCER,
          digest: ledger.digest,
          obligationIds: ledger.obligations.map((obligation) => obligation.id),
        },
      ],
      deliveryRecordIds: { [PRODUCER]: RECORD.detail1 },
    });
    const baseRecord = gateRecord(
      RECORD.detail1,
      PRODUCER,
      { stepKey: STEP.detail1 },
      detailOutput(dd1, ledger),
    );
    const base = reviseBaseFromDelivery(baseRecord, dd1, failedList);
    const revising = detailGateContext(ledger, { revise: base });
    const firstRun = detailGateContext(ledger);
    const envelope = envelopeOf(base, dd1, dd2);
    const fileText = `${JSON.stringify(envelope, null, 2)}\n`;
    const wholeText = `${JSON.stringify(raw2, null, 2)}\n`;

    // A whole payload is handed through as the very object it is.
    const whole = mergeRevise(detailedDesignContract, revising, raw2);
    expect(whole.kind === 'whole' && whole.payload === raw2).toBe(true);
    expect(isReviseEnvelope(raw2)).toBe(false);
    expect(isReviseEnvelope(envelope)).toBe(true);

    const stale = {
      ...envelope,
      base: { recordId: base.baseRecordId, digest: '0000000000000000' },
    };
    const unknownPart = {
      ...envelope,
      edits: [{ op: 'replace', part: 'narrative no-such-part', value: 'x' }],
    };
    const badShape = { ...envelope, edits: [{ op: 'rename', part: 'summary' }] };
    const revise = await contractForRun(
      detailedDesignContract.id,
      'cr-14',
      () => Promise.resolve(null),
      { revise: true },
    );

    pinnedJson('legacy/revise-merge.json', {
      base: {
        recordId: base.baseRecordId,
        digest: base.baseDigest,
        failedEntries: failedList.length,
      },
      envelope: {
        edits: (envelope['edits'] as ReviseEdit[]).map((edit) => `${edit.op} ${edit.part}`),
        fixes: (envelope['fixes'] as { part: string }[]).map((row) => row.part),
      },
      whole: {
        toolOnRevise: summary(whole, null),
        toolOnFirstRun: summary(mergeRevise(detailedDesignContract, firstRun, raw2), null),
        personFile: summary(
          mergeRevise(detailedDesignContract, revising, JSON.parse(wholeText) as unknown),
          null,
        ),
        cycle2Digest: payloadDigest(raw2),
      },
      merged: {
        tool: summary(mergeRevise(detailedDesignContract, revising, envelope), dd2),
        personFile: summary(
          mergeRevise(detailedDesignContract, revising, JSON.parse(fileText) as unknown),
          dd2,
        ),
      },
      refused: {
        notARevise: summary(mergeRevise(detailedDesignContract, firstRun, envelope), null),
        staleBase: summary(mergeRevise(detailedDesignContract, revising, stale), null),
        editCannotApply: summary(mergeRevise(detailedDesignContract, revising, unknownPart), null),
        envelopeShape: summary(mergeRevise(detailedDesignContract, revising, badShape), null),
      },
      answers: {
        mergedOntoCycle1: payloadDigest(
          mergeAnswers(dd1.documentConformance, dd2.documentConformance),
        ),
        equalsCycle2:
          payloadDigest(mergeAnswers(dd1.documentConformance, dd2.documentConformance)) ===
          payloadDigest(dd2.documentConformance),
      },
      variant: {
        isItsOwn: revise !== detailedDesignContract,
        whole: submitToolDigest(detailedDesignContract),
        revise: submitToolDigest(revise as typeof detailedDesignContract),
      },
      scope: reviseScopeOf(detailedDesignContract, dd2, revising),
    });
  });
});
