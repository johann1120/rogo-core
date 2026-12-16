// Bounded inventory. Domain adapters retain ownership of proof; these declarations own its use.
import type {
  CompletionCondition,
  CompletionEvidence,
  CompletionSource,
  CompletionTransition,
} from '@rogo/api-schemas';

export const COMPLETION_POLICY_REVISION = 'completion-v1';

export interface CompletionSourceDeclaration {
  readonly source: CompletionSource;
  readonly adapter: string;
  readonly transitions: readonly CompletionTransition[];
  readonly proof: readonly CompletionCondition['proof'][];
}

export const COMPLETION_SOURCES: readonly CompletionSourceDeclaration[] = [
  {
    source: 'requirement',
    adapter: 'requirement-specs',
    transitions: ['record_submission', 'approve_delivery', 'close_phase', 'approve_aggregate'],
    proof: ['execution', 'inspection', 'analysis'],
  },
  {
    source: 'obligation',
    adapter: 'recorded-checks',
    transitions: ['record_submission', 'approve_delivery', 'close_phase', 'approve_aggregate'],
    proof: ['attestation', 'inspection'],
  },
  {
    source: 'plan',
    adapter: 'final-steps',
    transitions: ['finish_attempt', 'approve_delivery', 'close_phase', 'approve_aggregate'],
    proof: ['final_status', 'analysis'],
  },
  {
    source: 'verification',
    adapter: 'verification-policy',
    transitions: ['finish_attempt', 'approve_delivery', 'close_phase', 'approve_aggregate'],
    proof: ['execution'],
  },
  {
    source: 'scope',
    adapter: 'scope-facts',
    transitions: [
      'record_submission',
      'finish_attempt',
      'approve_delivery',
      'close_phase',
      'approve_aggregate',
    ],
    proof: ['inspection'],
  },
  {
    source: 'authorization',
    adapter: 'person-authorization',
    transitions: ['record_submission', 'approve_delivery', 'close_phase', 'approve_aggregate'],
    proof: ['authorization'],
  },
];

/** Optional capability: a source adapter prepares facts, never decides the transition. */
export interface CompletionSourceAdapter<T> {
  readonly declaration: CompletionSourceDeclaration;
  prepare(input: T): { conditions: CompletionCondition[]; evidence: CompletionEvidence[] };
}

export type CompletionDeclaration = import('@rogo/api-schemas').CompletionDeclaration;

export const DOCUMENT_COMPLETION: CompletionDeclaration = {
  revision: COMPLETION_POLICY_REVISION,
  sources: ['requirement', 'obligation', 'authorization'],
};

export const WORK_COMPLETION: CompletionDeclaration = {
  revision: COMPLETION_POLICY_REVISION,
  sources: COMPLETION_SOURCES.map((entry) => entry.source),
};
