import type { StructuredContract } from '../structured-contract/contract.js';
import type { GateRefusal } from '../structured-contract/obligations.js';

export interface SubmissionWaiverOptions {
  recordId?: string;
  mode?: 'live' | 'finalize' | 'dry_run';
}
export interface PreparedSubmissionWaivers<C> {
  context: C;
  recordRefusal(refusal: GateRefusal): Promise<void>;
  accepted(): Promise<void>;
}
export interface ISubmissionWaivers {
  forCandidate<P, C>(
    contract: Pick<StructuredContract<P, C>, 'id'> & Partial<StructuredContract<P, C>>,
    context: C,
    payload: P,
    options: SubmissionWaiverOptions,
  ): Promise<PreparedSubmissionWaivers<C>>;
}
