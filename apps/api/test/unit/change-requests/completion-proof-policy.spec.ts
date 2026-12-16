import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { RepoChecksPassCheck } from '../../../src/change-requests/core/activities/developer/completion-checks.js';
import { requirementCompletion } from '../../../src/change-requests/core/activities/requirement-proof.js';
import {
  completionBindingOf,
  verificationCompletion,
} from '../../../src/change-requests/core/doer-reviewer/completion-facts.js';
import { deliveryContract } from '../../../src/change-requests/core/doer-reviewer/contract.js';
import {
  readDelivery,
  readDoerDelivery,
  recordCompletion,
  writeDoerDelivery,
} from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import { NO_SUBMITS } from '../../../src/change-requests/core/domain/submit-evidence.js';
import { interpretVerification } from '../../../src/change-requests/core/domain/verification-policy.js';
import type { VerificationResult } from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import { requirementSpecsCheck } from '../../../src/change-requests/core/structured-contract/checks/requirement-specs.js';
import { completionAssessmentRecorder } from '../../../src/change-requests/core/structured-contract/completion/assessment-recorder.js';
import { DraftState } from '../../../src/change-requests/core/structured-contract/draft-state.js';
import { currentVerificationCompletion } from '../../../src/change-requests/core/verification/completion-receipt.js';

const binding = completionBindingOf({
  generation: 0,
  conditionSetRevision: 'completion-v1',
  deliveries: [{ level: 'developer', recordId: 'dev-1' }],
  deliveryDigests: [{ recordId: 'dev-1', digest: 'payload' }],
});
const base = {
  binding,
  transition: 'approve_delivery' as const,
  targetAttempt: 'review-1',
  level: 'developer',
  recordId: 'dev-1',
  requireBinding: true,
};

describe('declared requirement proof applicability', () => {
  it.each([
    {
      name: 'earlier phase',
      lastPhase: false,
      specs: ['later.spec.ts'],
      state: 'not_yet_required',
    },
    { name: 'analysis or inspection', lastPhase: true, specs: [], state: 'not_applicable' },
  ])('$name requires no invented execution spec', ({ lastPhase, specs, state }) => {
    const result = requirementSpecsCheck.run(
      { source: 'detailed_design', links: [{ requirementId: 'R1', specs }] },
      { lastPhase, pathExists: () => false, manifest: new Set() },
    );
    expect(requirementCompletion({ ...base, result })).toMatchObject({
      eligible: true,
      evidence: [{ state }],
    });
  });
  it('keeps a missing due spec mandatory and unread manifest coverage advisory', () => {
    const source = {
      source: 'detailed_design',
      links: [{ requirementId: 'R1', specs: ['due.spec.ts'] }],
    };
    const missing = requirementSpecsCheck.run(source, {
      lastPhase: true,
      pathExists: () => false,
      manifest: new Set(),
    });
    expect(requirementCompletion({ ...base, result: missing })).toMatchObject({
      eligible: false,
      evidence: [{ state: 'failed' }],
    });
    const unknown = requirementSpecsCheck.run(source, {
      lastPhase: true,
      pathExists: () => true,
      manifest: null,
    });
    expect(requirementCompletion({ ...base, result: unknown })).toMatchObject({
      eligible: true,
      advisory: [{ evidence: { state: 'unavailable' } }],
      conditions: [{ admission: 'advisory' }],
    });
  });
  it('retains unknown applicability instead of claiming empty success', () => {
    const result = requirementSpecsCheck.run(null, {
      lastPhase: null,
      pathExists: null,
      manifest: null,
    });
    expect(requirementCompletion({ ...base, result })).toMatchObject({
      eligible: true,
      advisory: [{ evidence: { state: 'unavailable' } }],
    });
  });
});

const verificationResult = (ok: boolean): VerificationResult => ({
  packageManager: 'pnpm',
  inputFingerprint: 'fp',
  checks: [
    {
      name: 'test',
      command: 'pnpm test',
      ok,
      exitCode: ok ? 0 : -1,
      outputTail: 'diagnostic suggestion',
      ...(!ok && { timedOut: true }),
    },
  ],
});

describe('explicit current execution receipt, without command replay', () => {
  it.each([
    'missing',
    'unreadable',
    'summary-only',
  ] as const)('a modern %s receipt is unavailable, while an absent historical part is not invented proof', async (kind) => {
    const declaration = deliveryContract({
      contractId: 'receipt_fixture@1',
      side: 'doer',
      payloadSchema: z.record(z.string(), z.unknown()),
    });
    const original = writeDoerDelivery(
      declaration,
      { summary: 'Done', payload: {} },
      { identity: { recordId: 'dev-1', levelId: 'developer' } },
    );
    const summary = verificationCompletion({
      transition: 'approve_delivery',
      targetAttempt: 'dev-1',
      level: 'developer',
      recordId: 'dev-1',
      result: verificationResult(true),
      interpretation: interpretVerification(verificationResult(true)),
      permittedWork: [],
      binding: completionBindingOf({ generation: 0, conditionSetRevision: 'completion-v1' }),
    });
    delete summary.evidence;
    let modern = { ...original, completion: { malformed: true } } as Record<string, unknown>;
    if (kind === 'missing') modern = recordCompletion(original, { assessments: [] });
    if (kind === 'summary-only')
      modern = recordCompletion(original, {
        assessments: [summary],
        sourceAssessments: [{ source: 'verification', inputDigest: summary.inputDigest }],
      });
    const source = { recordId: 'dev-1', output: modern };
    const upstream = {
      levelDoers: new Set(['developer']),
      deliveries: new Map([['developer', source]]),
    };
    const receipt = await currentVerificationCompletion({
      source,
      upstream,
      generation: 0,
      revision: 'completion-v1',
      transition: 'approve_delivery',
      targetAttempt: 'review-1',
    });
    expect(receipt).toMatchObject({
      eligible: false,
      evidence: [{ state: 'unavailable' }],
      unresolved: [{ owner: { capability: 'environment_recovery' }, permittedWork: [] }],
    });
    expect(
      await currentVerificationCompletion({
        source: { ...source, output: original },
        upstream,
        generation: 0,
        revision: 'completion-v1',
        transition: 'approve_delivery',
        targetAttempt: 'review-1',
      }),
    ).toBeNull();
  });
  it('selects the current pass after recovery and keeps the failed history without reviving it', async () => {
    const payload = { summary: ['One line'] };
    const declaration = deliveryContract({
      contractId: 'receipt_fixture@1',
      side: 'doer',
      payloadSchema: z.record(z.string(), z.unknown()),
    });
    const state = new DraftState('receipt_fixture@1');
    const recordAssessment = completionAssessmentRecorder({ state });
    const check = new RepoChecksPassCheck().forRun({ recordAssessment });
    const ctx = {
      trigger: 'end_turn' as const,
      activityType: 'developer',
      submitTool: 'submit',
      submitted: payload,
      rejections: [],
      submits: NO_SUBMITS,
      finalText: '',
      gateContext: {},
      followUpsSent: [],
      run: {
        activityRecordId: 'dev-1',
        generation: 0,
        completionPolicy: { revision: 'completion-v1', sources: ['verification' as const] },
        stepParameters: {},
        priorOutputs: {},
      },
    };
    await check.check(ctx, { verification: () => Promise.resolve(verificationResult(false)) });
    const failed = state.completionPart()?.assessments[0];
    await check.check(ctx, { verification: () => Promise.resolve(verificationResult(true)) });
    const part = state.completionPart();
    if (part === undefined || failed === undefined) throw new Error('fixture receipt missing');
    const output = recordCompletion(
      writeDoerDelivery(
        declaration,
        { summary: 'Done', payload },
        { identity: { recordId: 'dev-1', levelId: 'developer' } },
      ),
      part,
    );
    expect(readDelivery(output).completion?.assessments).toHaveLength(2);
    const source = { recordId: 'dev-1', output };
    const upstream = {
      levelDoers: new Set(['developer']),
      deliveries: new Map([['developer', source]]),
    };
    const current = await currentVerificationCompletion({
      source,
      upstream,
      generation: 0,
      revision: 'completion-v1',
      transition: 'approve_delivery',
      targetAttempt: 'review-1',
    });
    expect(current).toMatchObject({ eligible: true, evidence: [{ state: 'proved' }] });
    expect(failed.evidence).toMatchObject([{ state: 'failed' }]);
    const stale = await currentVerificationCompletion({
      source,
      upstream,
      generation: 1,
      revision: 'completion-v1',
      transition: 'approve_delivery',
      targetAttempt: 'review-2',
    });
    expect(stale).toMatchObject({ eligible: false, evidence: [{ state: 'unavailable' }] });
    expect(readDoerDelivery(output).delivered.payloadDigest).toBe(
      current?.binding.deliveryDigests?.[0]?.digest,
    );
  });
});
