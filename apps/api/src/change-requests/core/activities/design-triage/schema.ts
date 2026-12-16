// Single-source re-export of this activity's wire schema
// (`packages/api-schemas/src/change-requests/design/triage.ts`). The activity folder never
// re-declares a shape — one definition, imported by both the API surface and
// the contract.

export type {
  AreaRigorReading,
  DesignDepth,
  DesignTriageRouting,
  MustCoverItem,
  RequesterQuestion,
  RequiredAnalysis,
  ScopeProposal,
  SubmitDesignTriageInput,
  TriageRisk,
} from '@rogo/api-schemas';
export {
  ANALYSIS_KINDS,
  ANALYSIS_PAYLOAD_KEY,
  submitDesignTriageSchema,
} from '@rogo/api-schemas';
