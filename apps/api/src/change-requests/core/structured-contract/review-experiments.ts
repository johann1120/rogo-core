import type { StructuredContract } from './contract.js';

export function withReviewExperiments<P, C>(
  contract: StructuredContract<P, C>,
): StructuredContract<P, C> {
  return {
    ...contract,
    asksAboutRuns: true,
    stepTools: [
      ...new Set([
        ...(contract.stepTools ?? []),
        'list_files',
        'search_files',
        'diff',
        'changes',
        'spec_files',
        'verification_facts',
        'check_claims',
        'preview_document',
        'check_environment',
        'base_checks',
        'run_experiment',
      ]),
    ],
  };
}
