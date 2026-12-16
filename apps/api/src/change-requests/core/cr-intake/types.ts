// Change request intake's records as its store holds them
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4e, "Data").
//
// An intake is a record (decision 10): every proposal version, question,
// answer, changed answer, decision and comment is kept with who and when.
//
// Nothing here imports the wire shapes. The store keeps a proposal as the
// JSON the analyst posted, and the service parses it with `proposalSchema`
// at its edges. Each union below is a VarChar enum of the schema `change_requests`,
// backed by a `const` array the Prisma store checks every row against; the
// migration's CHECKs hold the same lists.

export const INTAKE_STATUSES = [
  'reading',
  'drafting',
  'asking',
  'submitted',
  'approving',
  'approved',
  'closed',
  'cancelled',
  'failed',
] as const;
export type IntakeStatus = (typeof INTAKE_STATUSES)[number];

// An intake in one of these is over, and no longer the work item's open one.
// The partial unique index that keeps one open intake per work item lists the
// same four (20260928020000_cr_intake): change them together.
export const CLOSED_INTAKE_STATUSES = [
  'approved',
  'closed',
  'cancelled',
  'failed',
] as const satisfies readonly IntakeStatus[];

export function isOpenIntakeStatus(status: IntakeStatus): boolean {
  return !(CLOSED_INTAKE_STATUSES as readonly IntakeStatus[]).includes(status);
}

// How it runs, from the resolved profile. There is no `user_session`: an
// intake has no step folder, branch or workflow for `/rogo-verdict` to deliver to.
export const INTAKE_MODES = ['auto_session', 'headless'] as const;
export type IntakeMode = (typeof INTAKE_MODES)[number];

// The kind an intake runs as: the work item's when it started, `epic` after
// it continued as an Epic's. An Initiative is never a source.
export const INTAKE_KINDS = ['request', 'bug', 'tech_debt', 'epic'] as const;
export type IntakeKindName = (typeof INTAKE_KINDS)[number];

// What an intake is for (stage 4, 9b): `shape` a work item into change requests, or `rework` an
// Epic's plan — its next version, keeping, restating or dropping each draft.
export const INTAKE_PURPOSES = ['shape', 'rework'] as const;
export type IntakePurpose = (typeof INTAKE_PURPOSES)[number];

// The submitted proposal's outcome.
export const INTAKE_VERDICTS = [
  'proceed',
  'needs_epic',
  'duplicate_of',
  'reject',
  'defer',
] as const;
export type IntakeVerdict = (typeof INTAKE_VERDICTS)[number];

// Where a decision's answer came from: the person, the code, the analyst's
// own choice, or an earlier intake of the same work item.
export const DECISION_SOURCES = ['owner', 'code', 'default', 'carried'] as const;
export type DecisionSource = (typeof DECISION_SOURCES)[number];

// Each of the work item's repositories at the commit the intake reads it at:
// repository id → sha.
export type PinnedCommits = Record<string, string>;

// A "Done when" line as the intake numbered it when it read the work item.
export interface DoneWhenLine {
  id: string; // DW1
  text: string;
}

// Outside production only: an agent the intake was started with for an
// activity, handed to the change requests it creates.
export interface IntakeAssignment {
  activityType: string;
  agentId: string;
}

// A proposal version as the analyst posted it: a draft (every field optional)
// or, when submitted, the whole proposal.
export type ProposalJson = Record<string, unknown>;

export interface Intake {
  id: string;
  customerId: string;
  workItemId: string;
  // 'RQ-22', as the work item was numbered when the intake last read it.
  workItemRef: string;
  kind: IntakeKindName;
  purpose: IntakePurpose;
  // A rework's reason; null otherwise.
  reason: string | null;
  // Why a `failed` intake failed (failures-always-visible 1.3); null otherwise.
  failureReason: string | null;
  // 1, 2… per work item.
  number: number;
  status: IntakeStatus;
  mode: IntakeMode;
  // 'cr-intake:<id>' while a session is open.
  sessionKey: string | null;
  pinned: PinnedCommits;
  doneWhen: DoneWhenLine[];
  // The work item's `updatedAt` when the intake read it.
  workItemVersion: Date;
  // A digest of what the intake read (its sections, "Done when" lines and
  // repositories); approve compares it to refuse WORK_ITEM_CHANGED.
  workItemDigest: string;
  assignments: IntakeAssignment[] | null;
  // Set by a submitted version, together.
  verdict: IntakeVerdict | null;
  submittedVersion: number | null;
  // How many owner writes it has taken (messages, comments, answers, a skip): a submitted proposal
  // records the one it was written against, and submit and approve compare
  // (_plans/intake-reruns-and-ask-about-intake.md, 1.7).
  ownerRevision: number;
  createdBy: string | null;
  approvedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  approvedAt: Date | null;
}

export interface ProposalVersion {
  intakeId: string;
  version: number;
  proposal: ProposalJson;
  // What changed from the version before: 'C1.requirements', 'C1.scope'.
  changed: string[];
  submitted: boolean;
  // The owner revision the run had read when it submitted this version; null: unguarded (a draft,
  // a hosted session's, or one from before 1.7).
  consumedRevision: number | null;
  createdAt: Date;
}

export interface QuestionOption {
  id: string;
  label: string;
  // What choosing it changes.
  detail: string;
  recommended?: boolean | undefined;
  // Why it is recommended.
  reason?: string | undefined;
}

// An option, the person's own words, or the recommendation as it stands.
export type QuestionAnswer = { optionId: string } | { text: string } | { useRecommendation: true };

// An answer with who gave it and when. A question's `history` holds the
// answers it had before its current one, oldest first.
export interface GivenAnswer {
  answer: QuestionAnswer;
  answeredBy: string | null;
  answeredAt: Date;
}

export type QuestionLevel = 'product' | 'technical';

export interface IntakeQuestion {
  intakeId: string;
  id: string; // Q1
  level: QuestionLevel;
  levelSetBy: string | null;
  batch: number;
  question: string;
  why: string;
  // What the answer changes: 'C1.R2', 'C1.scope', 'understood'.
  affects: string[];
  // A path and line in a pinned checkout.
  location: string | null;
  options: QuestionOption[];
  answer: QuestionAnswer | null;
  answeredBy: string | null;
  answeredAt: Date | null;
  history: GivenAnswer[];
  // The tool call that asked its batch, which the answers are handed back to.
  callId: string | null;
  // When it was last asked. What the person writes after it reaches the
  // analyst with the batch's answers.
  askedAt: Date;
}

export interface IntakeDecision {
  intakeId: string;
  id: string; // D1
  decision: string;
  chosen: string;
  reason: string;
  source: DecisionSource;
  questionId: string | null;
  location: string | null;
  // The owner revision an analyst's `record_owner_shape` was based on (`D-shape` only,
  // _plans/intake-reruns-and-ask-about-intake.md decision 2); null for every other decision.
  basedOnRevision: number | null;
}

export interface IntakeComment {
  id: string;
  intakeId: string;
  // 'C1.scope', 'decisions.D5', or 'message' for a plain message.
  anchor: string;
  text: string;
  by: string | null;
  createdAt: Date;
}

// A change request approving created, one per CR of the approved version.
export interface CreatedChangeRequest {
  intakeId: string;
  key: string; // C1
  position: number;
  repositoryId: string;
  title: string;
  changeRequestId: string | null;
  // Linked to the work item.
  linked: boolean;
  // When approve started it, if nothing came before it.
  startedAt: Date | null;
  createdAt: Date | null;
}
