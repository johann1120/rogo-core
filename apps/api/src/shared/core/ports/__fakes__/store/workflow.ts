// What `FakeWorkflowEngine` records about the workflows a test started —
// `api-test-kit`.

import type { CrWorkflowInput } from '../../../../../change-requests/core/domain/inputs.js';

export interface StartedWorkflowRecord {
  workflowId: string;
  input: CrWorkflowInput;
  startedAt: Date;
}

export interface SentSignalRecord {
  workflowId: string;
  signal: string;
  args: unknown[];
}
