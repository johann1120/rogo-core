// Everything the design-review surface reads, derived from what the design
// stage already persisted (web-review-surface §3, machinery §5.3, §5.5a).
//
// Pure on purpose: the route validates and serialises, and every judgement it
// would otherwise make — which activity record is revision N, which three
// questions block approval, which requirement is covered by which component —
// is a function of persisted output, so the same CR always yields the same
// payload and the whole thing is testable without an HTTP call.
//
// Nothing here re-parses markdown. The alternatives table and the
// traceability rows come from the STRUCTURED design payload; the prose comes
// from `renderedDocuments`. Re-deriving structure from rendered text is how
// the two drift.

import { SOLUTION_DESIGN_DELIVERY } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

import type { ArchitectDelivery } from '../doer-reviewer/contract.js';
import { readDoerDelivery } from '../doer-reviewer/delivery.js';
import { isPanelMember } from '../domain/activity-panel.js';
import { adoptedAssumptionsOf } from '../domain/adopted-assumptions.js';

const DESIGN_ACTIVITY_TYPE = 'solution_architect';
const TRIAGE_ACTIVITY_TYPE = 'design_triage';

// req §21 — three is the cap the surface renders and the cap the reviewer can
// realistically answer before approving.
export const MUST_ANSWER_LIMIT = 3;

export interface DesignRecordLike {
  id: string;
  activityType: string;
  // Read for the panel seat only: a design panel member's record is no revision.
  inputData?: Record<string, unknown> | null;
  outputData: Record<string, unknown> | null;
  createdAt: Date;
}

export interface DesignRevision {
  // The producer cycle the reviewer saw (req §18). Cycle 1 is the initial
  // design; each revise turn files a fresh record, so ordinal position in the
  // lineage IS the revision number — no new storage concept (machinery §5.3).
  revisionId: number;
  activityRecordId: string;
  renderedDocuments: Record<string, string>;
  payload: Record<string, unknown>;
}

// Only records that actually rendered a document set count as revisions: a
// design run that crashed before submit produced nothing to review, and
// numbering it would make revision 3 the second thing anyone ever saw.
// A design panel member's record renders its documents too, under its own step folder
// (_plans/mvp-rework/09-design-panel.md), but what the review reads is the consolidator's
// design: a member is no revision, or a panel's first design would be revision 3 here while the
// review's gate, told the cycle, holds it as revision 1.
//
// `producer`: whose revisions — the architect's high-level design, or the detailed design
// (_plans/mvp-rework/07-design-split.md), each numbered on its own.
export function designRevisions(
  records: readonly DesignRecordLike[],
  producer: string = DESIGN_ACTIVITY_TYPE,
): DesignRevision[] {
  return records
    .filter((record) => record.activityType === producer && !isPanelMember(record.inputData))
    .toSorted(byCreatedAtThenId)
    .flatMap((record) => {
      const rendered = renderedDocumentsOf(record.outputData);
      return rendered === null ? [] : [{ record, rendered }];
    })
    .map(({ record, rendered }, index) => ({
      revisionId: index + 1,
      activityRecordId: record.id,
      renderedDocuments: rendered,
      payload: asRecord(designerDeliveryOf(record.outputData)?.read.payloads.stored) ?? {},
    }));
}

function byCreatedAtThenId(a: DesignRecordLike, b: DesignRecordLike): number {
  const byTime = a.createdAt.getTime() - b.createdAt.getTime();
  // Two records created in the same millisecond still need one stable order,
  // or the revision numbers would shuffle between requests.
  return byTime === 0 ? a.id.localeCompare(b.id) : byTime;
}

// A design record read as the designer pair's delivery (both designer contracts declare the same
// delivered fields).
function designerDeliveryOf(
  outputData: Record<string, unknown> | null,
): Pick<ArchitectDelivery, 'read' | 'delivered'> | null {
  return outputData === null
    ? null
    : readDoerDelivery(outputData, { extension: SOLUTION_DESIGN_DELIVERY, side: 'doer' });
}

function renderedDocumentsOf(
  outputData: Record<string, unknown> | null,
): Record<string, string> | null {
  const rendered = asRecord(designerDeliveryOf(outputData)?.delivered.renderedDocuments);
  if (rendered === null) return null;
  const entries = Object.entries(rendered).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string',
  );
  return entries.length === 0 ? null : Object.fromEntries(entries);
}

// ── must-answer questions (req §21, machinery §5.5a) ───────────────────────

export interface MustAnswerQuestion {
  id: string;
  question: string;
  context: string | null;
  answer: { text: string; answeredAt: string | null } | null;
}

export interface MustAnswerInput {
  designPayload: Record<string, unknown>;
  triageOutput: Record<string, unknown> | null;
  // A verdict's answers: one fact per entry since 2026-09-25 (read through the
  // stored schema, which upgrades an older string).
  answers: readonly { questionId: string; answer: readonly string[] }[];
  answeredAt: string | null;
}

// Deterministic selection, so the same inputs put the same three questions in
// front of the reviewer on every poll: the design's own blocking questions
// first, then whatever the triage wanted the requester to settle, then the
// design's remaining questions in payload order.
//
// A requester question Rogo adopted — non-blocking, with the assumption the
// triage stated — is not in the pool (pipeline-efficiency #13): it is
// answered, and a reviewer who thinks the assumption is wrong comments on the
// design's Assumptions section, where it is listed. A blocking one stays.
export function selectMustAnswer(input: MustAnswerInput): MustAnswerQuestion[] {
  const design = designOpenQuestions(input.designPayload);
  // The surface edits an answer as ONE text, so the facts read back joined.
  const answers = new Map(
    input.answers.map((entry) => [entry.questionId, entry.answer.join(' ')] as const),
  );
  const pool = [
    ...design.filter((question) => question.blocking),
    ...triageRequesterQuestions(input.triageOutput),
    ...design.filter((question) => !question.blocking),
  ];
  return pool.slice(0, MUST_ANSWER_LIMIT).map((question) => {
    const text = answers.get(question.id);
    return {
      id: question.id,
      question: question.question,
      context: question.context,
      answer: text === undefined ? null : { text, answeredAt: input.answeredAt },
    };
  });
}

// The prefixes a must-answer id is stamped with: the design's own open
// questions are positional (`dq-2`), a triage question keeps the triage's id
// behind its prefix (`tq-PR1`).
const DESIGN_QUESTION_PREFIX = 'dq-';
const TRIAGE_QUESTION_PREFIX = 'tq-';

// An answer's question id as a reviewer may write it, brought to the id
// `selectMustAnswer` stamped (pipeline-efficiency #1f). A reviewer that read
// the triage's `PR1` answers `PR1`, and the approval was refused as leaving
// `tq-PR1` unanswered. The id resolves only when exactly one must-answer id
// reads the same, ignoring case, as sent or with its stamped prefix dropped;
// anything else — an id the reviewer made up, one two questions share — comes
// back as sent, for the gate to refuse.
//
// A sent id with no letter in it never repairs: `1` may be `dq-1` or the first
// question in the list, and a list position is not an id.
export function normaliseQuestionId(sent: string, mustAnswerIds: readonly string[]): string {
  if (mustAnswerIds.includes(sent) || !/[a-z]/iu.test(sent)) return sent;
  const wanted = sent.trim().toLowerCase();
  const matches = mustAnswerIds.filter(
    (id) => id.toLowerCase() === wanted || unstamped(id).toLowerCase() === wanted,
  );
  return matches.length === 1 ? (matches[0] ?? sent) : sent;
}

// Whether an answer's question id names a requester question Rogo adopted
// (pipeline-efficiency #13): the triage's own id (`fr1`) as sent, or with the
// `tq-` stamp it carried while it was a must-answer question, in any case.
// Exact otherwise — a near miss is not an adopted question.
export function namesAdoptedQuestion(sent: string, adoptedIds: readonly string[]): boolean {
  const wanted = sent.trim().toLowerCase();
  return adoptedIds.some((id) => {
    const own = id.toLowerCase();
    return own === wanted || `${TRIAGE_QUESTION_PREFIX}${own}` === wanted;
  });
}

function unstamped(id: string): string {
  for (const prefix of [DESIGN_QUESTION_PREFIX, TRIAGE_QUESTION_PREFIX]) {
    if (id.startsWith(prefix)) return id.slice(prefix.length);
  }
  return id;
}

interface CandidateQuestion {
  id: string;
  question: string;
  context: string | null;
  blocking: boolean;
}

// The design's open questions carry no id of their own (they are positional
// in the payload), so the id is stamped from that position — stable for as
// long as the payload is, which is the life of the revision.
function designOpenQuestions(payload: Record<string, unknown>): CandidateQuestion[] {
  return asArray(payload['openQuestions']).flatMap((entry, index) => {
    const question = asRecord(entry);
    const text = asString(question?.['question']);
    if (text === null) return [];
    return [
      {
        id: `${DESIGN_QUESTION_PREFIX}${String(index + 1)}`,
        question: text,
        context: asString(question?.['requirementId']),
        blocking: question?.['blocking'] === true,
      },
    ];
  });
}

function triageRequesterQuestions(
  triageOutput: Record<string, unknown> | null,
): CandidateQuestion[] {
  const questions = asRecord(asRecord(triageOutput?.['payload'])?.['questions']);
  const adopted = new Set(adoptedAssumptionsOf(triageOutput).map((entry) => entry.questionId));
  return asArray(questions?.['forRequester']).flatMap((entry) => {
    const question = asRecord(entry);
    const id = asString(question?.['id']);
    const text = asString(question?.['question']);
    if (id === null || text === null) return [];
    const blocking = question?.['blocking'] === true;
    if (!blocking && adopted.has(id.trim())) return [];
    return [
      {
        id: `${TRIAGE_QUESTION_PREFIX}${id}`,
        question: text,
        context: asString(question?.['context']),
        blocking,
      },
    ];
  });
}

// ── alternatives + traceability (from the structured payload) ──────────────

export interface TraceabilityRow {
  requirementId: string;
  components: string[];
  verification: { method: string; shape: string; strategy: string }[];
}

export interface Traceability {
  rows: TraceabilityRow[];
  // A high-level design's verification is the detailed design's (_plans/mvp-rework/07-design-split.md):
  // where to read it. Absent for a whole design.
  verificationIn?: string;
  notAddressed: { id: string; reason: string }[];
  derivedRequirements: { id: string; statement: string[]; fromDecisionId: string }[];
}

// The coverage answer req §13 wants, computed from the payload rather than
// asserted by it: a requirement is covered when a component claims it, and
// verified when a verification entry names it. A row with an empty
// `components` list is a requirement the design only promised to test.
//
// A high-level design writes no verification (design-levels-adoption 5.2): its requirements are
// verified in the detailed design, so its rows read the detailed design's `verification` —
// `detailed`, the detailed design's payload, once one is delivered; none before. A whole design
// (from before the split) reads its own.
export function traceabilityOf(
  payload: Record<string, unknown>,
  detailed?: Record<string, unknown> | null,
): Traceability {
  const components = componentSatisfactions(payload);
  const highLevel = payload['altitude'] === 'high';
  const verification = verificationEntries(highLevel ? (detailed ?? {}) : payload);
  const ids = new Set([
    ...components.flatMap((component) => component.satisfies),
    ...verification.map((entry) => entry.requirementId),
  ]);
  return {
    ...(highLevel && { verificationIn: 'detailed-design.md#Verification' }),
    rows: [...ids]
      .toSorted((a, b) => a.localeCompare(b))
      .map((requirementId) => ({
        requirementId,
        components: components
          .filter((component) => component.satisfies.includes(requirementId))
          .map((component) => component.name),
        verification: verification
          .filter((entry) => entry.requirementId === requirementId)
          .map(({ method, shape, strategy }) => ({ method, shape, strategy })),
      })),
    notAddressed: asArray(payload['notAddressed']).flatMap((entry) => {
      const row = asRecord(entry);
      const id = asString(row?.['id']);
      return id === null ? [] : [{ id, reason: asString(row?.['reason']) ?? '' }];
    }),
    derivedRequirements: asArray(payload['derivedRequirements']).flatMap((entry) => {
      const row = asRecord(entry);
      const id = asString(row?.['id']);
      if (id === null) return [];
      return [
        {
          id,
          statement: asArray(row?.['statement']).flatMap((entry) => {
            const text = asString(entry);
            return text === null ? [] : [text];
          }),
          fromDecisionId: asString(row?.['fromDecisionId']) ?? '',
        },
      ];
    }),
  };
}

function componentSatisfactions(
  payload: Record<string, unknown>,
): { name: string; satisfies: string[] }[] {
  return asArray(payload['components']).flatMap((entry) => {
    const component = asRecord(entry);
    const name = asString(component?.['name']);
    if (name === null) return [];
    const satisfies = asArray(component?.['satisfies']).flatMap((id) => {
      const value = asString(id);
      return value === null ? [] : [value];
    });
    return [{ name, satisfies }];
  });
}

function verificationEntries(
  payload: Record<string, unknown>,
): { requirementId: string; method: string; shape: string; strategy: string }[] {
  return asArray(payload['verification']).flatMap((entry) => {
    const row = asRecord(entry);
    const requirementId = asString(row?.['requirementId']);
    if (requirementId === null) return [];
    return [
      {
        requirementId,
        method: asString(row?.['method']) ?? '',
        shape: asString(row?.['shape']) ?? '',
        strategy: asString(row?.['strategy']) ?? '',
      },
    ];
  });
}

// A detailed design's coverage (_plans/mvp-rework/07-design-split.md): its files stand where a
// design's components do — each requirement a file satisfies, and how each is verified.
export function detailedTraceabilityOf(payload: Record<string, unknown>): Traceability {
  const files = asArray(payload['files']).flatMap((entry) => {
    const file = asRecord(entry);
    const path = asString(file?.['path']);
    return path === null ? [] : [{ name: path, satisfies: file?.['satisfies'] }];
  });
  return traceabilityOf({ ...payload, components: files });
}

// Passed through, never re-parsed: the trade table renders the structured
// alternatives the designer submitted (web-review-surface §1 item 4).
export function alternativesOf(payload: Record<string, unknown>): unknown[] {
  return asArray(payload['alternatives']);
}

// ── the high-level design (from the structured payload) ────────────────────

// Everything the web's high-level design view reads from a design
// (_plans/high-level-design/plan.md, 8.1): `highLevel` itself, and the parent
// fields its views draw from. Views name components only by key, so
// `highLevel` alone could not draw; the components' names, areas and kinds,
// the goals, non-goals, decisions and risks come with it. Optional fields are
// omitted when absent, never sent as null.
export interface HighLevelDesignSource {
  highLevel: unknown;
  components: {
    key?: string;
    name: string;
    change: string;
    areas?: string[];
    kind?: string;
    responsibility?: string[];
  }[];
  goals: string[];
  nonGoals: string[];
  decisions: { title: string; decision: string }[];
  risks: { risk: string; mitigation?: string }[];
}

// Picked from the revision under review; null for a design without a
// high-level design (one recorded before it existed). `highLevel` is passed
// through unparsed, like the alternatives: the view parses it.
export function highLevelDesignOf(payload: Record<string, unknown>): HighLevelDesignSource | null {
  const highLevel = payload['highLevel'];
  if (highLevel === undefined || highLevel === null) return null;
  return {
    highLevel,
    components: asArray(payload['components']).flatMap((entry) => {
      const component = asRecord(entry);
      const name = asString(component?.['name']);
      if (component === null || name === null) return [];
      const key = asString(component['key']);
      const kind = asString(component['kind']);
      const areas = stringsOf(component['areas']);
      const responsibility = stringsOf(component['responsibility']);
      return [
        {
          ...(key !== null && { key }),
          name,
          change: asString(component['change']) ?? '',
          ...(areas.length > 0 && { areas }),
          ...(kind !== null && { kind }),
          ...(responsibility.length > 0 && { responsibility }),
        },
      ];
    }),
    goals: stringsOf(payload['goals']),
    nonGoals: stringsOf(payload['nonGoals']),
    decisions: asArray(payload['decisions']).flatMap((entry) => {
      const row = asRecord(entry);
      const title = asString(row?.['title']);
      const decision = asString(row?.['decision']);
      if (title === null && decision === null) return [];
      return [{ title: title ?? '', decision: decision ?? '' }];
    }),
    risks: asArray(payload['risks']).flatMap((entry) => {
      const row = asRecord(entry);
      const risk = asString(row?.['risk']);
      if (risk === null) return [];
      const mitigation = asString(row?.['mitigation']);
      return [{ risk, ...(mitigation !== null && { mitigation }) }];
    }),
  };
}

function stringsOf(value: unknown): string[] {
  return asArray(value).flatMap((entry) => {
    const text = asString(entry);
    return text === null ? [] : [text];
  });
}

// ── the prior-output activity types this surface reads ─────────────────────

export const DESIGN_REVIEW_SOURCES = {
  design: DESIGN_ACTIVITY_TYPE,
  triage: TRIAGE_ACTIVITY_TYPE,
  // Where a high-level design's verification is read (design-levels-adoption 5.2).
  detailed: 'detailed_design',
} as const;

// The design a review contract reviews, by contract id (_plans/mvp-rework/07-design-split.md): the
// architect's high-level design, or the detailed design. A reviewer type's definition names its
// contract, so a ticket's activity type resolves to the design its surface shows.
const PRODUCER_BY_REVIEW_CONTRACT: ReadonlyMap<string, string> = new Map([
  ['design_review@1', DESIGN_ACTIVITY_TYPE],
  ['detailed_design_review@1', 'detailed_design'],
]);

/** The design a review contract reviews; the architect's for any other. */
export function designReviewProducer(reviewContract: string | null | undefined): string {
  return PRODUCER_BY_REVIEW_CONTRACT.get(reviewContract ?? '') ?? DESIGN_ACTIVITY_TYPE;
}

/** Whether a contract id is one of the design review contracts. */
export function isDesignReviewContract(contractId: string | null | undefined): boolean {
  return PRODUCER_BY_REVIEW_CONTRACT.has(contractId ?? '');
}

// ── narrow readers over opaque persisted JSON ──────────────────────────────

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}
