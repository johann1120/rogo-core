import { beforeAll, describe, expect, it } from 'vitest';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { withGateSettings } from '../../../src/change-requests/core/pipeline/gate-settings.js';
import { parseStepTable } from '../../../src/change-requests/core/pipeline/parse-step.js';
import {
  contractForRun,
  obligationGateFindings,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { userMessageSections } from '../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import { attestationContextFor } from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import { ledgerDigestOf } from '../../../src/governance/core/obligation-ledger/ledger.js';
import {
  FINAL_REVIEW_MAX_CYCLES,
  REVIEW_L1_MAX_CYCLES,
  REVIEW_MAX_CYCLES,
  VERIFICATION_MAX_FAILURES,
} from '../../../src/platform/core/domain/settings/review-limits.js';
import { developerContext } from '../../_helpers/developer-prompt-context.js';
import { obligation } from '../../_helpers/review-gate.js';

const REPLACED_LEVEL = 'detailed_design';

beforeAll(() => {
  registerActivityContracts();
});

function gatesOf(settings: Record<string, unknown> | null) {
  return withGateSettings(buildDefaultDefinition('cr'), settings).steps.flatMap((step) =>
    step.kind === 'gate_cycle' ? [step.config] : [],
  );
}

function rowOf(gate: ReturnType<typeof gatesOf>[number]) {
  return {
    level: gate.levelId ?? null,
    producer: gate.producerActivityType,
    validators: gate.validatorsByLevel ?? gate.validatorActivityTypes,
    retryProducer: gate.retryProducer ?? null,
    onExhausted: gate.onExhausted,
    cycleBudget: gate.cycleBudget ?? null,
    maxCycles: gate.maxCycles,
    l1MaxCycles: gate.l1MaxCycles ?? null,
    maxCheckFailures: gate.maxCheckFailures ?? null,
  };
}

describe('the handoff every level but detailed design keeps', () => {
  it('pins each gate row and its limits under default settings', () => {
    const gates = gatesOf(null).filter((gate) => gate.levelId !== REPLACED_LEVEL);
    expect(gates.map((gate) => rowOf(gate))).toMatchSnapshot();
    for (const gate of gates) expect(gate).not.toHaveProperty('doerFlow');
  });

  it('pins the limits a change request freezes', () => {
    const gates = gatesOf({
      [REVIEW_MAX_CYCLES.key]: 7,
      [FINAL_REVIEW_MAX_CYCLES.key]: 4,
      [REVIEW_L1_MAX_CYCLES.key]: 2,
      [VERIFICATION_MAX_FAILURES.key]: 5,
    });
    expect(
      gates.map((gate) => [
        gate.levelId ?? gate.producerActivityType,
        gate.cycleBudget ?? null,
        gate.maxCycles,
        gate.l1MaxCycles,
        gate.maxCheckFailures,
      ]),
    ).toMatchSnapshot();
  });
});

describe('a stored step with no flow', () => {
  it('parses to a gate that names none', () => {
    const [step] = parseStepTable(
      [
        {
          stepIndex: 4,
          kind: 'gate_cycle',
          config: {
            producer_activity_type: 'detailed_design',
            validator_activity_types: ['detailed_design_review_l2'],
            max_cycles: 3,
            approval_policy: 'all',
            on_block: 'notify_human',
            on_exhausted: 'block',
          },
        },
      ],
      (index) => `old-${String(index)}`,
    );
    if (step?.kind !== 'gate_cycle') throw new Error('the stored row is a gate');
    expect(step.config).not.toHaveProperty('doerFlow');
    expect(step.config.validatorActivityTypes).toEqual(['detailed_design_review_l2']);
  });
});

const REVIEWS = [
  {
    activityType: 'design_review_l3',
    contract: 'design_review@1',
    producer: 'solution_architect',
  },
  {
    activityType: 'detailed_design_review_l3',
    contract: 'detailed_design_review@1',
    producer: 'detailed_design',
  },
] as const;

describe('a review that hands back to its doer', () => {
  it.each(REVIEWS)('pins the $activityType prompt, tools and verdict', async (review) => {
    const item = obligation('arch.storage', 1, 'must');
    const context = developerContext({
      activityType: review.activityType,
      activityRole: 'reviewer',
      structuredContract: review.contract,
      stepKey: 'review-1',
      stepParameters: { cycle: 1, revision: 1, assuranceLevel: 3, findingProtocol: 2 },
      priorOutputs: {
        [review.producer]: {
          summary: ['Preserve stored items'],
          payload: { files: [{ path: 'store.ts', change: 'Reuse the writer' }] },
          obligationLedger: { digest: ledgerDigestOf([item]), obligations: [item] },
          documentConformance: [
            { documentId: item.documentId, status: 'holds', locator: 'store.ts' },
          ],
        },
      },
    });
    const contract = await contractForRun(
      review.contract,
      context.changeRequestId,
      () => Promise.resolve(null),
      { findingProtocol: 2 },
    );
    expect(userMessageSections(context)).toMatchSnapshot('prompt');
    expect(contract.stepTools).toMatchSnapshot('tools');
    const attestation = attestationContextFor(
      context.priorOutputs,
      null,
      (path) => path === 'store.ts',
    );
    const codes = (verdict: string, upstreamConformance: unknown[]) =>
      obligationGateFindings(
        contract,
        { verdict, comments: [], conditions: [], upstreamConformance },
        { submittedBy: 'agent', attestation },
      ).map((finding) => finding.code);
    const confirmation = {
      documentId: item.documentId,
      obligationId: item.id,
      activityType: review.producer,
      assessment: 'confirmed' as const,
      reason: 'The existing store writer preserves the item.',
      locator: 'store.ts',
    };
    expect({
      approveWithout: codes('approve', []),
      approveConfirmed: codes('approve', [confirmation]),
      approveDisputed: codes('approve', [{ ...confirmation, assessment: 'disputed' }]),
    }).toMatchSnapshot('proof');
  });
});
