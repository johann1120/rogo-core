// Pure, framework-free fold for the design-review surface — the unit-tested
// core, in the same shape as `agent-session/projection.ts`: no React, no
// fetch, no clock. `useDesignReview` owns the I/O and dispatches into this.
//
// The server is authoritative for what there is to review (the redline, the
// must-answer questions, a posted verdict). The DISPOSITIONS are the
// reviewer's own working state and live only here until the verdict POST
// carries them: the HTTP surface is deliberately two routes — read the state,
// post the verdict — so there is nowhere else for a half-formed opinion to go.
// That is a narrowing of web-review-surface §3, which sketched a per-verb
// route; the built API (design-review.routes.ts) always serves
// `disposition: null`, and inventing a client-side cache of a server field
// that does not exist would be worse than owning the state honestly.
//
// Progress is DERIVED (conventions.md "derive state, don't duplicate it"):
// there is no `done` counter anywhere in the state, only `dispositions`, and
// `progress()` counts it.

import type { DesignReviewVerdict, ReviewComment, ReviewCondition } from '@rogo/api-schemas';

import type { DesignReviewStatePayload, MustAnswerQuestion, RedlineSection } from './reviewTypes';

// req §20 — the four forced verbs. `accept` is one click; the other three
// carry a note, and that note is the section-anchored comment a `revise`
// verdict sends back (req §23).
export type DispositionVerb = 'accept' | 'edit' | 'question' | 'flag';

export interface SectionDisposition {
  readonly verb: DispositionVerb;
  // Empty for `accept`, required (enforced at the edge, see `noteRequired`)
  // for every other verb.
  readonly note: string;
}

export interface ReviewUiState {
  // Last server payload — authoritative for everything it carries.
  readonly review: DesignReviewStatePayload | null;
  readonly dispositions: Readonly<Record<string, SectionDisposition>>;
  readonly answers: Readonly<Record<string, string>>;
  // The verdict POST was accepted (202) — the bar shows a receipt, not verbs.
  readonly verdictPosted: boolean;
  readonly error: string | null;
}

export type ReviewAction =
  | { readonly kind: 'hydrate'; readonly review: DesignReviewStatePayload }
  | {
      readonly kind: 'dispositionSet';
      readonly sectionId: string;
      readonly disposition: SectionDisposition;
    }
  | { readonly kind: 'dispositionCleared'; readonly sectionId: string }
  | { readonly kind: 'answerSet'; readonly questionId: string; readonly text: string }
  | { readonly kind: 'verdictAccepted' }
  | { readonly kind: 'failed'; readonly message: string };

// The reviewer's landing document (req §22). Its sections are the summary
// card, not reviewable sections — dispositioning a summary of the other
// sections would be reviewing the same design twice.
export const SUMMARY_DOC = 'review-summary.md';

export function initialReviewState(): ReviewUiState {
  return { review: null, dispositions: {}, answers: {}, verdictPosted: false, error: null };
}

export function foldReview(state: ReviewUiState, action: ReviewAction): ReviewUiState {
  switch (action.kind) {
    case 'hydrate': {
      return hydrate(state, action.review);
    }
    case 'dispositionSet': {
      return {
        ...state,
        dispositions: { ...state.dispositions, [action.sectionId]: action.disposition },
      };
    }
    case 'dispositionCleared': {
      return { ...state, dispositions: withoutKey(state.dispositions, action.sectionId) };
    }
    case 'answerSet': {
      return { ...state, answers: { ...state.answers, [action.questionId]: action.text } };
    }
    case 'verdictAccepted': {
      return { ...state, verdictPosted: true, error: null };
    }
    default: {
      return { ...state, error: action.message };
    }
  }
}

// A hydrate carrying a NEW revision replaces the whole working set: the
// designer published a revision while the reviewer was reading, so every
// disposition was given against text that no longer exists. Within one
// revision the dispositions survive the poll, minus any section the payload
// no longer carries.
function hydrate(state: ReviewUiState, review: DesignReviewStatePayload): ReviewUiState {
  const sameRevision = state.review?.revisionId === review.revisionId;
  const serverAnswers = answersFromServer(review.mustAnswer);
  const ids = new Set(review.sections.map((section) => section.id));
  return {
    review,
    dispositions: sameRevision ? pickKeys(state.dispositions, ids) : {},
    // Local edits are client-ahead of the server within a revision, so they
    // win; a new revision falls back to whatever the server has on record.
    answers: sameRevision ? { ...serverAnswers, ...state.answers } : serverAnswers,
    verdictPosted: state.verdictPosted || review.verdict !== null,
    error: null,
  };
}

function answersFromServer(
  questions: readonly MustAnswerQuestion[],
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    questions.flatMap((question) =>
      question.answer === null ? [] : [[question.id, question.answer.text] as const],
    ),
  );
}

// ── selectors — computed on read, never stored ─────────────────────────────

export interface DispositionedSection {
  readonly section: RedlineSection;
  readonly disposition: SectionDisposition | null;
}

/** The landing card's sections (req §22): `review-summary.md`, in doc order. */
export function summarySections(state: ReviewUiState): readonly RedlineSection[] {
  return (state.review?.sections ?? []).filter((section) => section.doc === SUMMARY_DOC);
}

/** Everything the reviewer must disposition, with their verbs overlaid. */
export function reviewableSections(state: ReviewUiState): readonly DispositionedSection[] {
  return (state.review?.sections ?? [])
    .filter((section) => section.doc !== SUMMARY_DOC)
    .map((section) => ({ section, disposition: lookup(state.dispositions, section.id) ?? null }));
}

/** req §20 — "6 of 9 sections reviewed", derived from the dispositions alone. */
export function progress(state: ReviewUiState): { readonly done: number; readonly total: number } {
  const sections = reviewableSections(state);
  return {
    done: sections.filter((entry) => entry.disposition !== null).length,
    total: sections.length,
  };
}

/** The answers the reviewer has given, local edits over server record. */
export function mustAnswerResponses(state: ReviewUiState): DesignReviewVerdict['mustAnswer'] {
  return (state.review?.mustAnswer ?? []).flatMap((question) => {
    const answer = (lookup(state.answers, question.id) ?? '').trim();
    // A person's answer is one entry: it is what they typed, not a list a
    // model was asked to split — the same wrapping as a comment below.
    return answer === '' ? [] : [{ questionId: question.id, answer: [answer] }];
  });
}

export interface VerdictGates {
  readonly allDispositioned: boolean;
  readonly mustAnswered: boolean;
  readonly canApprove: boolean;
  readonly canApproveWithConditions: boolean;
  readonly canRevise: boolean;
  // Rendered inline under the disabled buttons: a gate that only greys out is
  // a gate that does not explain itself.
  readonly blockedReasons: readonly string[];
}

export function verdictGates(state: ReviewUiState): VerdictGates {
  const sections = reviewableSections(state);
  const open = sections.filter((entry) => entry.disposition === null).length;
  const unanswered = (state.review?.mustAnswer ?? []).length - mustAnswerResponses(state).length;
  const allDispositioned = sections.length > 0 && open === 0;
  const mustAnswered = unanswered === 0;
  const objections = sections.some((entry) => entry.disposition?.verb !== 'accept');
  const live = !state.verdictPosted;
  return {
    allDispositioned,
    mustAnswered,
    canApprove: live && allDispositioned && mustAnswered && !objections,
    canApproveWithConditions: live && allDispositioned && mustAnswered,
    // req §21 — the must-answers gate APPROVAL, not revision: a reviewer may
    // send the design back without doing the author's homework first.
    canRevise: live && allDispositioned && objections,
    blockedReasons: blockedReasons({ sections: sections.length, open, unanswered, objections }),
  };
}

function blockedReasons(input: {
  readonly sections: number;
  readonly open: number;
  readonly unanswered: number;
  readonly objections: boolean;
}): readonly string[] {
  if (input.sections === 0) return ['no design sections to review yet'];
  const reasons: string[] = [];
  if (input.open > 0) reasons.push(`${String(input.open)} section(s) not yet reviewed`);
  if (input.unanswered > 0) {
    reasons.push(`${String(input.unanswered)} must-answer question(s) unanswered`);
  }
  if (input.open === 0 && !input.objections) {
    reasons.push('every section is accepted — nothing to send back');
  }
  return reasons;
}

// An `edit` and a `flag` both mean "not as it stands"; a `question` means
// "explain this". `suggestion` is not something this surface can produce —
// the four verbs do not include a non-binding one.
const COMMENT_KIND: Record<DispositionVerb, ReviewComment['kind']> = {
  accept: 'suggestion',
  edit: 'must_fix',
  question: 'question',
  flag: 'must_fix',
};

/** req §23 — every non-accept note, as the structured comments a revise sends. */
export function prefilledReviseComments(state: ReviewUiState): readonly ReviewComment[] {
  return objectionNotes(state).map((entry, index) => ({
    id: `c${String(index + 1)}`,
    doc: entry.section.doc,
    sectionId: entry.section.id,
    // A person's note is one entry: it is what they typed, not a list a model
    // was asked to split.
    comment: [entry.note],
    kind: COMMENT_KIND[entry.verb],
  }));
}

/** The same notes, as the conditions an approve-with-conditions starts from. */
export function prefilledConditions(state: ReviewUiState): readonly ReviewCondition[] {
  return objectionNotes(state).map((entry, index) => ({
    id: `cond-${String(index + 1)}`,
    condition: entry.note,
    checkAt: 'final_review' as const,
  }));
}

function objectionNotes(state: ReviewUiState): readonly {
  readonly section: RedlineSection;
  readonly verb: DispositionVerb;
  readonly note: string;
}[] {
  return reviewableSections(state).flatMap((entry) => {
    const disposition = entry.disposition;
    if (disposition === null || disposition.verb === 'accept') return [];
    return [{ section: entry.section, verb: disposition.verb, note: disposition.note }];
  });
}

/** Assemble the POST body. Throws only if called before the state loaded. */
export function buildVerdict(
  state: ReviewUiState,
  verdict: DesignReviewVerdict['verdict'],
  extras: {
    readonly conditions?: readonly ReviewCondition[];
    readonly comments?: readonly ReviewComment[];
  } = {},
): DesignReviewVerdict {
  const review = state.review;
  if (review === null) throw new Error('cannot build a verdict before the review state loads');
  return {
    verdict,
    revisionId: review.revisionId,
    conditions: verdict === 'approve_with_conditions' ? [...(extras.conditions ?? [])] : [],
    comments: verdict === 'revise' ? [...(extras.comments ?? [])] : [],
    mustAnswer: mustAnswerResponses(state),
    // Document-conformance rows are the AGENT's obligation (doc-catalog
    // Phase 5); a human verdict from the review UI carries none — deferred
    // with the rest of the doc-catalog UI surfacing. Same for the attestation
    // of the producer's rows (audit-pipeline Phase 7): the surface shows no
    // producer rows yet, so a person attests nothing.
    documentConformance: [],
    upstreamConformance: [],
  };
}

/** Every verb except `accept` needs the reviewer to say what they mean. */
export function noteRequired(verb: DispositionVerb): boolean {
  return verb !== 'accept';
}

// ── record helpers (own-property only: section ids come off the wire) ───────

function lookup<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  // eslint-disable-next-line security/detect-object-injection -- guarded by hasOwn, so an inherited key cannot be reached
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function pickKeys<T>(
  record: Readonly<Record<string, T>>,
  keep: ReadonlySet<string>,
): Readonly<Record<string, T>> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => keep.has(key)));
}

function withoutKey<T>(
  record: Readonly<Record<string, T>>,
  drop: string,
): Readonly<Record<string, T>> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => key !== drop));
}
