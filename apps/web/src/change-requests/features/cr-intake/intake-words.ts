// The intake screen's words and states, pure
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4f "The
// intake"). The components render these; the rules live here, tested alone.

import type {
  IntakeCommentView,
  IntakeDecisionView,
  IntakeQuestionView,
  IntakeView,
  Proposal,
  ProposalDraft,
} from '@rogo/api-schemas';
import { countOf } from '@rogo/api-schemas/primitives';

// ── Progress ────────────────────────────────────────────────────────────────

export const PROGRESS_STEPS = ['Reading the code', 'Questions', 'Review', 'Approved'] as const;

// Which step the intake is on (0–3); 4 once approved, so every step reads done.
export function progressStep(
  intake: Pick<IntakeView, 'status'>,
  questions: readonly IntakeQuestionView[],
): number {
  switch (intake.status) {
    case 'reading': {
      return 0;
    }
    case 'asking': {
      return 1;
    }
    case 'drafting': {
      return questions.length > 0 ? 1 : 0;
    }
    case 'submitted':
    case 'approving': {
      return 2;
    }
    case 'approved': {
      return 4;
    }
    default: {
      return 2;
    }
  }
}

// ── The waiting batch ───────────────────────────────────────────────────────

// Every batch, in order, each with whether it is still waiting.
export function batchesOf(
  questions: readonly IntakeQuestionView[],
): { batch: number; questions: IntakeQuestionView[]; waiting: boolean }[] {
  const byBatch = new Map<number, IntakeQuestionView[]>();
  for (const question of questions) {
    byBatch.set(question.batch, [...(byBatch.get(question.batch) ?? []), question]);
  }
  const numbers = [...byBatch.keys()].toSorted((a, b) => a - b);
  const last = numbers.at(-1);
  return numbers.map((batch) => {
    const list = byBatch.get(batch) ?? [];
    return {
      batch,
      questions: list,
      waiting: batch === last && list.some((q) => q.answer === null),
    };
  });
}

// ── Whether anything runs ───────────────────────────────────────────────────

export interface RunWords {
  // Something works on it now: the page says so and offers nothing to press.
  readonly working: boolean;
  readonly words: string;
  // Whether "Run the analyst again" is offered.
  readonly rerun: boolean;
}

// The one rule for an intake the analyst owes a draft (`reading`, `drafting`) or one that failed
// (_plans/intake-reruns-and-ask-about-intake.md, 2.3): "working" only while its run is live —
// status is not run state. An intake read without its run (a list's) keeps its status's words.
export function runWords(intake: Pick<IntakeView, 'status' | 'run'>): RunWords {
  const doing = intake.status === 'reading' ? 'Reading the code' : 'Updating the proposal';
  const { run } = intake;
  if (intake.status === 'failed') {
    return { working: false, words: 'Failed', rerun: run?.live !== true };
  }
  if (run === undefined) return { working: true, words: doing, rerun: false };
  if (run.live) {
    return {
      working: true,
      words: run.state === 'queued' ? 'Waiting for the analyst to start' : doing,
      rerun: false,
    };
  }
  switch (run.state) {
    case 'unresponsive': {
      return { working: false, words: 'The analyst stopped responding', rerun: true };
    }
    case 'unavailable': {
      return { working: false, words: 'Could not tell whether the analyst runs', rerun: true };
    }
    default: {
      return { working: false, words: 'Nothing is running', rerun: true };
    }
  }
}

// ── In words: the intake's state ────────────────────────────────────────────

export function intakeStateWords(
  intake: Pick<IntakeView, 'status' | 'verdict' | 'approvedAt'> & Partial<Pick<IntakeView, 'run'>>,
  open?: { questionsWaiting: number; created?: readonly string[] },
): string {
  switch (intake.status) {
    case 'reading': {
      return runWords(intake).words;
    }
    case 'asking': {
      const n = open?.questionsWaiting ?? 0;
      return `${String(n)} question${n === 1 ? '' : 's'} waiting for you`;
    }
    case 'drafting': {
      return runWords(intake).words;
    }
    case 'submitted': {
      return intake.verdict === 'proceed' ? 'Ready for your review' : 'Its verdict waits for you';
    }
    case 'approving': {
      return 'Creating the change requests';
    }
    case 'approved': {
      const created = open?.created ?? [];
      return created.length === 0 ? 'Approved' : `Approved, created ${created.join(', ')}`;
    }
    case 'closed': {
      return 'Closed';
    }
    case 'cancelled': {
      return 'Cancelled';
    }
    case 'failed': {
      return 'Failed';
    }
  }
}

// ── The proposal's parts: needs you, changed by ─────────────────────────────

// The part a path names: `C1.R2` and `C1.R2-AC1` are C1's requirements.
export function partOf(path: string): string {
  const requirement = /^(C\d+)\.R\d+/.exec(path);
  if (requirement !== null) return `${requirement[1] ?? ''}.requirements`;
  return path;
}

export type PartState = { kind: 'needs' } | { kind: 'changed'; by: string } | null;

// What a part of the proposal shows beside its title: **Needs you** while a
// waiting question changes it; **Changed by …** when the latest version
// changed it, naming what the person did that changed it.
export function partState(
  part: string,
  ctx: {
    waiting: readonly IntakeQuestionView[];
    changed: readonly string[];
    questions: readonly IntakeQuestionView[];
    comments: readonly IntakeCommentView[];
  },
): PartState {
  if (ctx.waiting.some((q) => q.answer === null && q.affects.some((a) => partOf(a) === part))) {
    return { kind: 'needs' };
  }
  if (!ctx.changed.some((path) => partOf(path) === part)) return null;
  const answered = ctx.questions.findLast(
    (q) => q.answer !== null && q.affects.some((a) => partOf(a) === part),
  );
  if (answered !== undefined) return { kind: 'changed', by: `your answer to ${answered.id}` };
  if (ctx.comments.some((c) => c.anchor === part)) return { kind: 'changed', by: 'your comment' };
  return { kind: 'changed', by: 'the analyst' };
}

// ── The footer ──────────────────────────────────────────────────────────────

export interface ApproveWords {
  label: string;
  // What approving creates and accepts.
  creates: string;
  // For an Epic's plan: that approving starts none, who does, and what waits for what. Null for a
  // single change request, which approving starts.
  starts: string | null;
}

export function approveWords(
  proposal: Proposal,
  decisions: readonly Pick<IntakeDecisionView, 'source'>[],
  repositoryName: (id: string) => string,
): ApproveWords {
  const crs = proposal.changeRequests;
  const requirements = crs.reduce((n, cr) => n + cr.requirements.length, 0);
  const assumed = decisions.filter((d) => d.source === 'default').length;
  const first = crs[0];
  // An Epic's plan (several change requests are one: a Request, a Bug or Tech debt takes one)
  // starts none at approval (_plans/functional-areas/functional-area-hierarchy.md, 1.8).
  const epic = proposal.epicPlan !== undefined || crs.length > 1;
  const label =
    !epic && first !== undefined
      ? `Create CR on ${repositoryName(first.repositoryId)} and start design`
      : `Create ${countOf(crs.length, 'change request')}`;
  const creates =
    `Creates ${countOf(crs.length, 'change request')} with ${countOf(requirements, 'requirement')}` +
    (assumed > 0 ? `; accepts ${countOf(assumed, 'assumption')}` : '') +
    '.';
  if (!epic) return { label, creates, starts: null };
  const keys = new Set(crs.map((cr) => cr.key));
  const now = crs.filter((cr) => !cr.after.some((key) => keys.has(key))).map((cr) => cr.key);
  const waits = crs
    .filter((cr) => cr.after.some((key) => keys.has(key)))
    .map((cr) => `${cr.key} waits for ${cr.after.filter((key) => keys.has(key)).join(', ')}`);
  const waitWords = waits.length > 0 ? `; ${waits.join('; ')}` : '';
  const turn = now.length === 1 ? 'its turn comes' : 'their turn comes';
  const starts = `Approving starts nothing: the Dispatcher starts ${now.join(', ')} when ${turn}, or you do${waitWords}.`;
  return { label, creates, starts };
}

// ── The shape ───────────────────────────────────────────────────────────────

// The shape the person decided (_plans/intake-reruns-and-ask-about-intake.md, Phase 3): the
// decision `D-shape`, theirs or carried from an earlier intake of the work item. The analyst's
// verdict only suggests it. Null when they decided none.
export const SHAPE_DECISION_ID = 'D-shape';

export type OwnerShape = 'one' | 'epic';

export function ownerShapeOf(
  decisions: readonly Pick<IntakeDecisionView, 'id' | 'chosen' | 'source'>[],
): { shape: OwnerShape; carried: boolean } | null {
  const decision = decisions.find(
    (d) =>
      d.id === SHAPE_DECISION_ID &&
      (d.source === 'owner' || d.source === 'carried') &&
      (d.chosen === 'one' || d.chosen === 'epic'),
  );
  if (decision === undefined) return null;
  return {
    shape: decision.chosen === 'epic' ? 'epic' : 'one',
    carried: decision.source === 'carried',
  };
}

export function shapeWords(shape: OwnerShape): string {
  return shape === 'one' ? 'one change request' : 'it goes on as an Epic';
}

// How far each base has moved since it was read, for the ones that moved.
export function movedWords(
  moved: readonly { repositoryId: string; commits: number }[],
  pinned: Record<string, string>,
  repositoryName: (id: string) => string,
): string[] {
  return moved
    .filter((m) => m.commits > 0)
    .map((m) => {
      const sha = new Map(Object.entries(pinned)).get(m.repositoryId) ?? '';
      const n = m.commits;
      return `${repositoryName(m.repositoryId)} moved ${String(n)} commit${n === 1 ? '' : 's'} since ${sha.slice(0, 7)}`;
    });
}

// ── The draft, as the screen shows it ───────────────────────────────────────

// A submitted version is a whole proposal; a draft may leave any part out.
export function isWhole(proposal: ProposalDraft | Proposal | undefined): proposal is Proposal {
  return (
    proposal?.verdict?.outcome !== undefined &&
    Array.isArray(proposal.changeRequests) &&
    Array.isArray(proposal.decisions) &&
    Array.isArray(proposal.understood)
  );
}

// Each "Done when" line, and the CR and requirement that deliver it — or the
// scope.out entry that leaves it out, with its reason.
export function coverage(
  doneWhen: readonly { id: string; text: string }[],
  proposal: ProposalDraft,
): { id: string; text: string; by: string | null; out: string | null }[] {
  const crs = proposal.changeRequests ?? [];
  return doneWhen.map((line) => {
    for (const cr of crs) {
      const requirement = (cr.requirements ?? []).find((r) => r.derivedFrom === line.id);
      if (requirement !== undefined)
        return { ...line, by: `${cr.key} › ${requirement.id}`, out: null };
    }
    for (const cr of crs) {
      const out = (cr.scope?.out ?? []).find((entry) => entry.includes(line.id));
      if (out !== undefined) return { ...line, by: null, out };
    }
    return { ...line, by: null, out: null };
  });
}
