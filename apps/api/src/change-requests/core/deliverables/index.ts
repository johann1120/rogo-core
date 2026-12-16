// Git-derived done-ness — the layout, the formats, and the per-activity
// deliverable specs (_plans/git-derived-doneness.md).
export * from './layout.js';
export * from './markers.js';
export * from './produce.js';
export { resolveStepId } from './resolve-step-id.js';
export {
  assertDeliverableRoster,
  getDeliverableSpec,
  hasDeliverableSpec,
  listDeliverableActivityTypes,
  registerDeliverableSpec,
} from './roster.js';
export * from './spec.js';
export { bareSubmission, isDeliveryShaped } from './submission-file.js';
export * from './verdict.js';
