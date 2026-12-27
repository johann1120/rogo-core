// What the obligation checks read off a RecordView (design-review-convergence 7.9, 7.10): typed
// reads of a doer's stamped list (`obligationLedger`), its answers item by item
// (`documentConformance[].items`), a reviewer's attestations per obligation
// (`upstreamConformance[].obligationId`) and the digests it attested (`attestedLedgers`), its
// findings with the obligation each names, and the change's areas and files. Records from before
// the ledger carry none of it: a doer's rows are read as one obligation per document, an
// attestation without an obligation id as one of its document. Pure.
//
// Every part of a level record is read through the contract reader (`reads.ts` `doerDeliveryOf`
// / `reviewerVerdictOf`, plan-review-on-the-shared-doer-reviewer-base 2.6), in either layout: the
// ledger is its `obligations.ledger`, the answers and attestations the rows the gate stamped, the
// carried confirms and attested digests its `attestations`, a review's findings its payload. Only
// the intake's classification is read off its own step output, which is no level record.

import {
  DEVELOPER_DELIVERY,
  type DocumentEvidence,
  documentEvidenceSchema,
  hasObligationEvidence,
  obligationLevelSchema,
  obligationProof,
  readDoerDelivery,
} from '@rogo/api-schemas';
import { isUnder } from '@rogo/api-schemas/primitives';

import type { AttemptView, RecordView } from '../../run-analysis/checks/record-view.js';
import {
  activityRuns,
  childOf,
  childrenOf,
  doerDeliveryOf,
  hasArray,
  numberOf,
  payloadOf,
  type Row,
  reviewerVerdictOf,
  rowOf,
  rowsOf,
  stampedAttestationsOf,
  stampedConformanceOf,
  textOf,
} from './reads.js';

// ── the doer's list ───────────────────────────────────────────────────────

// `obligation`: an item of a stamped list. `document`: a record from before the ledger, whose
// rows are read as one obligation per document.
export type Granularity = 'obligation' | 'document';

export interface ListedObligation {
  // `<documentId>#<n>`, or the document id on a record from before the ledger.
  id: string;
  documentId: string;
  n: number | null;
  level: string | null;
  granularity: Granularity;
  digest?: string | null;
  evidence?: DocumentEvidence | undefined;
}

export interface DoerList {
  // The stamped list's digest; null on a record from before the ledger.
  digest: string | null;
  obligations: ListedObligation[];
}

// A pre-ledger row's severity as the level it would carry today.
function levelOfSeverity(severity: string | null): string | null {
  if (severity === 'blocking') return 'must';
  if (severity === 'advisory') return 'explain';
  if (severity === 'info') return 'guideline';
  return null;
}

// The ledger as stored (`obligations.storedLedger`), read leniently: any `{ digest, obligations }`,
// each item that names an id and a document — as the audit always read it, a ledger the schema
// refuses included.
function stampedListOf(attempt: AttemptView, exact: boolean): DoerList | null {
  const ledger = rowOf(doerDeliveryOf(attempt).obligations.storedLedger);
  const digest = textOf(ledger, 'digest');
  if (ledger === null || digest === null || !hasArray(ledger, 'obligations')) return null;
  const seen = new Set<string>();
  const obligations = childrenOf(ledger, 'obligations').flatMap((item): ListedObligation[] => {
    const id = textOf(item, 'id');
    const documentId = textOf(item, 'documentId');
    if (id === null || documentId === null || seen.has(id)) return [];
    seen.add(id);
    return [
      {
        id,
        documentId,
        n: numberOf(item, 'n'),
        level: textOf(item, 'level'),
        granularity: 'obligation',
        ...(exact && {
          digest: textOf(item, 'digest'),
          evidence: documentEvidenceSchema.safeParse(textOf(item, 'evidence')).data,
        }),
      },
    ];
  });
  return { digest, obligations };
}

/**
 * The list an attempt answered: its stamped `obligationLedger`, else — a record from before the
 * ledger — one obligation per `documentConformance` row. Null when it answered nothing.
 */
export function doerListOf(attempt: AttemptView, exact = false): DoerList | null {
  const stamped = stampedListOf(attempt, exact);
  if (stamped !== null) return stamped;
  const rows = answerRowsOf(attempt);
  if (rows.length === 0) return null;
  const seen = new Set<string>();
  const obligations = rows.flatMap((row): ListedObligation[] => {
    if (seen.has(row.documentId)) return [];
    seen.add(row.documentId);
    return [
      {
        id: row.documentId,
        documentId: row.documentId,
        n: null,
        level: levelOfSeverity(row.severity),
        granularity: 'document',
      },
    ];
  });
  return { digest: null, obligations };
}

const ANSWERED_LEVELS: ReadonlySet<string> = new Set([
  'must',
  'judgement',
  'explain',
  'non-blocking',
]);

/**
 * Whether the doer owes an answer to it: any level but `guideline` (`must`, `judgement`, `explain`,
 * `non-blocking`); a pre-ledger document if blocking.
 */
export function isOwed(obligation: ListedObligation): boolean {
  if (obligation.granularity === 'document') return obligation.level === 'must';
  return obligation.level !== null && ANSWERED_LEVELS.has(obligation.level);
}

export function proofOf(
  obligation: ListedObligation,
  answer: Answer | null,
  assessments: string[] = [],
) {
  const level = obligationLevelSchema.safeParse(obligation.level);
  if (!level.success || obligation.granularity === 'document') return null;
  return obligationProof({
    level: level.data,
    answer: answer?.status ?? null,
    evidenceKind: obligation.evidence,
    evidence: hasObligationEvidence(answer),
    assessments,
  });
}

// ── the doer's answers ────────────────────────────────────────────────────

interface AnswerItem {
  n: number;
  status: string | null;
  // What the gate checked of this answer; null on an item stored before it was stamped per item.
  verified: string | null;
  locator: string | null;
  // Its further locators (`locators`), as stored; `[]` when it gives none.
  locators: string[];
  reason: string | null;
}

interface AnswerRow {
  documentId: string;
  status: string | null;
  verified: string | null;
  severity: string | null;
  locator: string | null;
  locators: string[];
  reason: string | null;
  items: AnswerItem[];
}

function answerRowsOf(attempt: AttemptView): AnswerRow[] {
  return (stampedConformanceOf(attempt) ?? []).flatMap((row): AnswerRow[] => {
    const documentId = textOf(row, 'documentId');
    if (documentId === null) return [];
    return [
      {
        documentId,
        status: textOf(row, 'status'),
        verified: textOf(row, 'verified'),
        severity: textOf(row, 'severity'),
        locator: textOf(row, 'locator'),
        locators: stringsIn(row, 'locators'),
        reason: textOf(row, 'reason'),
        items: childrenOf(row, 'items').flatMap((item): AnswerItem[] => {
          const n = numberOf(item, 'n');
          return n === null
            ? []
            : [
                {
                  n,
                  status: textOf(item, 'status'),
                  verified: textOf(item, 'verified'),
                  locator: textOf(item, 'locator'),
                  locators: stringsIn(item, 'locators'),
                  reason: textOf(item, 'reason'),
                },
              ];
        }),
      },
    ];
  });
}

export interface Answer {
  // `holds`, `not_applicable`, `not_followed` (an item's) or `waived` (its document's row).
  status: string | null;
  verified: string | null;
  locator: string | null;
  // Its further locators, as stored (`[]`: none) — with `status` and `locator`, what the answer's
  // digest hashes (`answerDigest`, through `furtherLocatorsOf`).
  locators: string[];
  reason: string | null;
}

// The rows an attempt filed, by document.
export type Answers = ReadonlyMap<string, AnswerRow>;

export function answersOf(attempt: AttemptView): Answers {
  return new Map(answerRowsOf(attempt).map((row) => [row.documentId, row]));
}

/**
 * The doer's answer to one obligation, as the gate reads it: a `waived` or `not_applicable` row
 * covers its document's items; a `holds` row answers item by item, and a document whose only
 * obligation is `#1` may be answered by its row alone. Null: unanswered.
 */
export function answerTo(
  obligation: ListedObligation,
  list: DoerList,
  answers: Answers,
): Answer | null {
  const row = answers.get(obligation.documentId);
  if (row === undefined) return null;
  const whole = {
    status: row.status,
    verified: row.verified,
    locator: row.locator,
    locators: row.locators,
    reason: row.reason,
  };
  if (obligation.granularity === 'document') return whole;
  if (row.status === 'waived' || row.status === 'not_applicable') return whole;
  const item = row.items.find((entry) => entry.n === obligation.n);
  if (item !== undefined) {
    return {
      status: item.status,
      // The item's own stamp; an item stored before it was stamped carries its row's.
      verified: item.verified ?? row.verified,
      locator: item.locator,
      locators: item.locators,
      reason: item.reason,
    };
  }
  const ofDocument = list.obligations.filter((o) => o.documentId === obligation.documentId);
  return ofDocument.length === 1 && obligation.n === 1 ? whole : null;
}

// ── the reviewer's attestations ───────────────────────────────────────────

export interface ObligationAttestation {
  carriedFrom?: string;
  // The producer's activity type.
  producer: string;
  // The obligation id, or the document id where the row names none (a pre-ledger attestation).
  key: string;
  documentId: string;
  assessment: string | null;
  reason: string | null;
  // Where the reviewer looked (in-session-doer-validation 6.1); null on a row stored before, or
  // one that gave none.
  locator: string | null;
}

/** The attestations an attempt's output filed; null when it attests nothing (it is no reviewer). */
export function obligationAttestationsOf(attempt: AttemptView): ObligationAttestation[] | null {
  const rows = stampedAttestationsOf(attempt);
  if (rows === null) return null;
  return rows.flatMap((row): ObligationAttestation[] => {
    const producer = textOf(row, 'activityType');
    const obligationId = textOf(row, 'obligationId');
    const documentId =
      textOf(row, 'documentId') ??
      (obligationId?.includes('#') === true
        ? obligationId.slice(0, obligationId.lastIndexOf('#'))
        : null);
    if (producer === null || documentId === null) return [];
    return [
      {
        producer,
        key: obligationId ?? documentId,
        documentId,
        assessment: textOf(row, 'assessment'),
        reason: textOf(row, 'reason'),
        locator: textOf(row, 'locator'),
      },
    ];
  });
}

// A confirm a reviewer carried from an earlier round of its gate run instead of attesting it again
// (obligation-list-review-and-scoped-revision 4.3, `review-and-ship.recheckScope: failed`).
export interface CarriedConfirmRead {
  producer: string;
  obligationId: string;
  // The record that made the confirm, and its round; null when the stamp does not name them.
  fromRecordId: string | null;
  round: number | null;
}

/** `carriedConfirms`: the confirms the reviewer carried, by producer and obligation; `[]` for none. */
export function carriedConfirmsOf(attempt: AttemptView): CarriedConfirmRead[] {
  const carried = rowsOf(reviewerVerdictOf(attempt).attestations.carriedConfirms);
  return carried.flatMap((row): CarriedConfirmRead[] => {
    const producer = textOf(row, 'producer');
    const obligationId = textOf(row, 'obligationId');
    if (producer === null || obligationId === null) return [];
    return [
      {
        producer,
        obligationId,
        fromRecordId: textOf(row, 'fromRecordId'),
        round: numberOf(row, 'round'),
      },
    ];
  });
}

export function assessmentRowsOf(
  attempt: AttemptView,
  exact: boolean,
): ObligationAttestation[] | null {
  const rows = obligationAttestationsOf(attempt);
  if (!exact) return rows;
  const assessments = rows ?? [];
  for (const { producer, obligationId, fromRecordId } of carriedConfirmsOf(attempt)) {
    if (
      !fromRecordId ||
      assessments.some((row) => row.producer === producer && row.key === obligationId)
    )
      continue;
    assessments.push({
      producer,
      key: obligationId,
      documentId: obligationId.split('#')[0] ?? obligationId,
      assessment: 'confirmed',
      reason: null,
      locator: null,
      carriedFrom: fromRecordId,
    });
  }
  return assessments.length > 0 ? assessments : rows;
}

/** `attestedLedgers`: the digest of each producer's list the reviewer attested, by producer. */
export function attestedLedgersOf(attempt: AttemptView): ReadonlyMap<string, string> {
  const ledgers = reviewerVerdictOf(attempt).attestations.attestedLedgers;
  return new Map(
    Object.entries(ledgers).flatMap(([producer, digest]) =>
      typeof digest === 'string' ? [[producer, digest] as const] : [],
    ),
  );
}

// ── the reviewer's findings ───────────────────────────────────────────────

export interface ReviewFinding {
  id: string;
  // The contract's own weight word: `must_fix` / `question` / `suggestion`, `blocking` / `major`
  // / `minor` / `nit`, `blocker` / `major` / `minor` / `note`.
  weight: string;
  // Whether that word blocks: `must_fix`, `blocking`, `blocker`.
  blocking: boolean;
  obligationId: string | null;
  text: string;
  // A code review's cited file.
  file: string | null;
}

const BLOCKING_WEIGHTS = new Set(['must_fix', 'blocking', 'blocker']);

// The intake's assessment (a step output, no level record): its payload, else its draft.
function intakePayloadOf(output: Row | null): Row | null {
  return (
    childOf(output, 'payload') ??
    childOf(output, 'structuredVerdict') ??
    childOf(output, 'submitted')
  );
}

function textOfFacts(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === 'string').join(' ');
  }
  return '';
}

function findingOf(row: Row, index: number, weightKey: string, textKey: string): ReviewFinding {
  const weight = textOf(row, weightKey) ?? 'unknown';
  return {
    id: textOf(row, 'id') ?? `i${String(index + 1)}`,
    weight,
    blocking: BLOCKING_WEIGHTS.has(weight),
    obligationId: textOf(row, 'obligationId'),
    text: textOfFacts(new Map(Object.entries(row)).get(textKey)),
    file: textOf(row, 'file'),
  };
}

/**
 * A review's findings, read off the three stored shapes: a design or plan review's `comments`
 * (kind), a code review's `findings` (severity) and a final review's `issues` (severity).
 */
export function reviewFindingsOf(attempt: AttemptView): ReviewFinding[] {
  // The contract's payload, a person's structured verdict, or an interactive session's submission.
  const verdict = payloadOf(attempt);
  return [
    ...childrenOf(verdict, 'comments').map((row, i) => findingOf(row, i, 'kind', 'comment')),
    ...childrenOf(verdict, 'findings').map((row, i) => findingOf(row, i, 'severity', 'finding')),
    ...childrenOf(verdict, 'issues').map((row, i) => findingOf(row, i, 'severity', 'description')),
  ];
}

// The codes a refused submit names (`SubmitRejection.codes`, 0.13.0 on).
export function refusalCodesOf(attempt: AttemptView): string[][] {
  return rowsOf(attempt.submitRejections).map((rejection) => {
    const codes = new Map(Object.entries(rejection)).get('codes');
    return Array.isArray(codes)
      ? codes.filter((code): code is string => typeof code === 'string')
      : [];
  });
}

// A person delivered this attempt's verdict: it was a ticket, and a ticket's deliverable reaches
// its contract through the person's path (`reconcile/contract-finalize.ts`, `submittedBy:
// 'person'`). The ledger's verdict and blocking-finding rules hold an agent's submission only (7.5).
export function byPerson(attempt: AttemptView): boolean {
  return attempt.tickets.length > 0;
}

// ── the change ────────────────────────────────────────────────────────────

export interface ClassifiedArea {
  area: string;
  role: string;
}

// The intake's classification (`areas[{area, role}]`, hoisted or in its payload).
export function classifiedAreasOf(view: RecordView): ClassifiedArea[] {
  // The CR functional area list's last revision, when the record has one (15-functional-domain-
  // gates): the classification every step ran on.
  const listed = listedAreasOf(view);
  if (listed !== null) return listed;
  const intake = activityRuns(view).findLast((run) => run.activityType === 'request_intake');
  if (intake === undefined) return [];
  const output = intake.last.outputData;
  const source = hasArray(output, 'areas') ? output : intakePayloadOf(output);
  return childrenOf(source, 'areas').flatMap((row): ClassifiedArea[] => {
    const area = textOf(row, 'area');
    return area === null || area === '' ? [] : [{ area, role: textOf(row, 'role') ?? 'touched' }];
  });
}

/** The CR's primary area, as intake classified it; null when it never did. */
export function primaryAreaOf(view: RecordView): string | null {
  const areas = classifiedAreasOf(view);
  return (areas.find((a) => a.role === 'primary') ?? areas[0])?.area ?? null;
}

// The files a developer attempt changed: its payload's (a prose developer's top-level list is its
// payload's, read so by the reader).
export function changedPathsOf(attempt: AttemptView): string[] {
  const payload = doerDeliveryOf(attempt).payload;
  return [
    ...new Set(
      childrenOf(payload, 'fileChanges').flatMap((change) => {
        const path = textOf(change, 'filePath');
        return path === null || path === '' ? [] : [path];
      }),
    ),
  ];
}

// The code map's areas the attempt's change landed in (`touchedAreas`), `unclaimed` left out.
export function touchedAreasOf(attempt: AttemptView): string[] {
  // The developer's extension part, read as one on any record (as the hoisted key always was).
  const value: unknown = readDoerDelivery(attempt.outputData, {
    extension: DEVELOPER_DELIVERY,
  }).touchedAreas;
  if (!Array.isArray(value)) return [];
  return value.filter(
    (area): area is string => typeof area === 'string' && area !== '' && area !== 'unclaimed',
  );
}

export interface DocumentScope {
  functionalAreas: string[];
  paths: string[];
  excludePaths: string[];
}

function stringsIn(row: Row, key: string): string[] {
  const value = new Map(Object.entries(row)).get(key);
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

/**
 * The scope of each document delivered to an attempt (`documents_delivered.scopes`, 7.10), by id;
 * null on a record from before the scopes were kept.
 */
export function deliveredScopesOf(attempt: AttemptView): ReadonlyMap<string, DocumentScope> | null {
  const delivered = attempt.documentsDelivered;
  if (delivered === null || !hasArray(delivered, 'scopes')) return null;
  return new Map(
    childrenOf(delivered, 'scopes').flatMap((row) => {
      const id = textOf(row, 'id');
      return id === null
        ? []
        : [
            [
              id,
              {
                functionalAreas: stringsIn(row, 'functionalAreas'),
                paths: stringsIn(row, 'paths'),
                excludePaths: stringsIn(row, 'excludePaths'),
              },
            ] as const,
          ];
    }),
  );
}

/**
 * Whether a document's scope names this file: under one of its paths and none of its exclusions.
 * `paths` are literal directory prefixes, and under is `isUnder` — the gate's own answer
 * (`select.ts`), so the audit counts a file reached by the documents the gate selected for it.
 */
export function scopeHasPath(scope: DocumentScope, file: string): boolean {
  if (scope.excludePaths.some((prefix) => isUnder(file, prefix))) return false;
  return scope.paths.some((prefix) => isUnder(file, prefix));
}

export function isScoped(scope: DocumentScope): boolean {
  return scope.functionalAreas.length > 0 || scope.paths.length > 0;
}

// The last revision of the CR's functional area list (the `functional_area_list` part), as
// classified areas; null when the record has none.
function listedAreasOf(view: RecordView): ClassifiedArea[] | null {
  const last = view.functionalAreaList?.at(-1);
  if (last === undefined || !Array.isArray(last['entries'])) return null;
  return last['entries'].flatMap((entry: unknown): ClassifiedArea[] => {
    if (typeof entry !== 'object' || entry === null) return [];
    const { functionalAreaId, role } = entry as Record<string, unknown>;
    return typeof functionalAreaId === 'string' && functionalAreaId !== ''
      ? [{ area: functionalAreaId, role: typeof role === 'string' ? role : 'touched' }]
      : [];
  });
}
