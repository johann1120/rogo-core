// What every intake store decides the same way
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4e): the order
// it reads questions and decisions in, which batch is waiting, what a lost
// approval claim answers, and how an answer given again keeps the one before.
// Pure, so the fake and the Prisma store cannot drift; the `IntakeStore`
// contract runs both.

import type {
  GivenAnswer,
  Intake,
  IntakeQuestion,
  ProposalVersion,
  QuestionAnswer,
} from '../types.js';

import type { ApprovalClaimOutcome } from './IntakeStore.port.js';

// Questions and decisions are numbered, Q1…Q12, and read in that order, not
// as strings sort them (Q10 before Q2).
export function compareNumberedIds(a: string, b: string): number {
  return numberOf(a) - numberOf(b) || a.localeCompare(b);
}

// The number after the letters: 12 of Q12. An id with none sorts last.
function numberOf(id: string): number {
  const n = Number.parseInt(id.replace(/^\D+/, ''), 10);
  return Number.isNaN(n) ? Number.MAX_SAFE_INTEGER : n;
}

export function compareQuestions(a: IntakeQuestion, b: IntakeQuestion): number {
  return a.batch - b.batch || compareNumberedIds(a.id, b.id);
}

// The latest batch while any of its questions is unanswered. An earlier batch
// left unanswered is not waiting: the analyst moved on when it asked the next.
export function waitingBatchOf(questions: readonly IntakeQuestion[]): IntakeQuestion[] | null {
  const latest = Math.max(0, ...questions.map((q) => q.batch));
  const batch = questions.filter((q) => q.batch === latest).toSorted(compareQuestions);
  return batch.some((q) => q.answer === null) ? batch : null;
}

// Whether a submitted version takes the intake to `submitted` (1.7): unguarded, or written against
// the owner's latest write.
export function submitTakes(
  intake: Pick<Intake, 'ownerRevision'>,
  consumedRevision: number | null | undefined,
): boolean {
  return consumedRevision == null || consumedRevision >= intake.ownerRevision;
}

// The statuses a submit never moves an intake out of (_plans/intake-reruns-and-ask-about-intake.md,
// 5.2): the person ended it (cancelled, closed — a restart cancels the one it replaces), it was
// approved, or an approve is running. A late submit from a run that outlived its intake keeps its
// version and moves nothing. `failed` is not fenced: an open slot's rules still guard it
// (`IntakeOpenError`), and a rerun claims it back to `drafting` before it launches.
const SUBMIT_FENCED: ReadonlySet<Intake['status']> = new Set([
  'cancelled',
  'closed',
  'approved',
  'approving',
]);

// Whether a submitted version moves the intake to `submitted`: not on an intake the person ended,
// and written against the owner's latest write (1.7).
export function submitMoves(
  intake: Pick<Intake, 'status' | 'ownerRevision'>,
  consumedRevision: number | null | undefined,
): boolean {
  return !SUBMIT_FENCED.has(intake.status) && submitTakes(intake, consumedRevision);
}

// Whether an approve of `version` may claim the intake now: it is `submitted` at that version, and
// that version was written against the owner's latest write.
export function claimTakes(
  intake: Pick<Intake, 'status' | 'submittedVersion' | 'ownerRevision'>,
  version: number,
  submitted: Pick<ProposalVersion, 'consumedRevision'> | null,
): boolean {
  return (
    intake.status === 'submitted' &&
    intake.submittedVersion === version &&
    submitTakes(intake, submitted?.consumedRevision)
  );
}

// What a claim that moved nothing answers, from the intake as it stands.
export function lostClaimOutcome(intake: Intake, version: number): ApprovalClaimOutcome {
  if (intake.status !== 'submitted' && intake.status !== 'approving') return 'not_submitted';
  if (intake.submittedVersion !== version) return 'stale';
  if (intake.status === 'submitted') return 'owner_wrote';
  // `submitted` at this version cannot lose the claim, so it is approving.
  return 'approving';
}

// The question with a new answer; the one it had goes onto its history.
export function answered(
  question: IntakeQuestion,
  answer: QuestionAnswer,
  by: string | null,
  at: Date,
): IntakeQuestion {
  const history: GivenAnswer[] =
    question.answer === null || question.answeredAt === null
      ? question.history
      : [
          ...question.history,
          {
            answer: question.answer,
            answeredBy: question.answeredBy,
            answeredAt: question.answeredAt,
          },
        ];
  return { ...question, answer, answeredBy: by, answeredAt: at, history };
}
