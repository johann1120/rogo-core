// The request-intake contract's payload IS the assessment the analyst
// submits (request-intake design §5.3) — one schema, owned by api-schemas,
// shared with the review surface and the session tools.

export {
  askOwnerSchema,
  recordDecisionSchema,
  type SubmitAssessmentInput,
  submitAssessmentSchema,
} from '@rogo/api-schemas';

export const REQUEST_INTAKE_CONTRACT_ID = 'request_intake@1';
