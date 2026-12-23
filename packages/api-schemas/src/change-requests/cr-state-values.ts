// Bundle-safe wire values shared by the schema boundary and Temporal's pure state transitions.
export const CR_STATE_SCHEMA_VERSION = 1;
export const CR_STATE_MAX_BYTES = 65_536;
export const CR_STATE_REJECTED_LIMIT = 20;
// The longest reason a declined integration keeps on its step entry (`crIntegrationDecisionSchema`).
export const CR_INTEGRATION_COMMENTS_MAX = 2000;
export const CR_PARK_KINDS = [
  'error',
  'gate_blocked',
  'no_verdict',
  'exhausted',
  'stepped_in',
  'session_cap',
  'closer',
  'environment',
  'verdict_wait',
  'ask_wait',
  'stop_point',
  'preview_wait',
] as const;
export const CR_STATE_INPUT_KINDS = [
  'resume',
  'grant_rounds',
  'decide_finding',
  'override',
  'verdict',
  'ask_answer',
  'carry_on',
  'redo',
  'stop_release',
  'pause',
  'unpause',
  'cancel',
  'preview_available',
  'session_cap',
  'step_in',
] as const;
