// Which files a submission's evidence must be read from (in-session-doer-validation 1.1, 1.5).
// The conformance and attestation rules are pure; what they check a citation against is what the
// gate holds — the cited file's bytes, read at submit by the capability-level evidence step
// (`judgedGateContext`) — and which files that is depends on the payload. This decides it: one
// citation reader lookup per answer that cites (`LookupRequest`), `must` answers first, which the
// gate turns into the paths to read once it knows what it already holds (`pathsToRead` over the
// files the submission writes, the worktree's listing and the work's files — the same sources the
// rules then look up in; one-citation-reader-and-shared-helpers 4.1).
//
//   needs bytes      `path:line`, `path#Section`, `path:line — quote` (quote_line), `path — test
//                    name` (name_test): the file is read, so the line, the section, the quote and
//                    the test are checked at the gate as the judge reads them — a section of a file
//                    already on disk included (D2a)
//   needs existence  a bare `path` the listing does not have (a file the run created, D6), or with
//                    no listing at all: the file is read to tell
//   needs a search   a bare test name (name_test): the test files under its document's `paths`, in
//                    the work's files — known only once the listing is taken
//   needs none       a file the submission writes with its content (the render supplies it), a
//                    bare path the listing has, evidence `none`
//
// Read order, because a long list is read in batches (a consolidator writes 241 rows): the
// evidence of `must` answers first, then the rest, each in row and item order; every path once.

import type {
  DocumentConformance,
  DocumentEvidence,
  Obligation,
  ObligationLedger,
  UpstreamConformance,
} from '@rogo/api-schemas';
import { furtherLocatorsOf } from '@rogo/api-schemas';

import type { LookupRequest } from '../../../shared/core/domain/citation/index.js';
import { parseLocator } from '../../../shared/core/domain/citation/index.js';
import type { AttestationGateContext } from './attestation-rule.js';
import { producerAnswerOf } from './attestation-rule.js';
import type { CitableFile } from './citable.js';
import type { DocumentConformanceGateContext } from './conformance-rule.js';
import type { DocumentScope } from './evidence-checks.js';
import { documentScopeOf } from './evidence-checks.js';
import { obligationLedgerFor } from './ledger.js';

// The lookups the evidence needs, in read order: `must` answers' first, then the rest. `written`:
// the files the submission writes — what those lookups find first, and never read from disk where
// the render supplies the content (absent: none). `namesTests`: an answer cites a named test —
// where the work's code exists, the gate takes the work's listing to search for a bare name and to
// tell a missing test file from an unread one (absent: none does).
export interface EvidenceReads {
  must: LookupRequest[];
  rest: LookupRequest[];
  written?: CitableFile[];
  namesTests?: true;
}

export const NO_EVIDENCE_READS: EvidenceReads = { must: [], rest: [] };

/**
 * The doer's evidence reads: a lookup per citation of its `holds` answers — per owed obligation
 * (`must` / `explain`) whose evidence is not `none`, and per row that answers a one-obligation
 * document whole. `written`: the files the submission writes, carried for the gate's lookups.
 */
export function answerEvidenceReads(
  rows: readonly DocumentConformance[],
  answers: Pick<DocumentConformanceGateContext, 'profile' | 'ledger'>,
  written: readonly CitableFile[] = [],
): EvidenceReads {
  if (answers.profile === null) return NO_EVIDENCE_READS;
  const ledger = answers.ledger ?? obligationLedgerFor(answers.profile.entries);
  const obligationsOf = obligationsByDocument(ledger);
  const cited = rows.flatMap((row) =>
    row.status === 'holds'
      ? answeredLocators(row, obligationsOf.get(row.documentId) ?? [], answers)
      : [],
  );
  const reads = inReadOrder(cited);
  return written.length > 0 ? { ...reads, written: [...written] } : reads;
}

/**
 * The reviewer's evidence reads: for every row it `confirmed` of a producer's `holds` answer, a
 * lookup of its own locator (in-session-doer-validation 6.2) and of the producer's cite — what the
 * attestation rule checks a confirm against. A `must` obligation's rows first; a producer without
 * a list: a BLOCKING row read with the `must`s.
 */
export function attestationEvidenceReads(
  rows: readonly UpstreamConformance[],
  ctx: Pick<AttestationGateContext, 'producers' | 'documentScopes'>,
): EvidenceReads {
  const producers = new Map(ctx.producers.map((producer) => [producer.activityType, producer]));
  const cited = rows.flatMap((row): Cited[] => {
    if (row.assessment !== 'confirmed') return [];
    const producer = producers.get(row.activityType);
    const answer = producer === undefined ? null : producerAnswerOf(producer, row);
    if (answer?.status !== 'holds' || !readsEvidence(answer.evidence)) return [];
    return [row.locator, answer.locator].flatMap((locator) =>
      locator == null || locator.trim() === ''
        ? []
        : [citedFor(answer.evidence, locator, answer.must, documentScopeOf(row.documentId, ctx))],
    );
  });
  return inReadOrder(cited);
}

/** Two sides' reads as one: every `must` lookup first, then the rest. */
export function mergeEvidenceReads(...reads: readonly EvidenceReads[]): EvidenceReads {
  const written = reads.flatMap((side) => side.written ?? []);
  return {
    must: reads.flatMap((side) => side.must),
    rest: reads.flatMap((side) => side.rest),
    ...(written.length > 0 && { written }),
    ...(reads.some((side) => side.namesTests === true) && { namesTests: true as const }),
  };
}

// One citation's lookup, and whether a `must` answer gives it.
interface Cited {
  request: LookupRequest;
  must: boolean;
}

function inReadOrder(cited: readonly Cited[]): EvidenceReads {
  return {
    must: cited.filter((entry) => entry.must).map((entry) => entry.request),
    rest: cited.filter((entry) => !entry.must).map((entry) => entry.request),
    ...(cited.some((entry) => entry.request.evidenceKind === 'name_test') && {
      namesTests: true as const,
    }),
  };
}

function obligationsByDocument(ledger: ObligationLedger): Map<string, Obligation[]> {
  const byDocument = new Map<string, Obligation[]>();
  for (const obligation of ledger.obligations) {
    const list = byDocument.get(obligation.documentId) ?? [];
    list.push(obligation);
    byDocument.set(obligation.documentId, list);
  }
  return byDocument;
}

// The answers of one `holds` row that cite evidence to read: per owed item — its `locator`, then
// each of its further `locators` (developer-loop-speed-and-judge-convergence 3.3) — or the row's
// own locator when it answers a one-obligation document whole (the conformance rule's reading).
function answeredLocators(
  row: DocumentConformance,
  obligations: readonly Obligation[],
  answers: Pick<DocumentConformanceGateContext, 'profile'>,
): Cited[] {
  const scope = documentScopeOf(row.documentId, answers);
  const items = row.items ?? [];
  if (items.length === 0) {
    const only = obligations.length === 1 ? obligations[0] : undefined;
    return only === undefined ? [] : citedBy(only, row.locator, scope);
  }
  const byN = new Map(obligations.map((obligation) => [obligation.n, obligation]));
  return items.flatMap((item) => {
    const obligation = byN.get(item.n);
    if (obligation === undefined || item.status !== 'holds') return [];
    return [
      ...citedBy(obligation, item.locator, scope),
      ...(item.locator == null || item.locator.trim() === ''
        ? []
        : furtherLocatorsOf(item).flatMap((locator) => citedBy(obligation, locator, scope))),
    ];
  });
}

function citedBy(
  obligation: Obligation,
  locator: string | undefined | null,
  scope: DocumentScope | undefined,
): Cited[] {
  if (obligation.level === 'guideline' || !readsEvidence(obligation.evidence)) return [];
  return locator == null || locator.trim() === ''
    ? []
    : [citedFor(obligation.evidence, locator, obligation.level === 'must', scope)];
}

// The lookup one locator of an evidence kind needs: the place it names (`need: 'place'`), with its
// document's scope for a bare test name to be searched in. A record that names no kind is looked
// up as a citation.
function citedFor(
  evidence: DocumentEvidence | null,
  locator: string,
  must: boolean,
  scope: DocumentScope | undefined,
): Cited {
  return {
    request: {
      locator: parseLocator(locator),
      need: 'place',
      ...(evidence !== null && { evidenceKind: evidence }),
      ...(scope !== undefined && { scope }),
    },
    must,
  };
}

// Whether an evidence kind's check reads the cited file: every kind but `none`, which cites
// nothing. An answer whose record names no kind (`null`) is read, as before.
function readsEvidence(evidence: DocumentEvidence | null): boolean {
  return evidence !== 'none';
}
