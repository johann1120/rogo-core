// verified-review-cycle 3.1, 3.4 — the claim verdict record beyond the check: carried across a
// revise (reused only while its inputs are unchanged), read by the obligation ledger as data off a
// producer's output, and — for an ask on a standing dispute — logged and kept as a bench entry.

import { type Claim, type ClaimVerdict, claimVerdictSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { CrStoreClaimDisputes } from '../../../src/change-requests/core/human-loop/asks/cr-store-claim-disputes.js';
import { recordClaimDispute } from '../../../src/change-requests/core/structured-contract/completion/claim-verifier-check.js';
import {
  type ClaimVerdictEntry,
  emptyValidationRecord,
  seededValidationRecord,
  standingClaimVerdict,
  withClaimExchange,
  withClaimVerdict,
} from '../../../src/change-requests/core/structured-contract/validation-record.js';
import { producersOf } from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import { claimDigest } from '../../../src/shared/core/domain/citation/index.js';
import type { ChangeRequest } from '../../../src/shared/core/domain/types.js';
import {
  createFakeCrDocument,
  FakeCrStore,
} from '../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const CLAIM: Claim = {
  id: 'k1',
  kind: 'order',
  statement: '`a` runs before `b`.',
  subject: { path: 'src/x.ts' },
  locators: [],
  counterEvidence: ['src/x.ts:4'],
  expected: ['a', 'b'],
};

function entry(over: Partial<ClaimVerdictEntry> = {}): ClaimVerdictEntry {
  return {
    claimId: 'k1',
    verdict: 'refuted',
    evidence: [{ path: 'src/x.ts', line: 3, found: '`b` is awaited first' }],
    method: 'reading',
    verifier: {
      agent: 'headless-codex-gpt-6-1-sol',
      model: 'codex/gpt-6.1',
      promptVersion: 'claim-verifier@1',
    },
    inputsDigest: 'd'.repeat(32),
    claimDigest: claimDigest(CLAIM),
    reads: [{ path: 'src/x.ts', digest: 'e'.repeat(32) }],
    counterEvidence: ['src/x.ts:4'],
    reason: 'b',
    round: 2,
    at: '2026-11-04T10:00:00.000Z',
    ...over,
  };
}

describe('a revise carries its base’s verdicts', () => {
  it('the standing one per claim, marked `carriedFrom`, its exchange left behind', () => {
    let base = emptyValidationRecord('ar-base');
    base = withClaimVerdict(base, entry({ round: 1, verdict: 'undeterminable' }));
    base = withClaimVerdict(base, entry({ askOffered: true }));
    base = withClaimExchange(base, 2, 'sent');
    const seeded = seededValidationRecord(base, { activityRecordId: 'ar-revise', from: 'ar-base' });
    expect(seeded?.claimVerdicts).toHaveLength(1);
    const carried = seeded === undefined ? undefined : standingClaimVerdict(seeded, 'k1');
    expect(carried).toMatchObject({ verdict: 'refuted', round: 2, carriedFrom: 'ar-base' });
    expect(carried?.exchange).toBeUndefined();
    expect(carried?.askOffered).toBeUndefined();
  });

  it('a base with no claim verdicts seeds none', () => {
    const seeded = seededValidationRecord(emptyValidationRecord('ar-base'), {
      activityRecordId: 'ar-revise',
      from: 'ar-base',
    });
    expect(seeded?.claimVerdicts).toBeUndefined();
  });
});

describe('the obligation ledger reads the verdicts as data', () => {
  const ledger = { digest: '0'.repeat(16), obligations: [] };
  const wire: ClaimVerdict = claimVerdictSchema.parse({
    ...entry(),
    round: undefined,
    at: undefined,
  });

  it('a producer’s `claimVerdicts`, each entry through the wire schema', () => {
    const [producer] = producersOf({
      detailed_design: {
        obligationLedger: ledger,
        documentConformance: [],
        claimVerdicts: [wire, { claimId: 'not a claim id', verdict: 'maybe' }],
      },
    });
    expect(producer?.claimVerdicts).toEqual([wire]);
  });

  it('nothing for an output from before 3.1, or a doer that states no claims', () => {
    const [producer] = producersOf({
      solution_architect: { obligationLedger: ledger, documentConformance: [] },
    });
    expect(producer?.claimVerdicts).toBeUndefined();
  });
});

// The CR store over the in-memory world, with the change request's row (one-cr-store 7.4).
function storeWith(crId: string) {
  const memory = createInMemoryStore();
  memory.changeRequests.set(crId, { id: crId, repositoryId: 'repo' } as ChangeRequest);
  createFakeCrDocument(memory, crId, { generation: 0, status: 'design' });
  return { memory, store: new FakeCrStore(memory) };
}

describe('an ask on a standing dispute', () => {
  it('becomes a bench entry in the change request’s document, with both evidence sets, once per ask', async () => {
    const { store } = storeWith('cr-15');
    const disputes = new CrStoreClaimDisputes(() => store, { warn: () => null });
    const run = {
      changeRequestId: 'cr-15',
      activityRecordId: 'ar-1',
      activityType: 'detailed_design',
      stepKey: 'design--detailed_design/cycle-1',
    };
    await recordClaimDispute(disputes, run, 'ask-1', [{ claim: CLAIM, verdict: entry() }]);
    await recordClaimDispute(disputes, run, 'ask-2', [{ claim: CLAIM, verdict: entry() }]);
    await recordClaimDispute(disputes, run, 'ask-2', [{ claim: CLAIM, verdict: entry() }]);
    const listed = await store.index.disputes();
    expect(listed.map((row) => [row.crId, row.dispute.askId])).toEqual([
      ['cr-15', 'ask-1'],
      ['cr-15', 'ask-2'],
    ]);
    const first = listed[0]?.dispute;
    expect(first).toMatchObject({ activityType: 'detailed_design' });
    // The doer's evidence (its counter-evidence) and the verifier's.
    expect(first?.claims[0]?.claim['counterEvidence']).toEqual(['src/x.ts:4']);
    expect(first?.claims[0]?.verdict['evidence']).toEqual([
      { path: 'src/x.ts', line: 3, found: '`b` is awaited first' },
    ]);
    // The record's own fields stay off the bench entry.
    expect(first?.claims[0]?.verdict).not.toHaveProperty('round');
  });

  it('a dispute that cannot be recorded never fails the ask', async () => {
    const warned: string[] = [];
    const disputes = new CrStoreClaimDisputes(() => new FakeCrStore(createInMemoryStore()), {
      warn: (_fields: unknown, message?: string) => {
        warned.push(message ?? '');
      },
    } as never);
    await expect(
      recordClaimDispute(
        disputes,
        { changeRequestId: 'c', activityRecordId: 'a', activityType: 't', stepKey: 's' },
        'ask-3',
        [{ claim: CLAIM, verdict: entry() }],
      ),
    ).resolves.toBeUndefined();
    expect(warned).toEqual(['claim_verifier.dispute_unrecorded']);
  });
});
