// Single-source re-export of this activity's wire schemas
// (`packages/api-schemas/src/change-requests/design/solution-design.ts`). The activity folder
// never re-declares a shape — one definition, imported by both the API
// surface and the contract.

export type {
  Citation,
  ContradictionFlag,
  DesignInterface,
  MapProposal,
  MapProposalAdd,
  MapProposalAmend,
  RecordDesignDecisionInput,
  ReviseDesignInput,
  SolutionDesignDraft,
  SubmitDesignInput,
} from '@rogo/api-schemas';
export {
  citationSchema,
  designAlternativeSchema,
  designAnalysesSchema,
  designRiskSchema,
  failureCellSchema,
  mapProposalSchema,
  recordDesignDecisionSchema,
  reviseDesignSchema,
  solutionDesignDraftSchema,
  storedSubmitDesignSchema,
  submitDesignSchema,
  submitDesignSchemaFor,
  UNMAPPED_AREA,
} from '@rogo/api-schemas';
