// The typed, in-memory view of one run record a rule check reads
// (_plans/cr-retro/run-analysis-service.md, 5.3): the record's `json` parts, and nothing else — no
// store, no blob, no clock (rule.rule-checks-are-pure). Values are the record's JSON: dates are ISO
// strings.

import type { CodeRefs, Gap, RecordKind } from '../../run-record/domain/manifest.js';
import type { JsonRow } from '../../run-record/domain/sources.js';

export interface AttemptView {
  // `<activityRecordId>#<attemptNumber>`.
  key: string;
  activityRecordId: string;
  attemptNumber: number;
  activityType: string;
  status: string;
  phaseId: string | null;
  stepKey: string | null;
  startedAt: string | null;
  completedAt: string | null;
  errorMessage: string | null;
  headAtStart: string | null;
  deliveredSha: string | null;
  deploySha: string | null;
  timing: JsonRow | null;
  caps: JsonRow | null;
  trigger: JsonRow | null;
  documentsDelivered: JsonRow | null;
  submitAttempts: number | null;
  submitRejections: unknown[] | null;
  inputData: JsonRow | null;
  outputData: JsonRow | null;
  // Exact, unambiguous ids captured in this sealed CR record, for saved read projections only.
  completionReferences?: ReadonlyMap<string, unknown>;
  sessions: JsonRow[];
  modelRequests: JsonRow[];
  turns: JsonRow[];
  comments: JsonRow[];
  tickets: { row: JsonRow; events: JsonRow[] }[];
  // The roles of this attempt's transcript parts and code bundle (their bytes are not in a view).
  transcriptRoles: string[];
  codeRole: string | null;
}

export interface RecordView {
  recordId: string;
  changeRequestId: string;
  crNumber: number;
  kind: RecordKind;
  asOf: string;
  crStatus: string | null;
  customerId: string | null;
  repositoryId: string | null;
  cr: JsonRow | null;
  org: JsonRow | null;
  requirements: string | null;
  // In the order they started.
  attempts: AttemptView[];
  phases: JsonRow[];
  redos: JsonRow[];
  redoHeads: { ref: string; sha: string }[];
  events: JsonRow[];
  intake: JsonRow | null;
  work: JsonRow | null;
  asked: JsonRow[];
  // The CR's review threads and review follow-ups (design-review-convergence 8.9), as the
  // `review_threads` part holds them (each thread read from the reviewer record that opened it,
  // with its `activityRecordId` and `runId`); null on a record made before the part.
  reviews: { threads: JsonRow[]; followUps: JsonRow[] } | null;
  // The CR's step-ins (04-join-any-session), as the `step_ins` part holds them; empty when it has
  // none (no part: nobody stepped in, or a record made before the part).
  stepIns: JsonRow[];
  // The CR's functional area list revisions (15-functional-domain-gates), as the
  // `functional_area_list` part holds them, oldest first; absent or empty when it has none (a CR
  // from before the list, or a record made before the part).
  functionalAreaList?: JsonRow[];
  gaps: Gap[];
  codeRefs: CodeRefs;
  partRoles: string[];
}
