// `doer.claims@1` (`audit@6`, in-session-doer-validation 10.4): what backed each of a doer's
// claims, and what became of the independent judge's calls inside its session. Read off the
// obligation ledger's producer records (`obligation-ledger.ts`: a doer whose allowed last attempt
// answered a list; never a panel member's run) and the validation summary and record each one's
// output carries (`validation-reads.ts`). Two kinds of row:
//
//   claim   one per producer record × obligation it answered (`answerTo`: the item's own answer,
//           a document's row where it covers its items). What backed it, each on its own:
//             code_checked       the gate stamped the answer `verified: checked` — the item's own
//                                stamp, its row's on an item stored before items were stamped
//             judged             the judge made a call (supports, contradicts, unsupported) on the
//                                DELIVERED answer — the summary's entry, same work digest; a
//                                `dropped` entry counts, its call kept (the judge judged, a bound
//                                kept the doer from being told); `not_checked` never does
//             reviewer_attested  a review that landed on this record (a consolidator standing for
//                                its panel) confirmed or disputed it with a reason, and a confirm
//                                of a `holds` gave its own locator (6.1)
//             claim_only         none of these: the doer's word alone
//           and its class, the strongest of them in that order. The judge's outcome on it, when
//           a call the doer was told of went against an answer: `fixed` (the delivered answer is
//           judged `supports`), `answered` (the doer kept it and replied), `not_rejudged` (the
//           delivered answer carries no call — changed, or a cap stopped the judge) or
//           `unresolved` (the delivered answer still carries a call against it, unanswered)
//   judge   one per producer record whose output carries the judge: its rounds and calls, every
//           result over every round by kind, the obligations it called out to the doer, and how
//           many of those the doer fixed, answered, left un-rejudged or unresolved
//
// Advisory: one finding per obligation the final record of its chain delivered with the judge's
// `contradicts` or `unsupported` standing on it and no reply — told and left, or dropped at a
// bound — on the producer's step. The metrics split the claims of the final records (what the run
// sealed with); the judge's are over every record. Grafana splits them per CR and document from
// the rows (`run_insights.v_doer_claims`, `v_doer_claim_stats`).
//
// A revise's record starts from its base's calls (obligation-list-review-and-scoped-revision
// 3.3, `carriedFrom`): those were made in the base's run, so the judge row's counts and the calls
// the doer was told of are the run's own only (`judgeRecordOf` keeps the carried apart). A claim
// whose delivered answer carries a carried call is still `judged` — the judge judged that very
// answer, in the base's run.

import type { CheckRow } from '../../run-analysis/checks/rule-check.js';
import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { deliveryChecks, findingOf, resultOf } from './audit-check.js';
import {
  type LandedAttestation,
  type ObligationEntry,
  obligationLedger,
  type ProducerRecord,
} from './obligation-ledger.js';
import type { Answer } from './obligation-reads.js';
import { attemptEvidence, tailOf } from './reads.js';
import {
  callOf,
  type DeliveredJudgementView,
  isCarried,
  isProblem,
  type JudgeRecordView,
  type JudgeSummaryView,
  judgeRecordOf,
  judgeSummaryOf,
  said,
  wasTold,
} from './validation-reads.js';

export const CLAIM_CLASSES = ['code_checked', 'judged', 'reviewer_attested', 'claim_only'] as const;
export type ClaimClass = (typeof CLAIM_CLASSES)[number];

export const JUDGE_FIXES = ['fixed', 'answered', 'not_rejudged', 'unresolved'] as const;
export type JudgeFix = (typeof JUDGE_FIXES)[number];

interface Judge {
  summary: JudgeSummaryView | null;
  record: JudgeRecordView | null;
}

interface Claim {
  entry: ObligationEntry & { answer: Answer };
  codeChecked: boolean;
  delivered: DeliveredJudgementView | undefined;
  judgeCall: string | null;
  attestedBy: string[];
  claimClass: ClaimClass;
  fix: JudgeFix | null;
}

// A review's attestation that carries its own evidence: a reason, and on a confirmed `holds` the
// reviewer's own locator.
function attestsWithEvidence(landed: LandedAttestation, answer: Answer): boolean {
  const { assessment, reason, locator } = landed.row;
  if (assessment !== 'confirmed' && assessment !== 'disputed') return false;
  if (!said(reason)) return false;
  return assessment === 'disputed' || answer.status !== 'holds' || said(locator);
}

function classOf(codeChecked: boolean, judged: boolean, attested: boolean): ClaimClass {
  if (codeChecked) return 'code_checked';
  if (judged) return 'judged';
  if (attested) return 'reviewer_attested';
  return 'claim_only';
}

// What became of the judge's calls against an answer the doer was told of; null when it was told
// of none. Without the record, the summary's delivered entry is all there is to read.
function fixOf(
  obligationId: string,
  judge: Judge,
  delivered: DeliveredJudgementView | undefined,
): JudgeFix | null {
  const told =
    judge.record === null
      ? delivered !== undefined && !isCarried(delivered) && wasTold(delivered)
      : judge.record.results.some((entry) => entry.obligationId === obligationId && wasTold(entry));
  if (!told) return null;
  if (delivered?.result === 'supports') return 'fixed';
  if (delivered !== undefined && said(delivered.reply)) return 'answered';
  if (delivered === undefined || callOf(delivered) === null) return 'not_rejudged';
  return 'unresolved';
}

function claimOf(entry: ObligationEntry, judge: Judge): Claim | null {
  const { answer } = entry;
  if (answer === null) return null;
  const codeChecked = answer.verified === 'checked';
  const delivered = judge.summary?.answers.get(entry.obligation.id);
  const judgeCall = delivered === undefined ? null : callOf(delivered);
  const attestedBy = [
    ...new Set(
      entry.attestations
        .filter((landed) => attestsWithEvidence(landed, answer))
        .map((landed) => landed.by.activityType),
    ),
  ];
  return {
    entry: { ...entry, answer },
    codeChecked,
    delivered,
    judgeCall,
    attestedBy,
    claimClass: classOf(codeChecked, judgeCall !== null, attestedBy.length > 0),
    fix: fixOf(entry.obligation.id, judge, delivered),
  };
}

const EMPTY: CheckRow = {
  obligationId: null,
  documentId: null,
  n: null,
  level: null,
  answer: null,
  verified: null,
  codeChecked: null,
  judged: null,
  judgeResult: null,
  judgeCall: null,
  judgeReason: null,
  judgeReply: null,
  attested: null,
  attestedBy: null,
  claimClass: null,
  judgeFix: null,
  rounds: null,
  calls: null,
  supports: null,
  contradicts: null,
  unsupported: null,
  notChecked: null,
  dropped: null,
  calledOut: null,
  fixed: null,
  answered: null,
  notRejudged: null,
  unresolved: null,
};

function recordFields(producer: ProducerRecord) {
  return {
    attemptId: producer.run.last.key,
    activityType: producer.run.activityType,
    phaseId: producer.run.last.phaseId,
    final: producer.final,
  };
}

function claimRow(claim: Claim): CheckRow {
  const { entry, delivered } = claim;
  return {
    ...EMPTY,
    kind: 'claim',
    key: `${entry.producer.run.last.key}/${entry.obligation.id}`,
    ...recordFields(entry.producer),
    obligationId: entry.obligation.id,
    documentId: entry.obligation.documentId,
    n: entry.obligation.n,
    level: entry.obligation.level,
    answer: entry.answer.status,
    verified: entry.answer.verified,
    codeChecked: claim.codeChecked,
    judged: claim.judgeCall !== null,
    judgeResult: delivered?.result ?? null,
    judgeCall: claim.judgeCall,
    judgeReason: delivered?.reason ?? null,
    judgeReply: delivered === undefined ? null : said(delivered.reply),
    attested: claim.attestedBy.length > 0,
    attestedBy: claim.attestedBy.length === 0 ? null : claim.attestedBy.join(','),
    claimClass: claim.claimClass,
    judgeFix: claim.fix,
  };
}

// Every result of every round of the run when the record is there; else what the summary
// delivered. Never a call a revise carried from its base.
function resultsOf(judge: Judge): { result: string }[] {
  if (judge.record !== null) return judge.record.results;
  return [...(judge.summary?.answers.values() ?? [])].filter((answer) => !isCarried(answer));
}

function judgeRow(producer: ProducerRecord, judge: Judge, claims: readonly Claim[]): CheckRow {
  const results = resultsOf(judge);
  const of = (result: string): number => results.filter((r) => r.result === result).length;
  const fixes = (fix: JudgeFix): number => claims.filter((claim) => claim.fix === fix).length;
  return {
    ...EMPTY,
    kind: 'judge',
    key: producer.run.last.key,
    ...recordFields(producer),
    rounds: judge.record?.rounds ?? judge.summary?.rounds ?? null,
    calls: judge.record?.calls ?? judge.summary?.calls ?? null,
    supports: of('supports'),
    contradicts: of('contradicts'),
    unsupported: of('unsupported'),
    notChecked: of('not_checked'),
    dropped: of('dropped'),
    calledOut: claims.filter((claim) => claim.fix !== null).length,
    fixed: fixes('fixed'),
    answered: fixes('answered'),
    notRejudged: fixes('not_rejudged'),
    unresolved: fixes('unresolved'),
  };
}

// The judge's call against the delivered answer still stands and the doer did not reply.
function standsAgainst(claim: Claim): boolean {
  return (
    claim.entry.producer.final &&
    isProblem(claim.judgeCall) &&
    claim.delivered !== undefined &&
    !said(claim.delivered.reply)
  );
}

function findingFor(claim: Claim): FindingDraft {
  const { entry, delivered } = claim;
  const step = entry.producer.run.activityType;
  const call = claim.judgeCall ?? 'contradicts';
  const how =
    delivered?.result === 'dropped'
      ? `the judge called it ${call} and a follow-up bound kept ${step} from being told`
      : `the judge called it ${call} and ${step} neither fixed nor answered it`;
  return findingOf('advisory', {
    category: 'judge_call_unresolved',
    target: 'target_code',
    title: `${step} delivered its answer to ${entry.obligation.id} as ${entry.answer.status ?? 'answered'}; ${how}${tailOf(': ', delivered?.sentence ?? null)}`,
    step,
    key: entry.obligation.id,
    evidence: [attemptEvidence(entry.producer.run.last, `validation.judge: ${call}`)],
  });
}

export const [doerClaims, doerClaimsExact] = deliveryChecks({
  legacy: 'doer.claims@1',
  current: 'doer.claims@2',
  title: "What backed each of a doer's claims, and no judge's call left standing on one",
  severity: 'advisory',
  run(view, exact) {
    const { producers, entries } = obligationLedger(view, exact);
    const judges = new Map(
      producers.map((producer): [string, Judge] => [
        producer.run.activityRecordId,
        { summary: judgeSummaryOf(producer.run.last), record: judgeRecordOf(producer.run.last) },
      ]),
    );
    const judgeOf = (producer: ProducerRecord): Judge =>
      judges.get(producer.run.activityRecordId) ?? { summary: null, record: null };
    const claims = entries.flatMap((entry) => {
      const claim = claimOf(entry, judgeOf(entry.producer));
      return claim === null ? [] : [claim];
    });
    const judgeRows = producers.flatMap((producer) => {
      const judge = judgeOf(producer);
      if (judge.summary === null && judge.record === null) return [];
      const own = claims.filter((claim) => claim.entry.producer === producer);
      return [judgeRow(producer, judge, own)];
    });
    const rows: CheckRow[] = [...claims.map((claim) => claimRow(claim)), ...judgeRows];
    const sealed = claims.filter((claim) => claim.entry.producer.final);
    const ofSealed = (match: (claim: Claim) => boolean): number =>
      sealed.filter((claim) => match(claim)).length;
    const sumOf = (key: string): number =>
      judgeRows.reduce((total, row) => {
        const value = new Map(Object.entries(row)).get(key);
        return total + (typeof value === 'number' ? value : 0);
      }, 0);
    const result = resultOf(
      claims.length > 0,
      claims.filter((claim) => standsAgainst(claim)).map((claim) => findingFor(claim)),
      {
        rows: rows.length,
        records: new Set(claims.map((claim) => claim.entry.producer.run.activityRecordId)).size,
        claims: sealed.length,
        codeChecked: ofSealed((claim) => claim.codeChecked),
        judged: ofSealed((claim) => claim.judgeCall !== null),
        reviewerAttested: ofSealed((claim) => claim.attestedBy.length > 0),
        claimOnly: ofSealed((claim) => claim.claimClass === 'claim_only'),
        judgeRecords: judgeRows.length,
        judgeRounds: sumOf('rounds'),
        judgeCalls: sumOf('calls'),
        supports: sumOf('supports'),
        contradicts: sumOf('contradicts'),
        unsupported: sumOf('unsupported'),
        notChecked: sumOf('notChecked'),
        dropped: sumOf('dropped'),
        calledOut: sumOf('calledOut'),
        fixed: sumOf('fixed'),
        answered: sumOf('answered'),
        notRejudged: sumOf('notRejudged'),
        unresolved: sumOf('unresolved'),
      },
    );
    return { ...result, rows };
  },
});
