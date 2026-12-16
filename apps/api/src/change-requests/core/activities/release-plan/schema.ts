// Single-source re-export of this activity's wire schema
// (`packages/api-schemas/src/change-requests/planning/release-plan.ts`). The activity folder
// never re-declares a shape — one definition, imported by both the API
// surface and the contract.

export type {
  PlanStep,
  ReleasePlanDeviation,
  ReleasePlanFile,
  ReleasePlanPhase,
  StoredReleasePlan,
  SubmitReleasePlanInput,
} from '@rogo/api-schemas';
export {
  MIN_FILES_PER_PHASE,
  RELEASE_PLAN_PHASES_DESCRIBE,
  RELEASE_PLAN_SUBMIT_CAPS,
  releasePlanDeviationSchema,
  releasePlanFileSchema,
  releasePlanPhaseSchema,
  releasePlanSchemas,
  SPLIT_REASON_KINDS,
  stepSchema,
  submitReleasePlanSchema,
} from '@rogo/api-schemas';
