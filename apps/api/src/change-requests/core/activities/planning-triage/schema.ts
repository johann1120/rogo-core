// Single-source re-export of this activity's wire schema
// (`packages/api-schemas/src/change-requests/design/planning-triage.ts`). The activity folder
// never re-declares a shape — one definition, imported by both the API
// surface and the contract.

export type { PlanningPhase, SubmitPlanningTriageInput } from '@rogo/api-schemas';
export { planningPhaseSchema, submitPlanningTriageSchema } from '@rogo/api-schemas';
