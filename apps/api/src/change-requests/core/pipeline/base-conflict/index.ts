// A merge conflict with the change request's target branch (_plans/merge-conflict-with-main.md):
// the only import surface outside `core/pipeline`.

export { type AppliedMerge, type ApplyMergeInput, applyMergeResolution } from './apply.js';
export { assertBaseMergeable, type BaseMergeableInput } from './assert.js';
export {
  MERGE_CONFLICT_TARGET,
  mergeConflictChatSubjects,
  mergeConflictChatTools,
  mergeConflictRepositoriesOf,
} from './chat-tools.js';
export {
  conflictKey,
  MERGE_RESOLUTION_ACTIVITY,
  mergeResolutionContract,
} from './contract.js';
export {
  type DecideConflictInput,
  decideConflict,
  proposeAgain,
  readBaseConflictView,
} from './decide.js';
export {
  BaseConflictChangedError,
  BaseConflictError,
  BaseUncheckedError,
  ConflictDecisionRefusedError,
  ConflictNotFoundError,
  NotParkedOnBaseConflictError,
  ProposalNotFailedError,
  UndecidedConflictsError,
} from './errors.js';
export {
  ConflictProposer,
  type ConflictProposerDeps,
  MERGE_RESOLUTION_FEATURE,
  type ProposeOutcome,
} from './propose.js';
