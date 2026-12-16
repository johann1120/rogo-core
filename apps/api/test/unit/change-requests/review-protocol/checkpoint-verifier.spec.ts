// verified-review-cycle 5.8 — the Phase 3 verifier runs only on the claims whose inputs changed:
// across a revise (checkpoint N → N+1 with one claim restated), the one verifier reads that claim
// alone — the claim the checkpoint says changed — and the unchanged one keeps its verdict. Isolated
// (`test/_helpers/isolated-specs.ts`): it admits `order` claims to reading, as
// `claim-verifier-check.spec.ts` does.

import type { Claim } from '@rogo/api-schemas';
import { describe, expect, it, vi } from 'vitest';

import { detailedDesignProtocol } from '../../../../src/change-requests/core/activities/detailed-design/review-protocol.js';
import {
  checkpointDiff,
  checkpointOf,
} from '../../../../src/change-requests/core/review-protocol/checkpoint.js';
import { claimVerifierCheckOf } from '../../../../src/change-requests/core/structured-contract/completion/claim-verifier-check.js';
import type {
  CompletionContext,
  CompletionWorkspace,
  WorkspaceClaimVerifyRequest,
} from '../../../../src/change-requests/core/structured-contract/completion/completion-check.js';
import {
  createValidationRecordStore,
  deliveredClaimVerdicts,
  seedReviseValidation,
  type ValidationRecord,
} from '../../../../src/change-requests/core/structured-contract/validation-record.js';
import type { ClaimVerifierResult } from '../../../../src/governance/core/ports/ClaimVerifier.port.js';
import { defaultHeadlessRunCaps } from '../../../../src/platform/core/domain/settings/headless-limits.js';

import { detail, doerDelivery, K1, K2, K2_FIXED, SUBJECT } from './_checkpoints.js';

// The reading machinery for `order` claims (3.3's admission is `claim-reading-admission.spec.ts`'s).
vi.mock(
  '../../../../src/change-requests/core/structured-contract/completion/claim-reading-admission.js',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    readingAdmitted: () => true,
  }),
);

const VERIFIER = {
  agent: 'headless-codex-gpt-6-1-sol',
  model: 'codex/gpt-6.1',
  promptVersion: 'claim-verifier@1',
};

function workspaceOf(): {
  workspace: CompletionWorkspace;
  asked: WorkspaceClaimVerifyRequest[];
} {
  const repo = new Map([
    [
      SUBJECT,
      'export async function recordAgentTrace(run) {\n  await recordRequests(run);\n  await recordCost(run);\n  await recordTurns(run);\n}\n',
    ],
  ]);
  const asked: WorkspaceClaimVerifyRequest[] = [];
  const workspace: CompletionWorkspace = {
    verification: () => Promise.reject(new Error('not used')),
    readFiles: (paths) =>
      Promise.resolve(
        paths.map((path) => {
          const content = repo.get(path);
          return content === undefined
            ? { path, content: null, notChecked: 'absent' as const }
            : { path, content };
        }),
      ),
    verifyClaims: (request): Promise<ClaimVerifierResult> => {
      asked.push(request);
      return Promise.resolve({
        ok: true,
        verifier: VERIFIER,
        verifications: request.items.map((item) => ({
          claimId: item.claimId,
          verdict: 'holds' as const,
          answer: 'as stated',
          premises: [],
          evidence: [{ path: SUBJECT, line: 2 }],
          filesRead: [SUBJECT],
        })),
      });
    },
  };
  return { workspace, asked };
}

function completion(claims: Claim[]): CompletionContext {
  return {
    trigger: 'end_turn',
    activityType: 'detailed_design',
    submitTool: 'mcp__rogo_detailed_design__submit_detailed_design',
    submitted: detail({ claims }),
    rejections: [],
    submits: { attempts: 1, rejected: 0 },
    finalText: 'Submitted.',
    gateContext: {},
    followUpsSent: [],
    run: { stepParameters: {}, priorOutputs: {} },
    limits: { ...defaultHeadlessRunCaps(), claimVerifierAttempts: 2 },
  };
}

const CLAIMING = {
  activityType: 'detailed_design',
  reviewProtocol: detailedDesignProtocol,
} as never;

describe('the verifier across a revise (5.8)', () => {
  it('checkpoint N → N+1 with one changed claim: only that claim is verified again', async () => {
    // Round 1: the delivery's run verifies both claims.
    const first = createValidationRecordStore({ activityRecordId: 'dd-1', state: {} });
    const check = claimVerifierCheckOf(CLAIMING, { validation: first });
    const { workspace, asked } = workspaceOf();
    expect(await check?.check(completion([K1, K2]), workspace)).toBeNull();
    expect(asked.map((request) => request.items.map((item) => item.claimId))).toEqual([
      ['k1', 'k2'],
    ]);
    const n = checkpointOf(
      doerDelivery('dd-1', detail(), {
        claimVerdicts: deliveredClaimVerdicts(first.read(), [K1, K2]),
        validationRecord: first.read(),
      }),
      { round: 1 },
    );
    expect(n.claimVerdicts.map((verdict) => [verdict.claimId, verdict.verdict])).toEqual([
      ['k1', 'holds'],
      ['k2', 'holds'],
    ]);

    // Round 2: the revise restates k2 and leaves k1 alone. The checkpoint says which moved.
    const next = checkpointOf(doerDelivery('dd-2', detail({ claims: [K1, K2_FIXED] })), {
      round: 2,
      previous: n,
    });
    expect(next.changedClaims).toEqual(['k2']);
    expect(checkpointDiff(n, next).claims.changed).toEqual(['k2']);

    // The revise's run is seeded from its base's record, as the engine seeds it (3.3).
    let held: ValidationRecord | undefined;
    const state = {
      validationRecord: () => held,
      recordValidationRecord: (record: ValidationRecord) => {
        held = record;
      },
    };
    expect(
      seedReviseValidation(
        state,
        { baseRecordId: 'dd-1', baseValidationRecord: first.read() },
        'dd-2',
      ),
    ).toBe(true);
    const revise = claimVerifierCheckOf(CLAIMING, {
      validation: createValidationRecordStore({ activityRecordId: 'dd-2', state }),
    });
    const again = workspaceOf();
    await revise?.check(completion([K1, K2_FIXED]), again.workspace);
    // Only the changed claim was read again — exactly the checkpoint's `changedClaims`.
    expect(again.asked.map((request) => request.items.map((item) => item.claimId))).toEqual([
      next.changedClaims,
    ]);
    const verdicts = deliveredClaimVerdicts(held, [K1, K2_FIXED]);
    expect(verdicts.map((verdict) => [verdict.claimId, verdict.verdict])).toEqual([
      ['k1', 'holds'],
      ['k2', 'holds'],
    ]);
  });
});
