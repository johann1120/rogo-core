// The repository-documents prompt block (doc-catalog Phase 3). ONE renderer
// for both hosts — headless `buildUserMessage` and the interactive session's
// prompt append — so the two paths cannot drift on what an agent was shown.
//
// Grouped by EFFECTIVE severity (draft → info), each entry carrying the
// document's own per-activity instruction verbatim, body per its `delivery`
// tier. The digest is never printed: prompts are for reading, the profile
// file is for scoring.

import {
  type DocumentSeverity,
  JUDGE_REPLY_MAX_CHARS,
  type Obligation,
  type ObligationLedger,
} from '@rogo/api-schemas';
import { truncate } from '@rogo/api-schemas/primitives';

import { obligationLedgerFor } from '../obligation-ledger/ledger.js';
import type {
  DocumentProfile,
  DocumentProfileEntry,
  ProducerClaimVerdict,
  ProducerJudgeCall,
  ProducerOutOfBounds,
} from './profile.js';
import { effectiveSeverity } from './select.js';

// The blocking note for an activity that answers its obligation list (`rowsOwed`), for a
// reviewer that attests its producers' lists instead, and for one that does neither: a triage
// was told it owed a row per document its submit has no field for (pipeline-efficiency #12c).
const BLOCKING_NOTE_ROWS =
  'Your submission answers each of these, obligation by obligation — see "Obligations you answer" below.';
const BLOCKING_NOTE_ATTESTS =
  'The work under review must hold to each of these. You file no conformance rows of your own: you attest the producer\'s answers — see "Obligations you attest" below.';
const BLOCKING_NOTE_NO_ROWS =
  'Your work must hold to each of these. You file no conformance rows for them — the review steps that follow hold the change to them and reject it where one does not hold.';
const ADVISORY_NOTE_ROWS =
  'Follow unless you say why not — answer each of their obligations below (holds, or not_followed with your reason).';

const GROUPS: { severity: DocumentSeverity; heading: string; note: string }[] = [
  {
    severity: 'blocking',
    heading: 'Must hold (blocking)',
    note: BLOCKING_NOTE_ROWS,
  },
  {
    severity: 'advisory',
    heading: 'Should hold (advisory)',
    note: 'Follow unless you say why not.',
  },
  { severity: 'info', heading: 'Background (info)', note: 'Context only; nothing to enforce.' },
];

/**
 * The rendered section, or null when the profile delivers nothing — the
 * caller then omits the section entirely rather than printing an empty
 * header.
 */
export function renderDocumentsSection(
  profile: DocumentProfile,
  activityType: string,
  activityRole: string,
): string | null {
  const notDelivered = profile.claimsNotDelivered ?? [];
  if (
    profile.entries.length === 0 &&
    notDelivered.length === 0 &&
    profile.claimsOwed === undefined &&
    profile.ledgersOwed === undefined
  ) {
    return null;
  }

  // Absent reads as owed: the committed CR-wide file never carries it, and a
  // caller from before #12c asked for rows.
  const rowsOwed = profile.rowsOwed !== false;
  const attests = profile.ledgersOwed !== undefined;
  const parts: string[] = ['## Repository documents'];
  for (const group of GROUPS) {
    const entries = profile.entries.filter((entry) => effectiveSeverity(entry) === group.severity);
    if (entries.length === 0) continue;
    const note = groupNote(group, rowsOwed, attests);
    parts.push(
      `### ${group.heading}\n\n${note}\n\n${entries
        .map((entry) => renderEntry(entry, activityType, activityRole, rowsOwed))
        .join('\n\n')}`,
    );
  }

  // The doer's list (design-review-convergence 7.3): every obligation of the documents above,
  // with its id, level and text — what its `documentConformance` answers.
  if (rowsOwed && profile.entries.length > 0) {
    parts.push(renderObligationsAnswered(obligationLedgerFor(profile.entries)));
  }

  // The producers' lists, verbatim (7.2, 7.4) — what its `upstreamConformance` attests. A
  // producer from before the ledger is attested per claim, as before.
  const ledgers = profile.ledgersOwed ?? [];
  if (ledgers.length > 0) parts.push(renderObligationsAttested(ledgers));
  if (profile.claimsOwed !== undefined && (ledgers.length === 0 || profile.claimsOwed.length > 0)) {
    parts.push(renderClaimsOwed(profile.claimsOwed));
  }

  if (notDelivered.length > 0) {
    // review-gate-robustness 4b: a producer's claim on a document this
    // activity was not given is not its to confirm or dispute. Said outright,
    // so a reviewer neither attests blind nor is refused for leaving it out.
    parts.push(
      `### Producer claims you do not attest (not delivered to you)\n\nThese documents were not delivered to you, so you owe no \`upstreamConformance\` row for these claims; they are recorded as not attested — not delivered to you: ${notDelivered
        .map((claim) => `\`${claim.activityType}:${claim.documentId}\``)
        .join(', ')}.`,
    );
  }

  return parts.join('\n\n');
}

function groupNote(group: (typeof GROUPS)[number], rowsOwed: boolean, attests: boolean): string {
  if (group.severity === 'blocking') {
    if (rowsOwed) return BLOCKING_NOTE_ROWS;
    return attests ? BLOCKING_NOTE_ATTESTS : BLOCKING_NOTE_NO_ROWS;
  }
  return group.severity === 'advisory' && rowsOwed ? ADVISORY_NOTE_ROWS : group.note;
}

const ANSWER_INSTRUCTIONS = [
  'Your `documentConformance` answers every `must` and `explain` obligation below: one row per document, `status: holds` with one entry in `items` per obligation — `{ n, status, locator | reason }`, n being the number after `#` in its id.',
  '- `must`: `holds` with the locator its evidence kind asks for, or `not_applicable` with a reason. Never `not_followed` — if a must cannot hold, waive its document.',
  '- `explain`: `holds` with the locator, or `not_followed` / `not_applicable` with your reason.',
  '- `guideline`: listed for you; nothing is owed.',
  'A locator is ONE thing, of the evidence kind its line names: `cite_file` — one repo-root-relative path (`path`, `path:line`, or `path#Heading` for one section of a document) that exists; `name_test` — `path — test name`: the test file, then the exact title of the `it` / `test` that proves it; `quote_line` — `path:line — the quoted line`. A line with no evidence kind needs no locator.',
  'A whole document may instead be `waived` citing an ACCEPTED decision, or `not_applicable` with a reason when it is scoped and this change is outside its scope — either covers its items. A document whose only obligation is `#1` may be answered by its row alone (`holds` + locator). Every reviewer of your work attests these same answers.',
].join('\n');

// Said only to a doer whose list has a `judgement` or `non-blocking` obligation
// (verified-review-cycle 4.5), so a list without either is shown as it was.
const JUDGEMENT_ANSWER_INSTRUCTION =
  '- `judgement`: answered as a `must` is — `holds` with the locator, or `not_applicable` with a reason; `not_followed` with your reason is open to you. Its text says, after `To hold:`, what a later check tests; your answer shows that, and a reviewer sends the work back on it only by naming that check.';
const NON_BLOCKING_ANSWER_INSTRUCTION =
  '- `non-blocking`: answered as an `explain` is. A reviewer may dispute it as a note; it never sends the work back.';

// Said only to a doer whose list has an obligation answered in the work (in-session-doer-
// validation 2.3) — a designer's or a planner's, on a document marked `answeredInWork`.
const WORK_ANSWERED_INSTRUCTION =
  'An obligation marked `answered in the work` is answered by what this submission writes, not by code that already exists: its `holds` cites your own work — a section of the document your submit renders, `path#Heading` (for a plan, the phase or step that carries it, `#P2.S3`), or a quote of a line of it — where you wrote the answer. A citation of an existing file is refused for it.';

const ATTEST_INSTRUCTIONS = [
  "Your `upstreamConformance` has one row per `must` and `explain` obligation below — no more, no fewer: `{ activityType, obligationId, documentId, assessment, reason, locator }`, with `activityType` the producer's key exactly as headed below (one phase of the developer is `developer@phase-<n>`) and `documentId` the part of the id before `#`. `confirmed` when the producer's answer (its `documentConformance` under the prior outputs) holds; `disputed` when it does not. Every row gives a reason. A `guideline` is listed only — never attested.",
  "Check an answer before you confirm it: open what its locator names. A confirm carries its own evidence — a reason saying what you checked, and on the producer's `holds` your `locator`: where you looked, one locator of the obligation's evidence kind — `cite_file` a path, `name_test` `path — test name`, `quote_line` `path:line — the quoted line` (the producer's own is fine when that is where you checked). Your locator is checked like the producer's: the path exists, the line is in range, the quote is on it, and where the code exists the named test is declared in its file. On a `not_applicable` the reason says why the obligation does not apply to this change, on a `waived` which accepted decision covers it; neither takes a locator. A `confirmed` on a `cite_file` answer whose path is not in the worktree under review is refused. A producer's `waived` or `not_applicable` row answers all of its document's obligations at once — confirm or dispute that answer for each of them.",
  'Your verdict follows from what you dispute: a disputed `must` sends the work back; a disputed `explain` (and no must) takes your conditional verdict, with a condition naming the obligation — or sends the work back where your verdict has no conditional form; with nothing disputed, the verdict approves.',
  "A blocking finding names the obligation it fails (`obligationId`, with the producer's `activityType` where the id is on more than one list below), and you dispute that obligation; on a send-back, every obligation you dispute has one, saying in `toHold` what would make it hold and where. A concern no obligation below covers is no finding: dispute the obligation it fails, or drop it.",
].join('\n\n');

// Said only to a reviewer shown a `judgement` or a `non-blocking` obligation (verified-review-cycle
// 4.5), so a list without either is shown as it was.
const JUDGEMENT_ATTEST_INSTRUCTION =
  "A `judgement` obligation is attested like a `must`, and a dispute of it sends the work back — but only through a blocking finding whose `toHold` names, in backticks, what a later check tests: the spec that keeps it (`path/to/x.spec.ts`), a file that must exist or change, or a claim (`claim:<id>`), as the item's `To hold:` line asks. A finding on it whose `toHold` names none is refused: if you cannot name the check, the item is not shown to fail — confirm it with your reason.";
const NON_BLOCKING_ATTEST_INSTRUCTION =
  'A `non-blocking` obligation is owed no row. You may dispute one with your reason: the dispute is a note for the producer and the record, never on its failed list, and it never changes your verdict — no blocking finding names it, and a send-back on it alone is refused.';

/**
 * The list itself — its headline, then one line per obligation with its id, level, evidence kind
 * and text. The ONE renderer of a list: the doer is shown its list through it, and every reviewer
 * of that doer the stamped list through it, so the two prompts carry it byte for byte (7.2).
 */
export function renderObligationList(ledger: ObligationLedger): string {
  const lines = ledger.obligations.map((obligation) => obligationLine(obligation));
  return lines.length === 0
    ? ledgerHeadline(ledger)
    : `${ledgerHeadline(ledger)}\n\n${lines.join('\n')}`;
}

// The doer's list, every level, in the order its gate and every reviewer read it.
function renderObligationsAnswered(ledger: ObligationLedger): string {
  if (ledger.obligations.length === 0) {
    return `### Obligations you answer\n\n${renderObligationList(ledger)} Nothing to answer: no document above carries an obligation.`;
  }
  const has = (level: Obligation['level']): boolean =>
    ledger.obligations.some((obligation) => obligation.level === level);
  const instructions = [
    ANSWER_INSTRUCTIONS,
    ...(has('judgement') ? [JUDGEMENT_ANSWER_INSTRUCTION] : []),
    ...(has('non-blocking') ? [NON_BLOCKING_ANSWER_INSTRUCTION] : []),
    ...(ledger.obligations.some((obligation) => obligation.answeredInWork === true)
      ? [WORK_ANSWERED_INSTRUCTION]
      : []),
  ].join('\n');
  return ['### Obligations you answer', instructions, renderObligationList(ledger)].join('\n\n');
}

// Each producer's list exactly as it stamped it — same ids, text and order — on the documents
// delivered to this reviewer (in-session-doer-validation 9.2); the documents of the list it was not
// delivered are named after it, owed nothing, never dropped in silence. The independent judge's
// calls on the producer's answers follow its list (6.3), never inside it: the list stays byte for
// byte the doer's. A reviewer of code is told too which of them the producer answered in its own
// work, owed nothing here.
function renderObligationsAttested(ledgers: NonNullable<DocumentProfile['ledgersOwed']>): string {
  const lists = ledgers.map(
    ({ activityType, ledger, notDelivered, answeredInWork, judgeCalls, outOfBounds, claims }) => {
      const list =
        ledger.obligations.length === 0
          ? `#### ${activityType}\n\n${renderObligationList(ledger)} Nothing to attest.`
          : `#### ${activityType}\n\n${renderObligationList(ledger)}`;
      const after = [
        ...(judgeCalls === undefined || judgeCalls.length === 0
          ? []
          : [judgeCallsBlock(activityType, judgeCalls)]),
        ...(outOfBounds === undefined || outOfBounds.length === 0
          ? []
          : [outOfBoundsBlock(activityType, outOfBounds)]),
        ...(claims === undefined || claims.length === 0
          ? []
          : [claimVerdictsBlock(activityType, claims)]),
        ...(notDelivered === undefined || notDelivered.length === 0
          ? []
          : [notDeliveredLine(activityType, notDelivered)]),
        ...(answeredInWork === undefined || answeredInWork.length === 0
          ? []
          : [answeredInWorkLine(activityType, answeredInWork)]),
      ];
      return [list, ...after].join('\n\n');
    },
  );
  const levels = new Set(
    ledgers.flatMap(({ ledger }) => ledger.obligations.map((obligation) => obligation.level)),
  );
  return [
    '### Obligations you attest',
    ATTEST_INSTRUCTIONS,
    ...(levels.has('judgement') ? [JUDGEMENT_ATTEST_INSTRUCTION] : []),
    ...(levels.has('non-blocking') ? [NON_BLOCKING_ATTEST_INSTRUCTION] : []),
    ...lists,
  ].join('\n\n');
}

// The most of a judge's sentence or quote the prompt carries. The producer's reply is carried
// whole, up to the most it may say (`JUDGE_REPLY_MAX_CHARS`) — it is the producer's case for the
// answer, and the reviewer weighs it against the call.
const JUDGE_TEXT_MAX_CHARS = 300;

// The judge's `contradicts` / `unsupported` calls on a producer's answers, one line each: where a
// reviewer looks hardest, and where a `confirmed` on a `contradicts` must give its reason.
function judgeCallsBlock(activityType: string, calls: readonly ProducerJudgeCall[]): string {
  const lines = calls.map((call) => {
    const said = call.sentence === null ? '' : ` — ${jsonQuoted(call.sentence)}`;
    const quoted = call.quote === null ? '' : `, quoting ${jsonQuoted(call.quote)}`;
    const unseen = call.dropped ? ' (never shown to the producer)' : '';
    // Several citations (3.3): the reviewer opens each — the judge read them together.
    const cited =
      call.citations === undefined ? '' : `, on the excerpts of ${codeSpans(call.citations)}`;
    const reply =
      call.reply === null
        ? ''
        : `; the producer replied ${jsonQuoted(call.reply, JUDGE_REPLY_MAX_CHARS)}`;
    return `- \`${call.obligationId}\` judged **${call.call}**${cited}${said}${quoted}${unseen}${reply}`;
  });
  return `An independent judge read ${activityType}'s cited evidence and did not find it meets these — check them hardest. A \`confirmed\` on a \`contradicts\` must give your reason: why the answer holds anyway.\n${lines.join('\n')}`;
}

// The most of a claim's statement or a verdict's reason the prompt carries, and the places shown
// per claim before the rest are counted.
const CLAIM_TEXT_MAX_CHARS = 300;
const CLAIM_SPANS_SHOWN = 6;

// Every claim a producer states about the existing code, each with the one verifier's verdict and
// the places it rests on (verified-review-cycle 3.5) — shown to every reviewer of the producer, in
// every round, so none re-derives what exists. A `holds` stands; a `refuted` the doer was told of.
function claimVerdictsBlock(activityType: string, claims: readonly ProducerClaimVerdict[]): string {
  const lines = claims.map((claim) => {
    const subject =
      claim.subject.symbol === undefined
        ? `\`${claim.subject.path}\``
        : `\`${claim.subject.path}\` (\`${claim.subject.symbol}\`)`;
    const how = claim.method === 'deterministic' ? 'checked' : 'read';
    const by = claim.challengedBy === undefined ? '' : `, on ${claim.challengedBy}'s challenge`;
    const spans = claim.evidence.slice(0, CLAIM_SPANS_SHOWN).map((span) => {
      const at = span.line === undefined ? span.path : `${span.path}:${String(span.line)}`;
      return span.found === undefined ? `\`${at}\`` : `\`${at}\` (${jsonQuoted(span.found, 120)})`;
    });
    const more =
      claim.evidence.length > CLAIM_SPANS_SHOWN
        ? ` and ${String(claim.evidence.length - CLAIM_SPANS_SHOWN)} more`
        : '';
    const rests = spans.length === 0 ? '' : `; rests on ${spans.join(', ')}${more}`;
    const reason =
      claim.reason === undefined || claim.verdict === 'holds'
        ? ''
        : ` — ${jsonQuoted(claim.reason, CLAIM_TEXT_MAX_CHARS)}`;
    return `- \`claim:${claim.claimId}\` (${claim.kind}) ${jsonQuoted(claim.statement, CLAIM_TEXT_MAX_CHARS)} on ${subject} — **${claim.verdict}** (${how}${by})${reason}${rests}`;
  });
  return `${activityType}'s claims about the existing code, each with the one verifier's verdict — what exists was decided there: read it, do not re-derive it. A \`holds\` stands; a \`refuted\` ${activityType} was told of; an \`undeterminable\` is not verified either way. An answer citing \`claim:<id>\` rests on that claim:\n${lines.join('\n')}`;
}

// A revise's changes outside its failed list (obligation-list-review-and-scoped-revision 3.4,
// decision 2), one line each: the part, the failed entries it says it fixes, its reason, and the
// obligations citing the part — owed again, whatever an earlier round confirmed.
function outOfBoundsBlock(activityType: string, parts: readonly ProducerOutOfBounds[]): string {
  const lines = parts.map((part) => {
    const entries = codeSpans(part.entries);
    const reowes = part.reowes.length === 0 ? '' : `; re-check ${codeSpans(part.reowes)}`;
    return `- \`${part.part}\` — for ${entries}: ${jsonQuoted(part.reason)}${reowes}`;
  });
  return `${activityType}'s revision changed these outside what its failed list named, each with its reason. Check that the change was needed for the entries it names, and attest the obligations citing it afresh:\n${lines.join('\n')}`;
}

function codeSpans(items: readonly string[]): string {
  return items.map((item) => `\`${item}\``).join(', ');
}

// `text` cut to `max` characters (the `…` inside them), JSON-quoted.
function jsonQuoted(text: string, max: number = JUDGE_TEXT_MAX_CHARS): string {
  return JSON.stringify(truncate(text, max));
}

function notDeliveredLine(activityType: string, documentIds: readonly string[]): string {
  return `Also on ${activityType}'s list, on documents not delivered to you — you owe no \`upstreamConformance\` row for them: ${documentIds
    .map((id) => `\`${id}\``)
    .join(', ')}.`;
}

function answeredInWorkLine(activityType: string, obligationIds: readonly string[]): string {
  return `Also on ${activityType}'s list, answered in ${activityType}'s own work, not in the code under review — you owe no \`upstreamConformance\` row for them: ${obligationIds
    .map((id) => `\`${id}\``)
    .join(', ')}.`;
}

function ledgerHeadline(ledger: ObligationLedger): string {
  const count = (level: Obligation['level']): number =>
    ledger.obligations.filter((obligation) => obligation.level === level).length;
  // A level the list does not use beyond the original three is left out, so a list without one is
  // headed as it was (verified-review-cycle 4.5).
  const optional = (level: Obligation['level']): string =>
    count(level) === 0 ? '' : ` · ${String(count(level))} ${level}`;
  return `List \`${ledger.digest}\` — ${String(ledger.obligations.length)} obligation(s): ${String(count('must'))} must${optional('judgement')} · ${String(count('explain'))} explain${optional('non-blocking')} · ${String(count('guideline'))} guideline.`;
}

function obligationLine(obligation: Obligation): string {
  const evidence =
    obligation.level === 'guideline' || obligation.evidence === 'none'
      ? ''
      : ` · evidence ${obligation.evidence}`;
  // Which items are answered in the work (in-session-doer-validation 2.1) — on the doer's list
  // and, byte for byte, on every reviewer's.
  const inWork = obligation.answeredInWork === true ? ' · answered in the work' : '';
  return `- \`${obligation.id}\` [${obligation.level}${evidence}${inWork}] ${obligation.text}`;
}

// The producer claims this reviewer answers for, named — or that there are
// none. A reviewer told only "attest the rows under your prior outputs" went
// looking for rows elsewhere when it was shown none, and every row it found
// was refused as one no producer filed.
function renderClaimsOwed(owed: readonly { activityType: string; documentId: string }[]): string {
  const heading = '### Producer claims you attest';
  if (owed.length === 0) {
    return `${heading}\n\nNone: no producer's blocking conformance claim reached you under your prior outputs. Submit \`upstreamConformance: []\` — a row about anything else (a claim you found in the worktree or in a step file) is refused as one no producer filed.`;
  }
  return `${heading}\n\nYour \`upstreamConformance\` needs one row for each of these BLOCKING producer claims — confirm it with a reason (and, on a holds, your locator: where you looked), or dispute it with a reason: ${owed
    .map((claim) => `\`${claim.activityType}:${claim.documentId}\``)
    .join(
      ', ',
    )}. A row may name only a claim a producer shown to you filed; anything else is refused.`;
}

function renderEntry(
  entry: DocumentProfileEntry,
  activityType: string,
  activityRole: string,
  rowsOwed: boolean,
): string {
  const body = bodyFor(entry);
  const scope = effectiveSeverity(entry) === 'blocking' ? [scopeLine(entry, rowsOwed)] : [];
  const lines = [
    `**${entry.id} — ${entry.title}** (\`${entry.sourceFile}\`)`,
    ...scope,
    `> ${instructionFor(entry, activityType, activityRole)}`,
    ...(body === '' ? [] : ['', body]),
    // Not inlined whole: its full text is one `document` call away (model-step-tools 11.4).
    ...(entry.delivery === 'inline'
      ? []
      : ['', `Its full text: \`document\` with id \`${entry.id}\`.`]),
  ];
  return lines.join('\n');
}

// What a blocking document is scoped to — the one fact that decides whether a
// `not_applicable` row can pass (`conformance-rule.ts`). The prompt used to
// say any document that "does not apply" gets one, and the gate refuses it
// for a document scoped by nothing: a code review on CR-3 was refused twice
// on exactly that (pipeline-efficiency #1). An activity that files no rows is
// shown the scope alone — a `not_applicable` it cannot file is not its to
// weigh (#12c).
function scopeLine(entry: DocumentProfileEntry, rowsOwed: boolean): string {
  const scoped = [
    ...(entry.paths.length > 0 ? [`paths ${codeList(entry.paths)}`] : []),
    ...(entry.functionalAreas.length > 0 ? [`areas ${codeList(entry.functionalAreas)}`] : []),
    ...(entry.requestKinds.length > 0 ? [`request kinds ${codeList(entry.requestKinds)}`] : []),
  ];
  if (!rowsOwed) {
    return scoped.length === 0
      ? 'Scope: none — it applies wherever it is delivered.'
      : `Scope: ${scoped.join('; ')}.`;
  }
  return scoped.length === 0
    ? 'Scope: none — it applies wherever it is delivered, so `not_applicable` is refused: state how it holds, or waive it.'
    : `Scope: ${scoped.join('; ')} — \`not_applicable\` only when this change is outside that scope.`;
}

function codeList(values: readonly string[]): string {
  return values.map((value) => `\`${value}\``).join(', ');
}

// The author's instruction to THIS activity, verbatim — exact type key wins
// over role key. A document arriving only via `concerns` match gets the
// generic line for its severity.
function instructionFor(
  entry: DocumentProfileEntry,
  activityType: string,
  activityRole: string,
): string {
  // eslint-disable-next-line security/detect-object-injection -- activityType comes from the ACTIVITY_TYPES registry, not caller input
  const byType = entry.activities[activityType];
  if (byType !== undefined) return byType;
  // eslint-disable-next-line security/detect-object-injection -- activityRole likewise comes from the registry
  const byRole = entry.activities[activityRole];
  if (byRole !== undefined) return byRole;
  switch (effectiveSeverity(entry)) {
    case 'blocking': {
      return 'This must hold — cite where.';
    }
    case 'advisory': {
      return 'Follow this, or state why it does not apply here.';
    }
    case 'info': {
      return 'Background — read if relevant.';
    }
  }
}

// How much of the document enters the prompt. `reference` gives only the
// description — the full text is one `document` call away.
function bodyFor(entry: DocumentProfileEntry): string {
  switch (entry.delivery) {
    case 'inline': {
      return entry.body;
    }
    case 'summary': {
      // The binding text — exactly the bytes the digest (and the gate) cover.
      return entry.statement === '' ? entry.description : entry.statement;
    }
    case 'reference': {
      return entry.description;
    }
  }
}
