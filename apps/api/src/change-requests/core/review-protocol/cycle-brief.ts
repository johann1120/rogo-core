// The cycle brief (design-review-convergence 8.7) — the memory a fresh run carries from one round
// of a gate to the next, instead of a live session: every round stays a fresh, replayable run, and
// what the rounds before it settled reaches it as one compact section.
//
//   list state      per obligation of the doer's list: its answer, and who disputed or confirmed
//                   it in the last round of verdicts — the settled ones counted, the rest listed;
//                   the doer also sees each obligation a panel's consolidator confirmed over its
//                   member's dispute (in-session-doer-validation 7.2), listed apart
//   decisions       the doer's, from its latest delivery through its adapter's `decisionsOf`
//   what changed    a reviewer only: its adapter's `whatChanged` between the delivery the reviewer
//                   last judged and the one in front of it — or, where the reviewer has a
//                   checkpoint brief (verified-review-cycle 5.5, `checkpoint-brief.ts`), how many
//                   parts changed and where the checkpoint section is: that section, with its own
//                   bound (never this brief's `lines`), holds the per-part diff, the parts open for
//                   review and the findings it must answer
//   weakest points  a reviewer only: the doer's own weakest points and assumptions on the delivery
//                   in front of it, numbered — each answered in `coverage.weakestPointResponses`
//   coverage        the doer only: what the last round's reviewers did not check, and their
//                   answers to its weakest points
//
// Given from round 2 on to the doer and to every reviewer of a contract that declares the review
// protocol; it replaces the flat "Review Comments" list for the reviewers it carries. In round 1 a
// reviewer gets only the doer's weakest points, when the doer named any — the doer → reviewer
// message of 8.2 that has no other way to reach it. PURE:
// rendered from the gate's deliveries. Bounded: every list is capped, every text is cut to one
// line, and the brief says what it left out.
//
// The review threads it used to count and list, the doer's replies and the round count in its
// heading went with the threads (obligation-list-review-and-scoped-revision 5.4): what failed
// reaches the doer as the failed list, and its previous work as the revise brief.

import type { DocumentConformance, ObligationLedger } from '@rogo/api-schemas';
import { obligationLedgerSchema, reviewCoverageSchema } from '@rogo/api-schemas';
import { andMore, countOf, oneLine } from '@rogo/api-schemas/primitives';
import { z } from 'zod';

import { getLogger } from '../../../logger.js';
import { readDelivery, readDoerDelivery } from '../doer-reviewer/delivery.js';

import type { AdaptedDelivery, DoerProtocolAdapter } from './adapter.js';
import { attestationKey } from './adapter.js';
import type { CheckpointBrief } from './checkpoint-brief.js';
import { renderCheckpointBrief } from './checkpoint-brief.js';
import type { ProtocolAttestation, ReviewerRef } from './deliveries.js';
import { roundsOf } from './deliveries.js';

export interface CycleBriefInput {
  findingProtocol?: 2;
  side: 'doer' | 'reviewer';
  run: ReviewerRef;
  // The round this run belongs to (1-based), as `deliveries.ts` counts it.
  round: number;
  // The gate's deliveries before this run, in the order they finished.
  deliveries: readonly AdaptedDelivery[];
  // A reviewer's checkpoint brief (5.5): the files changed between the two checkpoints, and where
  // pages 2..P of its diff are written (`CheckpointBriefInput`).
  changedFiles?: readonly string[];
  pagesPath?: string;
}

export interface CycleBrief {
  text: string;
  // The reviewer activity types whose verdicts the brief carries: their lines in the flat review
  // comments are not shown again.
  carries: string[];
  // A reviewer's from round 2 on, when it has one: its own section (`checkpoint-brief.ts`).
  checkpointBrief?: CheckpointBrief;
}

// The bounds: one line of text, and how many entries each list shows before it says how many it
// left out. `lines` caps the whole brief.
export const CYCLE_BRIEF_LIMITS = {
  text: 200,
  unsettled: 15,
  decisions: 8,
  changed: 20,
  coverage: 12,
  lines: 80,
} as const;

/**
 * The brief, or null for a gate with no delivery of its doer yet, and in round 1 for the doer and
 * for a reviewer whose doer named no weakest point.
 */
export function renderCycleBrief(input: CycleBriefInput): CycleBrief | null {
  const view = viewOf(input);
  const latest = view.doers.at(-1);
  if (latest === undefined) return null;
  if (input.round < 2) {
    const weakest = input.side === 'reviewer' ? weakestPointLines(latest) : [];
    if (weakest.length === 0) return null;
    return {
      text: capped(['## Review brief', ...weakest]).join('\n'),
      carries: [],
    };
  }
  const checkpoint = input.side === 'reviewer' ? renderCheckpointBrief(input) : null;
  if (input.findingProtocol === 2) {
    const records = view.seen.map((item) => item.delivery.record.id);
    const history = [
      '## Earlier rounds (context only)',
      'Earlier deliveries and verdicts are not another task list. Use the current failed list or checkpoint for outstanding findings.',
      `Records: ${records.join(', ')}.`,
      ...decisionLines(input, latest),
      ...(input.side === 'reviewer' ? weakestPointLines(latest) : coverageLines(view)),
    ];
    return {
      text: capped(history).join('\n'),
      carries: carriesOf(input.deliveries),
      ...(checkpoint !== null && { checkpointBrief: checkpoint }),
    };
  }
  const lines = [
    '## Cycle brief',
    '',
    input.side === 'doer'
      ? 'What the rounds before this one settled and what is still open, read from every delivery and verdict of this gate. This run is fresh: this brief is your memory of those rounds.'
      : 'What the rounds before this one settled and what is still open, read from every delivery and verdict of this gate. This run is fresh: this brief is your memory of those rounds and of your last verdict.',
    ...listStateLines(input, view, latest),
    ...decisionLines(input, latest),
    ...(input.side === 'reviewer'
      ? [...changedLines(input, view, latest, checkpoint), ...weakestPointLines(latest)]
      : coverageLines(view)),
  ];
  return {
    text: capped(lines).join('\n'),
    carries: carriesOf(input.deliveries),
    ...(checkpoint !== null && { checkpointBrief: checkpoint }),
  };
}

// ── what the run sees ───────────────────────────────────────────────────────

interface IndexedDelivery {
  index: number;
  round: number;
  delivery: AdaptedDelivery;
}

interface BriefView {
  // Every delivery the run may see: a reviewer's leave out its own round's verdicts.
  seen: IndexedDelivery[];
  doers: IndexedDelivery[];
  reviewers: IndexedDelivery[];
}

function viewOf(input: CycleBriefInput): BriefView {
  const rounds = roundsOf(input.deliveries.map((delivery) => delivery.entry));
  const all = input.deliveries.map((delivery, index) => ({
    index,
    round: rounds.at(index) ?? 1,
    delivery,
  }));
  const seen = all.filter(
    (d) => input.side === 'doer' || d.delivery.entry.side === 'doer' || d.round < input.round,
  );
  return {
    seen,
    doers: seen.filter((d) => d.delivery.entry.side === 'doer'),
    reviewers: seen.filter((d) => d.delivery.entry.side === 'reviewer'),
  };
}

function carriesOf(deliveries: readonly AdaptedDelivery[]): string[] {
  return [
    ...new Set(
      deliveries
        .filter((delivery) => delivery.entry.side === 'reviewer')
        .map((delivery) => delivery.entry.author.activityType),
    ),
  ];
}

// ── list state ──────────────────────────────────────────────────────────────

const answerRowsSchema = z.array(
  z.looseObject({
    documentId: z.string(),
    status: z.string(),
    items: z.array(z.looseObject({ n: z.number(), status: z.string() })).optional(),
  }),
);

type AnswerRow = Pick<DocumentConformance, 'documentId'> & {
  status: string;
  items?: { n: number; status: string }[] | undefined;
};

interface ObligationState {
  id: string;
  level: string;
  owed: boolean;
  answer: string | null;
  disputedBy: string[];
  confirmedBy: string[];
  // The panel members (`<type>~<key>`) that disputed it while their consolidator confirmed it.
  overruled: string[];
}

function listStateLines(
  input: CycleBriefInput,
  view: BriefView,
  latest: IndexedDelivery,
): string[] {
  const delivery = readDoerDelivery(latest.delivery.record.outputData ?? {});
  const ledger = ledgerOf(delivery.obligations.ledger);
  const attested = lastRoundAttestations(view, input.side);
  const producer = latest.delivery.entry.author.activityType;
  const who = input.side === 'doer' ? 'You' : producer;
  const lines = ['', '### The list'];
  if (ledger === null) {
    const disputed = [...attested.byObligation.values()].filter(
      (sides) => sides.disputed.length > 0 || sides.overruled.length > 0,
    );
    if (disputed.length === 0) return [];
    lines.push(
      '',
      `${who} stamped no obligation list on the round-${String(latest.round)} delivery. Disputed in round ${String(attested.round)}:`,
      '',
      ...andMore(
        disputed.map((sides) => {
          const parts = [
            sides.disputed.length > 0 ? `disputed by ${sides.disputed.join(', ')}` : null,
            overruledPart(sides.overruled),
          ].filter((part): part is string => part !== null);
          // Another producer's obligation (a code review attests the design's too) under its name.
          const id =
            sides.producer === producer
              ? sides.obligationId
              : `${sides.producer}:${sides.obligationId}`;
          return `- \`${id}\` — ${parts.join(' — ')}`;
        }),
        CYCLE_BRIEF_LIMITS.unsettled,
      ),
    );
    return lines;
  }
  const states = obligationStates(
    producer,
    ledger,
    // The stamped rows only, never the payload's own (the reader's fallback).
    answersOf(
      delivery.read.documentConformanceSource === 'stamped' ? delivery.documentConformance : null,
    ),
    attested,
  );
  const owed = states.filter((state) => state.owed);
  const counts = countsOf(owed.map((state) => state.answer ?? 'unanswered'));
  lines.push(
    '',
    `${who} answered ${countOf(states.length, 'obligation')} in the round-${String(latest.round)} delivery (${String(owed.length)} owed an answer, ${countOf(states.length - owed.length, 'guideline')}): ${counts}.`,
  );
  if (attested.reviewers.length > 0) {
    const disputed = states.filter((state) => state.disputedBy.length > 0);
    const confirmed = owed.filter(
      (state) => state.disputedBy.length === 0 && state.confirmedBy.length > 0,
    );
    const unattested = owed.filter(
      (state) => state.disputedBy.length === 0 && state.confirmedBy.length === 0,
    );
    const of =
      attested.round === latest.round ? '' : `, of the round-${String(attested.round)} delivery`;
    const over = confirmed.filter((state) => state.overruled.length > 0).length;
    const overPart = over === 0 ? '' : ` (${String(over)} over a panel member's dispute)`;
    lines.push(
      `Round-${String(attested.round)} attestations${of} (${attested.reviewers.join(', ')}): ${String(confirmed.length)} confirmed${overPart}, ${String(disputed.length)} disputed, ${String(unattested.length)} not attested.`,
    );
  }
  const attestedAtAll = attested.reviewers.length > 0;
  const unsettled = states.filter((state) => !settled(state, attestedAtAll));
  // Settled by the consolidator's verdict, which is the step's — yet a member of its panel
  // disputed it: the doer is shown the disagreement, not a demand.
  const overruled = states.filter(
    (state) => settled(state, attestedAtAll) && state.overruled.length > 0,
  );
  const overruledLines =
    overruled.length === 0
      ? []
      : [
          '',
          "Confirmed over a panel member's dispute — the consolidator's verdict is the step's; check the member's point does not still hold:",
          '',
          ...andMore(
            overruled.map((state) => obligationLine(state)),
            CYCLE_BRIEF_LIMITS.unsettled,
          ),
        ];
  if (unsettled.length === 0) {
    lines.push('', 'Every obligation is answered and none is disputed.', ...overruledLines);
    return lines;
  }
  lines.push(
    '',
    'Not settled:',
    '',
    ...andMore(
      unsettled.map((state) => obligationLine(state)),
      CYCLE_BRIEF_LIMITS.unsettled,
    ),
    ...overruledLines,
  );
  return lines;
}

function ledgerOf(value: unknown): ObligationLedger | null {
  const parsed = obligationLedgerSchema.safeParse(value);
  return parsed.success && parsed.data.obligations.length > 0 ? parsed.data : null;
}

function answersOf(value: unknown): AnswerRow[] {
  const parsed = answerRowsSchema.safeParse(value);
  return parsed.success ? parsed.data : [];
}

interface Attested {
  // The last round any reviewer delivered in, as the run sees it; 0 when none has.
  round: number;
  reviewers: string[];
  // By producer and obligation (`attestationKey`, in-session-doer-validation 9.2): the doer's
  // list is read under its own producer, never under another's obligation of the same id.
  byObligation: Map<string, AttestedSides>;
}

interface AttestedSides {
  producer: string;
  obligationId: string;
  disputed: string[];
  confirmed: string[];
  // The doer's brief only: the panel members that disputed what their consolidator confirmed.
  overruled: string[];
}

// What the last round of verdicts said of each obligation: the latest verdict of each reviewer
// type in that round. An older round judged an older delivery. A consolidator's verdict is its
// type's; for the doer — the one a conflict reaches — its members' disputes it confirmed are
// kept beside it (in-session-doer-validation 7.2).
function lastRoundAttestations(view: BriefView, side: CycleBriefInput['side']): Attested {
  const round = Math.max(0, ...view.reviewers.map((d) => d.round));
  const latestByType = new Map<string, AdaptedDelivery>();
  for (const d of view.reviewers.filter((r) => r.round === round)) {
    latestByType.set(d.delivery.entry.author.activityType, d.delivery);
  }
  const byObligation = new Map<string, AttestedSides>();
  const sidesOf = (row: ProtocolAttestation): AttestedSides => {
    const key = attestationKey(row);
    const sides = byObligation.get(key) ?? {
      producer: row.activityType,
      obligationId: row.obligationId,
      disputed: [],
      confirmed: [],
      overruled: [],
    };
    byObligation.set(key, sides);
    return sides;
  };
  for (const [type, { entry }] of latestByType) {
    if (entry.side !== 'reviewer') continue;
    for (const row of entry.attestations) {
      const sides = sidesOf(row);
      const list = row.assessment === 'disputed' ? sides.disputed : sides.confirmed;
      if (!list.includes(type)) list.push(type);
    }
  }
  if (side === 'doer') {
    for (const [type, delivery] of latestByType) overruledBy(type, delivery, byObligation);
  }
  return { round, reviewers: [...latestByType.keys()], byObligation };
}

// `<type>` or, for a panel member's own run, `<type>~<key>`.
function authorOf(ref: ReviewerRef): string {
  return ref.memberKey === null ? ref.activityType : `${ref.activityType}~${ref.memberKey}`;
}

// A consolidator's members' disputes of what the consolidator confirmed, onto its sides.
function overruledBy(
  type: string,
  consolidator: AdaptedDelivery,
  byObligation: ReadonlyMap<string, AttestedSides>,
): void {
  for (const member of consolidator.members) {
    const author = authorOf(member.author);
    for (const row of member.attestations.filter((r) => r.assessment === 'disputed')) {
      const sides = byObligation.get(attestationKey(row));
      if (sides?.confirmed.includes(type) !== true) continue;
      if (sides.disputed.includes(type) || sides.overruled.includes(author)) continue;
      sides.overruled.push(author);
    }
  }
}

// The doer's list, each obligation with what was said of it on THIS producer's list.
function obligationStates(
  producer: string,
  ledger: ObligationLedger,
  rows: readonly AnswerRow[],
  attested: Attested,
): ObligationState[] {
  const byRow = new Map(rows.map((row) => [row.documentId, row]));
  return ledger.obligations.map((obligation) => {
    const row = byRow.get(obligation.documentId);
    const item = row?.items?.find((candidate) => candidate.n === obligation.n);
    const wholeRow = row !== undefined && row.status !== 'holds' ? row.status : null;
    const sides = attested.byObligation.get(
      attestationKey({ activityType: producer, obligationId: obligation.id }),
    );
    return {
      id: obligation.id,
      level: obligation.level,
      owed: obligation.level !== 'guideline',
      answer: item?.status ?? wholeRow,
      disputedBy: sides?.disputed ?? [],
      confirmedBy: (sides?.confirmed ?? []).filter((type) => !sides?.disputed.includes(type)),
      overruled: sides?.overruled ?? [],
    };
  });
}

// Settled: answered (when owed), disputed by nobody, and — once reviewers attested — confirmed
// by one of them.
function settled(state: ObligationState, attestedAtAll: boolean): boolean {
  if (state.disputedBy.length > 0) return false;
  if (!state.owed) return true;
  if (state.answer === null) return false;
  return !attestedAtAll || state.confirmedBy.length > 0;
}

function obligationLine(state: ObligationState): string {
  const parts = [
    state.answer ?? (state.owed ? 'unanswered' : 'not answered'),
    state.disputedBy.length > 0 ? `disputed by ${state.disputedBy.join(', ')}` : null,
    state.confirmedBy.length > 0 ? `confirmed by ${state.confirmedBy.join(', ')}` : null,
    overruledPart(state.overruled),
    state.disputedBy.length === 0 && state.confirmedBy.length === 0 && state.owed
      ? 'not attested'
      : null,
  ].filter((part): part is string => part !== null);
  return `- \`${state.id}\` [${state.level}] ${parts.join(' — ')}`;
}

// The members whose dispute their consolidator confirmed, or null for none.
function overruledPart(members: readonly string[]): string | null {
  if (members.length === 0) return null;
  const who = members.length === 1 ? 'panel member' : 'panel members';
  return `${who} ${members.join(', ')} disputed it, ${members.length === 1 ? 'its' : 'their'} consolidator confirmed it`;
}

function countsOf(values: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  if (counts.size === 0) return 'none owed';
  return [...counts].map(([value, n]) => `${String(n)} ${value}`).join(', ');
}

// ── decisions ───────────────────────────────────────────────────────────────

function decisionLines(input: CycleBriefInput, latest: IndexedDelivery): string[] {
  const adapter = doerAdapterOf(latest.delivery);
  if (adapter === null) return [];
  const decisions = safely(() => adapter.decisionsOf(latest.delivery.payload), [], {
    contract: contractIdOf(latest.delivery),
    part: 'decisions',
  });
  if (decisions.length === 0) return [];
  const round = String(latest.round);
  return [
    '',
    input.side === 'doer'
      ? `### Your decisions (round-${round} delivery)`
      : `### The doer's decisions (round-${round} delivery)`,
    '',
    input.side === 'doer'
      ? 'Keep each unless what failed moves you; a decision you change, say why.'
      : 'Argue with the reason given, not with an option already rejected.',
    '',
    ...andMore(
      decisions.map((decision) => {
        const rejected =
          decision.rejected.length === 0
            ? ''
            : ` — rejected: ${oneLine(decision.rejected.join('; '), 120)}`;
        return `- ${oneLine(decision.choice, 160)}${rejected} — because ${oneLine(decision.reason, CYCLE_BRIEF_LIMITS.text)}`;
      }),
      CYCLE_BRIEF_LIMITS.decisions,
    ),
  ];
}

// ── weakest points (a reviewer) ─────────────────────────────────────────────

const boundedLinesSchema = z.array(
  z.looseObject({ text: z.string(), obligationIds: z.array(z.string()).optional() }),
);

function boundedLinesOf(payload: unknown, field: string): z.infer<typeof boundedLinesSchema> {
  if (payload === null || typeof payload !== 'object') return [];
  const value = new Map(Object.entries(payload as Record<string, unknown>)).get(field);
  const parsed = boundedLinesSchema.safeParse(value);
  return parsed.success ? parsed.data : [];
}

function boundedLine(line: { text: string; obligationIds?: string[] | undefined }): string {
  const on = (line.obligationIds ?? []).map((id) => codeSpan(id));
  const tail = on.length === 0 ? '' : ` (${on.join(', ')})`;
  return `${oneLine(line.text, CYCLE_BRIEF_LIMITS.text)}${tail}`;
}

function codeSpan(text: string): string {
  return `\`${text}\``;
}

// The doer's own weakest points and assumptions on the delivery the reviewer judges — where to
// look first. Numbered as the doer wrote them: `coverage.weakestPointResponses` answers by number.
function weakestPointLines(latest: IndexedDelivery): string[] {
  const weakest = boundedLinesOf(latest.delivery.payload, 'weakestPoints');
  const assumed = boundedLinesOf(latest.delivery.payload, 'assumptions');
  if (weakest.length === 0 && assumed.length === 0) return [];
  const lines = ['', `### The doer's weakest points (round-${String(latest.round)} delivery)`, ''];
  if (weakest.length > 0) {
    lines.push(
      'Where the doer is least sure — look here first, and answer each in `coverage.weakestPointResponses` by its number.',
      '',
      ...weakest.map((point, i) => `${String(i + 1)}. ${boundedLine(point)}`),
    );
  }
  if (assumed.length > 0) {
    lines.push(
      ...(weakest.length > 0 ? [''] : []),
      'Assumed rather than checked:',
      '',
      ...assumed.map((point) => `- ${boundedLine(point)}`),
    );
  }
  return lines;
}

// ── coverage (the doer) ─────────────────────────────────────────────────────

// What the last round's reviewers said they did not check, and their answers to the doer's
// weakest points — the latest verdict of each reviewer type in that round.
function coverageLines(view: BriefView): string[] {
  const round = Math.max(0, ...view.reviewers.map((d) => d.round));
  const latestByType = new Map<string, IndexedDelivery>();
  for (const d of view.reviewers.filter((r) => r.round === round)) {
    latestByType.set(d.delivery.entry.author.activityType, d);
  }
  const rows: string[] = [];
  for (const [type, d] of latestByType) {
    const payload = d.delivery.payload;
    const raw =
      payload !== null && typeof payload === 'object'
        ? new Map(Object.entries(payload as Record<string, unknown>)).get('coverage')
        : undefined;
    const coverage = reviewCoverageSchema.safeParse(raw);
    if (!coverage.success) continue;
    if (coverage.data.notChecked.length > 0) {
      rows.push(`- ${type} did not check: ${oneLine(coverage.data.notChecked.join('; '), 300)}`);
    }
    for (const response of coverage.data.weakestPointResponses ?? []) {
      rows.push(
        `- ${type} on your weakest point ${String(response.index)}: ${oneLine(response.text, CYCLE_BRIEF_LIMITS.text)}`,
      );
    }
  }
  if (rows.length === 0) return [];
  return [
    '',
    `### What the reviewers covered (round ${String(round)})`,
    '',
    'What they did not check is not cleared: hold it to the same standard. Their answers to your weakest points are not findings.',
    '',
    ...andMore(rows, CYCLE_BRIEF_LIMITS.coverage),
  ];
}

// ── what changed (a reviewer) ───────────────────────────────────────────────

function changedLines(
  input: CycleBriefInput,
  view: BriefView,
  latest: IndexedDelivery,
  checkpoint: CheckpointBrief | null,
): string[] {
  const own = view.reviewers.filter(
    (d) => d.delivery.entry.author.activityType === input.run.activityType,
  );
  const last = own.at(-1);
  if (last === undefined) {
    return [
      '',
      '### What changed',
      '',
      'You have not judged this doer at this gate before: review the whole delivery.',
    ];
  }
  const header = `### What changed since your last verdict (round ${String(last.round)})`;
  const reviewed = view.doers.findLast((d) => d.index < last.index);
  if (reviewed === undefined || reviewed.index === latest.index) {
    return ['', header, '', 'Nothing was delivered since your last verdict.'];
  }
  const lines = ['', header, ''];
  const changed = changedParts(reviewed.delivery, latest.delivery);
  const delivery = `The round-${String(latest.round)} delivery`;
  if (changed === null) {
    lines.push(
      `${delivery} cannot be compared with the one you judged (its contract changed): review it whole.`,
    );
  } else if (changed.length === 0) {
    lines.push(`${delivery} is unchanged in every part compared with the one you judged.`);
  } else if (checkpoint === null) {
    lines.push(
      `${delivery} differs from the one you judged in ${countOf(changed.length, 'part')} — re-check these; the rest is as you last judged it:`,
      '',
      ...andMore(
        changed.map((part) => `- \`${oneLine(part, 120)}\``),
        CYCLE_BRIEF_LIMITS.changed,
      ),
    );
  } else {
    // The checkpoint section names them, with their values before and after.
    lines.push(
      `${delivery} differs from the one you judged in ${countOf(changed.length, 'part')} — "Checkpoint review" below has each one before and after, the parts open for review and the findings you answer.`,
    );
  }
  return lines;
}

// The parts that changed, or null when the two deliveries are not comparable.
function changedParts(prev: AdaptedDelivery, next: AdaptedDelivery): string[] | null {
  if (contractIdOf(prev) !== contractIdOf(next)) return null;
  const adapter = doerAdapterOf(next);
  if (adapter === null) return null;
  return safely(() => adapter.whatChanged(prev.payload, next.payload), null, {
    contract: contractIdOf(next),
    part: 'changed_parts',
  });
}

function contractIdOf(delivery: AdaptedDelivery): string | undefined {
  const output = delivery.record.outputData;
  return output === null ? undefined : (readDelivery(output).contractId ?? undefined);
}

function doerAdapterOf(delivery: AdaptedDelivery): DoerProtocolAdapter<unknown, unknown> | null {
  const adapter = delivery.contract.reviewProtocol;
  return adapter.side === 'doer' ? adapter : null;
}

// An adapter reads a payload its own stored schema accepted; one that throws anyway costs the
// brief that part, never the run — a debug line says which part and why.
function safely<T>(read: () => T, fallback: T, about: { contract: unknown; part: string }): T {
  try {
    return read();
  } catch (error) {
    getLogger().debug({ ...about, err: error }, 'review_protocol.adapter_failed');
    return fallback;
  }
}

// ── bounds ──────────────────────────────────────────────────────────────────

// The brief within CYCLE_BRIEF_LIMITS.lines lines, its `… and N more` line counted in them.
function capped(lines: readonly string[]): string[] {
  if (lines.length <= CYCLE_BRIEF_LIMITS.lines) return [...lines];
  return andMore(lines, CYCLE_BRIEF_LIMITS.lines - 1);
}
