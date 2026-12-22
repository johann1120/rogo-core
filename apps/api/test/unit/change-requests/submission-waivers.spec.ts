import { readDoerDelivery } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Check } from '../../../src/change-requests/core/doer-reviewer/check.js';
import { completionBindingOf } from '../../../src/change-requests/core/doer-reviewer/completion-facts.js';
import { deliveryContract } from '../../../src/change-requests/core/doer-reviewer/contract.js';
import { writeDoerDelivery } from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import {
  checkResultsOf,
  checkStep,
  stepFindings,
} from '../../../src/change-requests/core/doer-reviewer/gate-steps.js';
import { recordedChecksCompletion } from '../../../src/change-requests/core/doer-reviewer/recorded-check-completion.js';
import {
  recordedChecksOf,
  renderRecordedChecks,
} from '../../../src/change-requests/core/doer-reviewer/recorded-checks.js';
import {
  registerCrStore,
  resetCrStore,
} from '../../../src/change-requests/core/ports/CrStore.port.js';
import { CrStoreEvidence } from '../../../src/change-requests/core/state/cr-store-evidence.js';
import {
  evaluateSubmission,
  type SubmitGateContract,
} from '../../../src/change-requests/core/structured-contract/build-config.js';
import { submissionFactsDigest } from '../../../src/change-requests/core/structured-contract/submission-facts.js';
import { pathExistsIn } from '../../../src/change-requests/core/structured-contract/worktree-snapshot.js';
import { applicableSavedCheckWaivers } from '../../../src/change-requests/core/submission-checks/saved-check-waivers.js';
import { CrStoreSubmissionWaivers } from '../../../src/change-requests/core/submission-checks/submission-waivers.js';
import { submissionCheckSubject } from '../../../src/change-requests/features/next-actions/submission-check-subject.js';
import { canonicalJson } from '../../../src/shared/core/domain/content-digest.js';
import {
  defineSubject,
  NextActionsRegistry,
  NextActionsService,
} from '../../../src/shared/core/next-actions/index.js';
import {
  createFakeCrDocument,
  FakeCrStore,
} from '../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { ensureCrRow } from '../../_helpers/store-facts.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

const schema = z.object({ value: z.string() });
type Payload = z.infer<typeof schema>;
interface Facts {
  files: Set<string>;
  citations: Map<string, string>;
}
const check: Check<Payload, Facts, { code: string; reason: string }> = {
  id: 'fixture.check',
  describe: 'A checked fixture',
  mode: 'blocking',
  run(payload) {
    return {
      checkId: 'fixture.check',
      findings:
        payload.value === 'fixed'
          ? []
          : [{ code: 'fixture_flagged', reason: 'The check flagged this candidate.' }],
      items: [
        {
          kind: 'part',
          id: 'value',
          outcome: payload.value === 'fixed' ? 'clear' : 'flagged',
          codes: ['fixture_flagged'],
        },
      ],
    };
  },
};
const steps = [
  checkStep(
    check,
    (payload: Payload) => payload,
    (_payload, ctx: Facts) => ctx,
  ),
];
const declaration = deliveryContract({
  contractId: 'waiver_fixture@1',
  side: 'doer',
  payloadSchema: schema,
});
const contract: SubmitGateContract<Payload, Facts> = {
  id: 'waiver_fixture@1',
  submitTool: 'submit_fixture',
  schema,
  gate: (payload, ctx) => stepFindings(steps, payload, ctx)[0]?.reason ?? null,
  gateFindings: (payload, ctx) => stepFindings(steps, payload, ctx),
  toOutput: (payload, ctx) =>
    writeDoerDelivery(
      declaration,
      { summary: 'Fixture', payload },
      {
        identity: { recordId: 'record-waiver', levelId: 'developer', cycle: 1 },
        checks: recordedChecksOf(
          checkResultsOf(steps, payload, ctx),
          () => check,
          (finding) => (finding as { code: string }).code,
        ),
      },
    ),
};
const facts = (): Facts => ({
  files: new Set(['src/a.ts']),
  citations: new Map([['src/a.ts', 'original']]),
});
const payload = { value: 'flagged' };

describe('one check waiver on one exact submitted candidate', () => {
  let memory: ReturnType<typeof createInMemoryStore>;
  let store: FakeCrStore;
  let actions: NextActionsService;
  const options = {
    mode: 'live' as const,
    recordId: 'record-waiver',
    submissionWaivers: new CrStoreSubmissionWaivers(() => store),
  };
  beforeEach(() => {
    memory = createInMemoryStore();
    store = new FakeCrStore(memory);
    registerCrStore(store);
    const at = new Date('2026-11-11T12:00:00Z');
    memory.activityRecords.set('record-waiver', {
      id: 'record-waiver',
      changeRequestId: 'cr-waiver',
      phaseId: null,
      activityType: 'developer',
      agentId: null,
      status: 'in_progress',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: null,
      outputData: null,
      errorMessage: null,
      correlationId: null,
      startedAt: at,
      completedAt: null,
      createdAt: at,
      updatedAt: at,
    });
    ensureCrRow(memory, 'cr-waiver');
    createFakeCrDocument(memory, 'cr-waiver', { generation: 0, status: 'implementation' });
    const subject = submissionCheckSubject({
      store: () => store,
      evidence: () => new CrStoreEvidence(() => store),
    });
    actions = new NextActionsService(new NextActionsRegistry([defineSubject(subject)]), {
      acted() {
        /* This fixture only asserts domain outcomes. */
      },
      refused() {
        /* This fixture only asserts domain outcomes. */
      },
    });
  });
  afterEach(resetCrStore);

  async function offer() {
    await evaluateSubmission(contract, facts(), payload, options);
    const offered = await actions.offers({ type: 'submission_check', id: 'record-waiver' });
    if (offered.subject === null) throw new Error('No refused candidate was recorded.');
    return offered.subject;
  }
  async function grant() {
    const subject = await offer();
    const result = await actions.act(
      {
        subject,
        kind: 'waive_check',
        args: { checkId: check.id, reason: 'The person accepted this exact finding.' },
      },
      { kind: 'person', by: 'ada' },
      { viewer: EVERYONE },
    );
    expect(result.status).toBe('done');
    return subject;
  }

  it('round trips waived through the saved record, never clear; a second submit cannot reuse it', async () => {
    const prior = await grant();
    const accepted = await evaluateSubmission(contract, facts(), payload, options);
    expect(accepted.kind).toBe('accepted');
    if (accepted.kind !== 'accepted') throw new Error('Waived submit did not accept.');
    const output = contract.toOutput?.(schema.parse(accepted.payload), accepted.context);
    const saved = readDoerDelivery(JSON.parse(canonicalJson(output))).checks;
    expect(saved[0]?.items[0]?.outcome).toBe('waived');
    expect(saved[0]?.findings).toHaveLength(1);
    expect(saved[0]?.waiver?.by).toBe('ada');
    expect(renderRecordedChecks(saved, [])).toContain('Waived by ada');
    expect(
      (await evaluateSubmission(contract, facts(), payload, { ...options, mode: 'finalize' })).kind,
    ).toBe('accepted');
    expect((await evaluateSubmission(contract, facts(), payload, options)).kind).toBe('gate');
    expect(
      (await evaluateSubmission(contract, facts(), payload, { ...options, mode: 'finalize' })).kind,
    ).toBe('gate');
    expect(
      (
        await actions.act(
          { subject: prior, kind: 'waive_check', args: { checkId: check.id, reason: 'Replay' } },
          { kind: 'person', by: 'ada' },
          { viewer: EVERYONE },
        )
      ).status,
    ).toBe('refused');
  });

  it('carries only the consumed exact candidate waiver into completion and retains the original failure', async () => {
    await grant();
    const accepted = await evaluateSubmission(contract, facts(), payload, options);
    if (accepted.kind !== 'accepted') throw new Error('fixture waiver did not accept');
    const output = contract.toOutput?.(schema.parse(accepted.payload), accepted.context);
    if (output === undefined) throw new Error('fixture output missing');
    const delivery = readDoerDelivery(output);
    const source = { recordId: 'record-waiver', output };
    const applicable = await applicableSavedCheckWaivers('cr-waiver', source);
    expect(delivery.checks[0]?.waiverBinding).toMatchObject({ recordId: source.recordId });
    expect(applicable.size).toBe(1);
    expect(delivery.checks[0]?.originalItems).toMatchObject([{ outcome: 'flagged' }]);
    const assess = (waiverApplicability: ReadonlySet<string>) =>
      recordedChecksCompletion({
        checks: [check],
        recorded: delivery.checks,
        binding: completionBindingOf({
          generation: 0,
          conditionSetRevision: 'completion-v1',
          deliveries: [{ level: 'developer', recordId: source.recordId }],
          deliveryDigests: [
            { recordId: source.recordId, digest: delivery.delivered.payloadDigest ?? '' },
          ],
        }),
        transition: 'approve_delivery',
        targetAttempt: 'review-1',
        level: 'developer',
        recordId: source.recordId,
        waiverApplicability,
      });
    expect(assess(applicable)).toMatchObject({
      eligible: true,
      conditions: [{ enforcement: 'mandatory' }],
      evidence: [
        {
          state: 'not_applicable',
          checkWaiver: { originalState: 'failed', waiver: { by: 'ada' } },
        },
      ],
    });
    expect(assess(new Set())).toMatchObject({ eligible: false, evidence: [{ state: 'failed' }] });
    const changed = { ...output, payload: { value: 'changed' } };
    expect(await applicableSavedCheckWaivers('cr-waiver', { ...source, output: changed })).toEqual(
      new Set(),
    );
    expect(await applicableSavedCheckWaivers('foreign-cr', source)).toEqual(new Set());
    expect(
      await applicableSavedCheckWaivers('cr-waiver', {
        ...source,
        output: { ...output, contractId: 'another_contract@1' },
      }),
    ).toEqual(new Set());
    const attempt = memory.activityRecords.get(source.recordId);
    if (attempt === undefined) throw new Error('fixture attempt missing');
    memory.activityRecords.set(source.recordId, {
      ...attempt,
      attemptNumber: attempt.attemptNumber + 1,
    });
    expect(await applicableSavedCheckWaivers('cr-waiver', source)).toEqual(new Set());
    expect(delivery.checks[0]?.findings).toHaveLength(1);
  });

  it('a System cannot waive; dry-run neither stages nor consumes', async () => {
    const subject = await offer();
    expect(
      (
        await actions.act(
          { subject, kind: 'waive_check', args: { checkId: check.id, reason: 'Bot' } },
          { kind: 'system', by: 'system:bot' },
          { viewer: EVERYONE },
        )
      ).status,
    ).toBe('refused');
    expect(
      (
        await actions.act(
          { subject, kind: 'waive_check', args: { checkId: check.id, reason: 'Full Ask model' } },
          { kind: 'person_via_model', by: 'via:ask:ada' },
          { viewer: EVERYONE },
        )
      ).status,
    ).toBe('refused');
    await grant();
    const before = await store.read('cr-waiver');
    expect(
      (await evaluateSubmission(contract, facts(), payload, { ...options, mode: 'dry_run' })).kind,
    ).toBe('accepted');
    expect(await store.read('cr-waiver')).toEqual(before);
    expect((await evaluateSubmission(contract, facts(), payload, options)).kind).toBe('accepted');
  });

  it.each(['candidate', 'facts', 'retry'] as const)('lapses on changed %s', async (changed) => {
    await grant();
    const context = facts();
    if (changed === 'facts') context.citations.set('src/a.ts', 'changed');
    if (changed === 'retry') {
      const row = memory.activityRecords.get('record-waiver');
      if (row === undefined) throw new Error('No record');
      row.attemptNumber = 2;
    }
    const result = await evaluateSubmission(
      contract,
      context,
      changed === 'candidate' ? { value: 'different' } : payload,
      options,
    );
    expect(result.kind).toBe('gate');
  });
});

describe('prepared fact fingerprint', () => {
  it('includes map/set contents, omits the mutable draft, and rejects unbound closures', () => {
    expect(submissionFactsDigest(facts())).not.toBe(
      submissionFactsDigest({ ...facts(), citations: new Map([['src/a.ts', 'changed']]) }),
    );
    expect(submissionFactsDigest({ ...facts(), draft: { mutation: 1 } })).toBe(
      submissionFactsDigest({ ...facts(), draft: { mutation: 2 } }),
    );
    expect(submissionFactsDigest({ deliveredPathExists: () => true })).toBeNull();
    expect(
      submissionFactsDigest({ deliveredListing: new Map(), deliveredPathExists: () => true }),
    ).toBeNull();
  });

  it('binds nested and renamed existence predicates to their captured snapshot, not a sibling listing', () => {
    const listing = {
      entries: new Map([['src/a.ts', 'file' as const]]),
      unwalked: new Set<string>(),
    };
    const changed = {
      entries: new Map([['src/b.ts', 'file' as const]]),
      unwalked: new Set<string>(),
    };
    const context = {
      listing: changed,
      fileExists: pathExistsIn(listing),
      documents: { pathExists: pathExistsIn(listing) },
    };
    const before = submissionFactsDigest(context);
    expect(before).not.toBeNull();
    expect(submissionFactsDigest({ ...context, fileExists: pathExistsIn(changed) })).not.toBe(
      before,
    );
    listing.entries.set('src/c.ts', 'file');
    expect(submissionFactsDigest(context)).not.toBe(before);
  });
});
