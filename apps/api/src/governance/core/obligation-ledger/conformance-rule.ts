// The doer's half of the obligation ledger (doc-catalog Phase 5; per obligation since
// design-review-convergence 7.3). One reusable check, run by the submit gate for every contract
// that answers obligations (`answersObligations`) — pure and synchronous, inside handlers that
// already run, so replay-safe by construction.
//
// What it demands: one `documentConformance` row per delivered document that owes something — a
// document with at least one `must` or `explain` obligation on the doer's list — and, on a row
// that says `holds`, an answer per owed obligation (`items`):
//
//   must     holds + the evidence the document names, or not_applicable + a reason
//   explain  holds + evidence, not_followed + a reason, or not_applicable + a reason
//   guideline  listed; nothing owed
//
// A row that waives the document (citing an ACCEPTED decision) or says it does not apply (with a
// reason, and only for a document scoped to something) covers its items. A document whose list is
// the one obligation `#1` may be answered by the row alone, as before the ledger.
//
// A `holds` that cites is checked as far as the gate holds the bytes (in-session-doer-validation
// 1.3–1.5; `evidence-checks.ts`): the cited path exists, a `#section` is one the file has, a
// `path:line` is a line the file has, a `quote_line`'s text is within a few lines of its line, a
// named test is declared (refused missing only where the work's code exists) — for an item's
// `locator` and each of its further `locators` (developer-loop-speed-and-judge-convergence 3.3)
// alike. What a locator names, and whether it is there, is the citation reader's (`parseLocator`,
// `lookup`; one-citation-reader-and-shared-helpers 4.1) — the judge's too, so what the gate accepts
// the judge can read: a section of a file already on disk is checked like one of a file the
// submission writes. Bytes it does not hold are not checked. A row that holds also passes its
// document's own `check:` where the work's code exists (Phase 3, `document-checks.ts`).
//
// A `cite_file` answer may cite a claim instead of a file (verified-review-cycle 1.4): `claim:k3`,
// one this delivery states, or `claim:<producer>/k3`, one an upstream delivery stated — looked up in
// the claim catalogue the gate holds (`claims`). One it holds resolves (and is stamped `checked`);
// one it does not is `obligation_citation_missing`, naming the claims the doer may cite. A claim
// answers a work-answered obligation only when it is this delivery's own (`work-citation.ts`).
// A claim is a `must`'s evidence only when it is a truth claim (verified-review-cycle 3.3): the
// deterministic checks settled it, or its kind is one the reading verifier is admitted for — what
// its catalogue entry says (`ClaimRef.settled` / `admitted`, data from whoever built the
// catalogue). One that is neither is the doer's assumption: `obligation_claim_assumed`. Either flag
// not known: not checked.
//
// No item asks for its answer as a table (design-levels-adoption 6.2: the document lint refuses
// one): every answer is a plain answer, held as above. A table item's `rows` a detail stored before
// carries are read by nothing here.
//
// Every finding is returned, so one denial names everything still owed; the unaddressed
// obligations are re-emitted, with their text, so the model never has to remember them.

import type {
  DocumentConformance,
  Obligation,
  ObligationAnswer,
  ObligationLedger,
} from '@rogo/api-schemas';
import { furtherLocatorsOf } from '@rogo/api-schemas';
import { andMore, truncate } from '@rogo/api-schemas/primitives';
import type {
  ClaimCatalogue,
  Listing,
  Locator,
  SectionCandidate,
  SourceEntry,
} from '../../../shared/core/domain/citation/index.js';
import {
  claimKey,
  isClaimLocator,
  parseLocator,
} from '../../../shared/core/domain/citation/index.js';
import type {
  DocumentProfile,
  DocumentProfileEntry,
} from '../document-driven-governance/profile.js';
import { effectiveSeverity, hasScope } from '../document-driven-governance/select.js';
import type { CitableFile } from './citable.js';
import type { DocumentCheckContext, DocumentCheckFinding } from './document-checks.js';
import {
  documentCheckFinding,
  documentCheckPassed,
  renderDocumentCheckFailed,
} from './document-checks.js';
import type { EvidenceCheck, NameTestMissingFinding } from './evidence-checks.js';
import {
  checkEvidence,
  lookupAtGate,
  nameTestMissingFinding,
  QUOTE_LINE_WINDOW,
  quotedLocatorOf,
  renderNameTestMissing,
} from './evidence-checks.js';
import { obligationLedgerFor } from './ledger.js';
import type { WorkCitationFinding } from './work-citation.js';
import { renderWorkCitationFinding, workCitationFinding } from './work-citation.js';

// `codeExists`, `workFiles`, `documentScripts` (`DocumentCheckContext`): the work at submit, put
// on by the submit gate where the work's code exists — what a named test (1.5) and a document's
// own check (Phase 3) are checked against.
export interface DocumentConformanceGateContext extends DocumentCheckContext {
  // The per-activity profile the prompt delivered (GateContextInput's
  // `documentProfile`); null when the activity received no documents — the
  // rule then passes trivially.
  profile: DocumentProfile | null;
  // The doer's list — `obligationLedgerFor(profile.entries)`, computed once by the gate context.
  // Absent: derived from `profile` here.
  ledger?: ObligationLedger | null;
  // Tri-state worktree predicate, the snapshot taken before the run: `null` = the snapshot
  // failed, citations are NOT CHECKED (accepted + logged) — "we failed to look" is never "passed"
  // and never a denial. Read where there is no `listing`.
  pathExists: ((relPath: string) => boolean) | null;
  // The worktree's typed listing taken at submit (`judgedGateContext`,
  // one-citation-reader-and-shared-helpers 3.7): what a cited path the gate did not read is looked
  // up in, in place of `pathExists`. Null: it could not be taken. Absent: not taken.
  listing?: Listing | null;
  // The files the submission itself writes (its rendered deliverables — the design's documents,
  // the release plan's plan file; the developer's created files), repo-relative and normalised: a
  // citation of one resolves whatever the snapshot says, and a `path#section` citation of one
  // must name a section its content has (or, where its render failed, one of the `sections` it
  // names). Put on by the submit gate from the contract's `citablePaths` (`withWrittenWork`), so
  // the rule and the output's stamp read the same files. Absent: none.
  written?: readonly CitableFile[];
  // What the gate read at submit (`judgedGateContext`'s evidence reads, `sourceEntryOf`):
  // repo-relative path → its bytes, a directory's entries, or why it has none (a plain null: the
  // read failed or hit a cap) — that file's content checks are then NOT CHECKED, and a path that
  // read absent is not there. A path absent from the map was not read. A `written` file's own
  // `content` wins over the map. Absent: nothing was read; every content check is not checked.
  contents?: ReadonlyMap<string, SourceEntry | string | null>;
  // The claims a `claim:` locator may name (verified-review-cycle 1.4), by citation key: this
  // delivery's own, bare (`k3`) and by its producer (`detailed_design/k3`), and its upstream
  // deliveries' (`<producer>/k3`) — `withOwnClaims` over `withUpstreamClaims`'. Put on by the submit
  // gate beside `written`. Absent: not known — a claim citation is not checked.
  claims?: ClaimCatalogue;
  // Ids of ACCEPTED decisions — what a waiver must cite.
  acceptedDecisionIds: readonly string[];
  // Where a not-checked notice goes; optional because gates are pure and a
  // caller may have nowhere to log.
  warn?: (message: string) => void;
}

// An obligation as a finding names it: its id, level and text, so the denial can re-emit it.
export type OwedObligation = Pick<Obligation, 'id' | 'level' | 'text'>;

export type DocumentConformanceFinding =
  | { rule: 'doc_unknown_id'; ids: string[]; known: string[] }
  | { rule: 'doc_rows_missing'; entries: { id: string; owed: OwedObligation[] }[] }
  | { rule: 'doc_locator_missing'; documentIds: string[]; evidence: string[] }
  | {
      rule: 'doc_citation_missing';
      rows: ({ documentId: string; locator: string } & ClaimMiss)[];
      written?: string[];
    }
  | { rule: 'doc_not_applicable_unscoped'; documentIds: string[] }
  | { rule: 'doc_reason_missing'; documentIds: string[] }
  | {
      rule: 'doc_waiver_uncited';
      rows: { documentId: string; decisionId: string | null }[];
      known: string[];
    }
  | { rule: 'obligation_answer_missing'; owed: OwedObligation[] }
  | { rule: 'obligation_unknown_item'; ids: string[] }
  | { rule: 'obligation_must_not_followed'; ids: string[] }
  | { rule: 'obligation_evidence_missing'; items: { id: string; evidence: string }[] }
  | {
      rule: 'obligation_citation_missing';
      items: ({ id: string; locator: string } & ClaimMiss)[];
      written?: string[];
    }
  // A `path#section` naming a section the file does not have — or one it has more than once
  // (`ambiguous`, each with its line), which the doer must cite by its line instead.
  | {
      rule: 'citation_section_missing';
      items: {
        id: string;
        locator: string;
        sections: string[];
        ambiguous?: SectionCandidate[];
      }[];
    }
  // A `path:line` whose line the file does not have (in-session-doer-validation 1.3).
  | {
      rule: 'citation_line_out_of_range';
      items: { id: string; locator: string; line: number; lineCount: number }[];
    }
  // A `quote_line` answer whose locator is not `path:line — quoted text` (1.4).
  | { rule: 'quote_line_malformed'; items: { id: string; locator: string }[] }
  // A quote that is not within QUOTE_LINE_WINDOW lines of its line; `actual` is that line now.
  | {
      rule: 'quote_line_mismatch';
      items: { id: string; locator: string; line: number; actual: string }[];
    }
  | { rule: 'obligation_reason_missing'; ids: string[] }
  // A `must` whose evidence is a claim that is only the doer's assumption (3.3): neither settled by
  // the deterministic checks nor of a kind admitted to reading. `claim`: its catalogue key.
  | {
      rule: 'obligation_claim_assumed';
      items: { id: string; locator: string; claim: string; kind: string }[];
    }
  // A work-answered obligation's `holds` that does not cite the work (in-session-doer-validation
  // 2.2, `work-citation.ts`).
  | WorkCitationFinding
  // A named test that is not there, where the work's code exists (1.5, `evidence-checks.ts`).
  | NameTestMissingFinding
  // A document's own check that fails on the work (Phase 3, `document-checks.ts`).
  | DocumentCheckFinding;

// A citation that names a claim the catalogue does not hold (verified-review-cycle 1.4): every key
// the doer may cite instead (`claims`). Absent on a citation of a path.
export interface ClaimMiss {
  claims?: string[];
}

// What the rule reads, resolved once per call.
interface Judged {
  rows: readonly DocumentConformance[];
  byId: Map<string, DocumentProfileEntry>;
  obligationsOf: Map<string, Obligation[]>;
  ctx: DocumentConformanceGateContext;
  // The content check of every `holds` answer that cites (`contentChecks`), run once.
  checks: CheckedAnswer[];
}

// One `holds` answer's content check: the obligation it answers (a whole row answers its `#1`).
interface CheckedAnswer {
  id: string;
  locator: string;
  check: EvidenceCheck;
}

type Rule = (input: Judged) => DocumentConformanceFinding | null;

/** Every finding on the rows, in rule order; `[]` to allow. */
export function documentConformanceFindings(
  rows: readonly DocumentConformance[],
  ctx: DocumentConformanceGateContext,
): DocumentConformanceFinding[] {
  if (ctx.profile === null) return [];
  const ledger = ctx.ledger ?? obligationLedgerFor(ctx.profile.entries);
  const obligationsOf = new Map<string, Obligation[]>();
  for (const obligation of ledger.obligations) {
    const list = obligationsOf.get(obligation.documentId) ?? [];
    list.push(obligation);
    obligationsOf.set(obligation.documentId, list);
  }
  const input: Judged = {
    rows,
    byId: new Map(ctx.profile.entries.map((entry) => [entry.id, entry])),
    obligationsOf,
    ctx,
    checks: [],
  };
  input.checks = contentChecks(input);
  return [
    ...RULES.map((rule) => rule(input)).filter(
      (finding): finding is DocumentConformanceFinding => finding !== null,
    ),
  ];
}

/** The corrective-deny reason, or null to allow — every finding, numbered when several. */
export function documentConformanceReason(
  rows: readonly DocumentConformance[],
  ctx: DocumentConformanceGateContext,
): string | null {
  const findings = documentConformanceFindings(rows, ctx);
  const [only] = findings;
  if (only === undefined) return null;
  if (findings.length === 1) return renderDocumentConformanceFinding(only);
  return findings
    .map((finding, index) => `${String(index + 1)}. ${renderDocumentConformanceFinding(finding)}`)
    .join('\n');
}

const owes = (obligation: Obligation): boolean => obligation.level !== 'guideline';

function owedOf(input: Judged, documentId: string): Obligation[] {
  return (input.obligationsOf.get(documentId) ?? []).filter((obligation) => owes(obligation));
}

// A `holds` row with no items answering a document whose list is the one obligation `#1` — a
// rule, or a document that lists nothing: the row is the answer, as before the ledger.
function rowAnswersWhole(row: DocumentConformance, input: Judged): Obligation | null {
  if (row.status !== 'holds' || (row.items?.length ?? 0) > 0) return null;
  const all = input.obligationsOf.get(row.documentId) ?? [];
  const only = all.length === 1 ? all[0] : undefined;
  return only !== undefined && owes(only) ? only : null;
}

// The holds rows whose owed obligations are answered item by item.
function itemRows(input: Judged): { row: DocumentConformance; items: ObligationAnswer[] }[] {
  return input.rows
    .filter((row) => row.status === 'holds' && input.byId.has(row.documentId))
    .filter((row) => rowAnswersWhole(row, input) === null)
    .map((row) => ({ row, items: row.items ?? [] }));
}

// Each answered item with the obligation it answers (unknown numbers left out).
function answered(input: Judged): { obligation: Obligation; item: ObligationAnswer }[] {
  return itemRows(input).flatMap(({ row, items }) => {
    const byN = new Map((input.obligationsOf.get(row.documentId) ?? []).map((o) => [o.n, o]));
    return items.flatMap((item) => {
      const obligation = byN.get(item.n);
      return obligation === undefined || !owes(obligation) ? [] : [{ obligation, item }];
    });
  });
}

// Every citation of an item that holds: its `locator` as given, then each of its further `locators`
// (developer-loop-speed-and-judge-convergence 3.3) — every one checked as `locator` is. An item
// with `locator` alone yields `[locator]`, read exactly as before.
function itemLocators(item: ObligationAnswer): string[] {
  return nonEmpty(item.locator) ? [item.locator, ...furtherLocatorsOf(item)] : [];
}

// Every `holds` answer that carries a locator — a row answering its document whole, and each
// item, once per citation — with the obligation it answers.
function citedAnswers(input: Judged): { obligation: Obligation; locator: string }[] {
  return [
    ...input.rows.flatMap((row) => {
      const only = rowAnswersWhole(row, input);
      return only !== null && nonEmpty(row.locator)
        ? [{ obligation: only, locator: row.locator }]
        : [];
    }),
    ...answered(input).flatMap(({ obligation, item }) =>
      item.status === 'holds' ? itemLocators(item).map((locator) => ({ obligation, locator })) : [],
    ),
  ];
}

// The content check of each cited answer (`evidence-checks.ts`). A failed read is said out loud,
// as a missing snapshot is: not checked, never passed and never a denial.
function contentChecks(input: Judged): CheckedAnswer[] {
  return citedAnswers(input).map(({ obligation, locator }) => {
    const check = checkEvidence(obligation.evidence, locator, input.ctx, obligation.documentId);
    if (check.outcome === 'not_checked' && check.reason === 'read_failed') {
      input.ctx.warn?.(
        `documents: evidence for ${obligation.id} (${locator}) not checked — the file could not be read at submit`,
      );
    }
    return { id: obligation.id, locator, check };
  });
}

// Rows must name delivered documents — a row against a document nobody delivered is either a
// typo or an answer to a different profile.
const unknownRule: Rule = (input) => {
  const unknown = input.rows.map((row) => row.documentId).filter((id) => !input.byId.has(id));
  return unknown.length > 0
    ? { rule: 'doc_unknown_id', ids: [...new Set(unknown)], known: [...input.byId.keys()] }
    : null;
};

// Exhaustive over what is owed: every document with a must or explain obligation has a row.
const rowsMissingRule: Rule = (input) => {
  const filed = new Set(input.rows.map((row) => row.documentId));
  const missing = [...input.byId.keys()]
    .filter((id) => !filed.has(id))
    .map((id) => ({ id, owed: owedOf(input, id).map((obligation) => owedView(obligation)) }))
    .filter((entry) => entry.owed.length > 0);
  return missing.length > 0 ? { rule: 'doc_rows_missing', entries: missing } : null;
};

// A `holds` answered by the row alone carries the evidence its document names.
const wholeLocatorRule: Rule = (input) => {
  const missing = input.rows.flatMap((row) => {
    const only = rowAnswersWhole(row, input);
    if (only === null || only.evidence === 'none' || nonEmpty(row.locator)) return [];
    return [{ documentId: row.documentId, evidence: only.evidence }];
  });
  return missing.length > 0
    ? {
        rule: 'doc_locator_missing',
        documentIds: missing.map((entry) => entry.documentId),
        evidence: missing.map((entry) => entry.evidence),
      }
    : null;
};

const wholeCitationRule: Rule = (input) => {
  const bad = input.rows.flatMap((row) => {
    const only = rowAnswersWhole(row, input);
    if (only === null || !nonEmpty(row.locator)) return [];
    const miss = citationMiss(only.evidence, row.locator, row.documentId, input.ctx);
    return miss === null ? [] : [{ documentId: row.documentId, locator: row.locator, ...miss }];
  });
  return bad.length > 0
    ? { rule: 'doc_citation_missing', rows: bad, ...writtenHint(input.ctx) }
    : null;
};

// A document scoped by nothing (no paths, no areas, no request kinds) reached this activity by
// subject and audience alone — there is nothing left for it to not-apply to.
const unscopedRule: Rule = (input) => {
  const ids = input.rows
    .filter((row) => row.status === 'not_applicable')
    .filter((row) => {
      const entry = input.byId.get(row.documentId);
      return entry !== undefined && !hasScope(entry);
    })
    .map((row) => row.documentId);
  return ids.length > 0 ? { rule: 'doc_not_applicable_unscoped', documentIds: ids } : null;
};

const rowReasonRule: Rule = (input) => {
  const ids = input.rows
    .filter((row) => row.status === 'not_applicable' && input.byId.has(row.documentId))
    .filter((row) => !nonEmpty(row.reason))
    .map((row) => row.documentId);
  return ids.length > 0 ? { rule: 'doc_reason_missing', documentIds: ids } : null;
};

const waiverRule: Rule = (input) => {
  const uncited = input.rows
    .filter((row) => row.status === 'waived' && input.byId.has(row.documentId))
    .filter(
      (row) =>
        row.decisionId === undefined || !input.ctx.acceptedDecisionIds.includes(row.decisionId),
    )
    .map((row) => ({ documentId: row.documentId, decisionId: row.decisionId ?? null }));
  return uncited.length > 0
    ? { rule: 'doc_waiver_uncited', rows: uncited, known: [...input.ctx.acceptedDecisionIds] }
    : null;
};

// Exhaustive over the items: a `holds` answers every owed obligation of its document.
const answerMissingRule: Rule = (input) => {
  const owed = itemRows(input).flatMap(({ row, items }) => {
    const given = new Set(items.map((item) => item.n));
    return owedOf(input, row.documentId).filter((obligation) => !given.has(obligation.n));
  });
  return owed.length > 0
    ? { rule: 'obligation_answer_missing', owed: owed.map((obligation) => owedView(obligation)) }
    : null;
};

// An item answers an obligation the document has.
const unknownItemRule: Rule = (input) => {
  const ids = itemRows(input).flatMap(({ row, items }) => {
    const known = new Set((input.obligationsOf.get(row.documentId) ?? []).map((o) => o.n));
    return items.filter((item) => !known.has(item.n)).map((item) => idOf(row.documentId, item.n));
  });
  return ids.length > 0 ? { rule: 'obligation_unknown_item', ids: [...new Set(ids)] } : null;
};

// A `must` is met, does not apply, or is waived with its document — never "not followed".
const mustNotFollowedRule: Rule = (input) => {
  const ids = answered(input)
    .filter(({ obligation, item }) => obligation.level === 'must' && item.status === 'not_followed')
    .map(({ obligation }) => obligation.id);
  return ids.length > 0 ? { rule: 'obligation_must_not_followed', ids } : null;
};

const evidenceRule: Rule = (input) => {
  const items = answered(input)
    .filter(({ obligation, item }) => item.status === 'holds' && obligation.evidence !== 'none')
    .filter(({ item }) => !nonEmpty(item.locator))
    .map(({ obligation }) => ({ id: obligation.id, evidence: obligation.evidence }));
  return items.length > 0 ? { rule: 'obligation_evidence_missing', items } : null;
};

const itemCitationRule: Rule = (input) => {
  const items = answered(input).flatMap(({ obligation, item }) => {
    if (item.status !== 'holds') return [];
    return itemLocators(item).flatMap((locator) => {
      const miss = citationMiss(obligation.evidence, locator, obligation.id, input.ctx);
      return miss === null ? [] : [{ id: obligation.id, locator, ...miss }];
    });
  });
  return items.length > 0
    ? { rule: 'obligation_citation_missing', items, ...writtenHint(input.ctx) }
    : null;
};

// A `path#section` citation names a section the file has — read off its bytes (`sectionsOf`): the
// same pure render the accepted submit writes, for a file the submission writes, and the bytes
// read at submit for a file already on disk (D2a; CRLF, the `#` title and a non-Latin heading
// read as the judge reads them — D2b, D3, D12). A heading two sections share is refused too: the
// doer cites the one it means by its line. A file whose bytes the gate does not hold is not
// checked.
const sectionRule: Rule = (input) => {
  const cited = [
    ...input.rows.flatMap((row) => {
      const only = rowAnswersWhole(row, input);
      return only?.evidence === 'cite_file' && nonEmpty(row.locator)
        ? [{ id: row.documentId, locator: row.locator }]
        : [];
    }),
    ...answered(input).flatMap(({ obligation, item }) =>
      item.status === 'holds' && obligation.evidence === 'cite_file'
        ? itemLocators(item).map((locator) => ({ id: obligation.id, locator }))
        : [],
    ),
  ];
  const items = cited.flatMap((entry) => {
    const miss = sectionMiss(entry.locator, input.ctx);
    return miss === null ? [] : [{ ...entry, ...miss }];
  });
  return items.length > 0 ? { rule: 'citation_section_missing', items } : null;
};

// A `path:line` (or a quote's line) the file has — read off the bytes the gate holds for it.
const lineRangeRule: Rule = (input) => {
  const items = input.checks.flatMap(({ id, locator, check }) =>
    check.outcome === 'failed' && check.failure.kind === 'line_out_of_range'
      ? [{ id, locator, line: check.failure.line, lineCount: check.failure.lineCount }]
      : [],
  );
  return items.length > 0 ? { rule: 'citation_line_out_of_range', items } : null;
};

const quoteMalformedRule: Rule = (input) => {
  const items = input.checks.flatMap(({ id, locator, check }) =>
    check.outcome === 'failed' && check.failure.kind === 'quote_malformed' ? [{ id, locator }] : [],
  );
  return items.length > 0 ? { rule: 'quote_line_malformed', items } : null;
};

// The quoted text is at, or near, the cited line; else the line as it reads now is re-emitted.
const quoteMismatchRule: Rule = (input) => {
  const items = input.checks.flatMap(({ id, locator, check }) =>
    check.outcome === 'failed' && check.failure.kind === 'quote_mismatch'
      ? [{ id, locator, line: check.failure.line, actual: check.failure.actual }]
      : [],
  );
  return items.length > 0 ? { rule: 'quote_line_mismatch', items } : null;
};

// A `must` rests on truth claims only (3.3): a cited claim neither settled nor admitted to reading is
// the doer's assumption. A claim the catalogue does not hold is `itemCitationRule`'s.
const claimAssumedRule: Rule = (input) => {
  const items = citedAnswers(input).flatMap(({ obligation, locator }) => {
    if (obligation.level !== 'must' || obligation.evidence !== 'cite_file') return [];
    const assumed = assumedClaimOf(locator, input.ctx);
    return assumed === null ? [] : [{ id: obligation.id, locator, ...assumed }];
  });
  return items.length > 0 ? { rule: 'obligation_claim_assumed', items } : null;
};

// The claim a locator cites, when the catalogue holds it and says it is neither settled nor
// admitted to reading; null otherwise (a path, a claim not held, a flag not known).
function assumedClaimOf(
  locator: string,
  ctx: DocumentConformanceGateContext,
): { claim: string; kind: string } | null {
  const cited = parseLocator(locator);
  if (!isClaimLocator(cited)) return null;
  const found = lookupAtGate(cited, ctx, { need: 'path', evidenceKind: 'cite_file' });
  if (found.found !== true || found.claim === undefined) return null;
  const { claim } = found;
  return claim.settled === false && claim.admitted === false
    ? { claim: claimKey(cited.claim), kind: claim.kind }
    : null;
}

// A work-answered obligation is answered by what the submit writes (`work-citation.ts`).
const workCitationRule: Rule = (input) =>
  workCitationFinding(citedAnswers(input), input.ctx.written, input.ctx.warn, input.ctx.claims);

const itemReasonRule: Rule = (input) => {
  const ids = answered(input)
    .filter(({ item }) => item.status !== 'holds' && !nonEmpty(item.reason))
    .map(({ obligation }) => obligation.id);
  return ids.length > 0 ? { rule: 'obligation_reason_missing', ids } : null;
};

// A named test is declared where the locator says (`evidence-checks.ts`, 1.5).
const nameTestRule: Rule = (input) => nameTestMissingFinding(input.checks);

// A document's own check passes on a row that holds (`document-checks.ts`, Phase 3).
const documentCheckRule: Rule = (input) =>
  documentCheckFinding(input.rows, input.byId, input.obligationsOf, input.ctx);

const RULES: readonly Rule[] = [
  unknownRule,
  rowsMissingRule,
  wholeLocatorRule,
  wholeCitationRule,
  unscopedRule,
  rowReasonRule,
  waiverRule,
  answerMissingRule,
  unknownItemRule,
  mustNotFollowedRule,
  evidenceRule,
  itemCitationRule,
  claimAssumedRule,
  sectionRule,
  workCitationRule,
  lineRangeRule,
  quoteMalformedRule,
  quoteMismatchRule,
  nameTestRule,
  documentCheckRule,
  itemReasonRule,
];

// What a locator of this evidence kind names, as the citation and section checks look it up
// (`parseLocator`): a `cite_file`'s locator, whatever it carries after the path (D5: a dash's text
// is a hint, never part of the path); a `quote_line`'s when it is one (`path:line — text`; one
// that is not is its own finding). Other kinds name no path here.
function citedLocator(evidence: Obligation['evidence'], locator: string): Locator | null {
  switch (evidence) {
    case 'cite_file': {
      return parseLocator(locator);
    }
    case 'quote_line': {
      return quotedLocatorOf(locator);
    }
    case 'name_test':
    case 'none': {
      return null;
    }
  }
}

// Whether the cited path is there (`lookupAtGate`): a file the submission writes, one read at
// submit, one the listing has — or the cited claim is in the gate's catalogue. Null when it
// resolves; else the miss, with every claim key the doer may cite when a claim was cited.
// Tri-state: a path the gate could not look up — no snapshot, a read that failed or was refused,
// no claim catalogue — is NOT CHECKED, said out loud, never "passed" and never a denial.
function citationMiss(
  evidence: Obligation['evidence'],
  locator: string,
  what: string,
  ctx: DocumentConformanceGateContext,
): ClaimMiss | null {
  const cited = citedLocator(evidence, locator);
  if (cited === null) return null;
  const found = lookupAtGate(cited, ctx, { need: 'path', evidenceKind: evidence });
  if (found.found === true) return null;
  if (found.found === false) return found.why === 'no_claim' ? { claims: [...found.known] } : {};
  ctx.warn?.(
    found.why === 'no_snapshot'
      ? `documents: citation for ${what} (${locator}) not checked — worktree snapshot unavailable`
      : `documents: citation for ${what} (${locator}) not checked — ${found.why}`,
  );
  return null;
}

// What a `path#section` locator's miss names: the file's sections (`qualified`), or the sections
// the heading is ambiguous between. Null when the section is there, when the locator names none,
// and when the gate does not hold the bytes to tell.
function sectionMiss(
  locator: string,
  ctx: DocumentConformanceGateContext,
): { sections: string[]; ambiguous?: SectionCandidate[] } | null {
  const cited = parseLocator(locator);
  if (cited.path === null || cited.section === undefined) return null;
  const found = lookupAtGate(cited, ctx, { need: 'place', evidenceKind: 'cite_file' });
  if (found.found !== false || found.why !== 'no_section') return null;
  const ambiguous = found.ambiguous ?? [];
  return {
    sections: [...(found.sections ?? ambiguous.map((candidate) => candidate.name))],
    ...(ambiguous.length > 0 && { ambiguous: [...ambiguous] }),
  };
}

// What a citation-missing denial adds: the documents this submission writes, which it may cite —
// the files it renders (with their content, or the sections they name).
function writtenHint(ctx: Pick<DocumentConformanceGateContext, 'written'>): {
  written?: string[];
} {
  const paths = (ctx.written ?? []).filter(
    (file) => file.content !== undefined || file.sections !== undefined,
  );
  return paths.length > 0 ? { written: paths.map((file) => file.path) } : {};
}

function nonEmpty(value: string | undefined): value is string {
  return value !== undefined && value.trim() !== '';
}

function idOf(documentId: string, n: number): string {
  return `${documentId}#${String(n)}`;
}

function owedView(obligation: Obligation): OwedObligation {
  return { id: obligation.id, level: obligation.level, text: obligation.text };
}

// ── verified (audit-pipeline Phase 2) ───────────────────────────────────────
//
// What the rule actually CHECKED, per accepted row — the tri-state it always
// computed and only logged, now data. Stamped by each contract's `toOutput`
// onto the rows it hoists, copied by the engine into `gate.decided`, read by
// the ledger. `checked` only where the rule verified something concrete:
//   holds + cite_file + a worktree snapshot + a citation  → the path was looked up
//   waived + an ACCEPTED decision id                       → the decision was looked up
//   holds + a content check that ran and passed            → the bytes were read
//                                                             (`evidence-checks.ts`; a named
//                                                             test found, 1.5)
//   holds + the document's own check passed                → the work was checked
//                                                             (`document-checks.ts`, Phase 3)
// Everything else — no snapshot (`pathExists === null`), an evidence kind the
// rule cannot verify (`none`), a test name the code cannot tell is there, bytes
// the gate does not hold, a document check not run on this work,
// `not_applicable` (only its reason's presence is read), a row for an
// undelivered document — is `not_checked`. Never "passed" by default.
//
// Each item is stamped the same way, on its own (in-session-doer-validation 1.6): `checked` when
// its cited path resolved against a real snapshot or the submission's own files (`cite_file`), or
// its content check ran and passed; else `not_checked`. A `holds` row is `checked` when any of
// its items is.

export type DocumentVerification = 'checked' | 'not_checked';
// One answer, with what the rule checked of it. `verified` is absent on items stored before 1.6.
export type VerifiedObligationAnswer = ObligationAnswer & { verified?: DocumentVerification };
export type VerifiedDocumentConformance = Omit<DocumentConformance, 'items'> & {
  verified: DocumentVerification;
  items?: VerifiedObligationAnswer[];
  // The delivered document's force and evidence kind, carried on the row so a
  // downstream reviewer (audit-pipeline Phase 7) knows which rows it owes an
  // attestation for and how to re-check a `holds`. Absent when the row names
  // a document that was not delivered.
  severity?: ReturnType<typeof effectiveSeverity>;
  evidence?: DocumentProfileEntry['evidence'];
  // The delivered document's concerns, and whether it is scoped to something
  // (paths, areas or request kinds — `hasScope`), so a reader downstream of the
  // stored output can tell what a held row is about without the profile
  // (design-review-convergence 3.3: the design gate runs the ops lens when the
  // design held a scoped document with an ops concern). Absent when the row
  // names a document that was not delivered, and on a row stored before.
  concerns?: string[];
  scoped?: boolean;
};

type StampContext = Pick<
  DocumentConformanceGateContext,
  | 'profile'
  | 'ledger'
  | 'pathExists'
  | 'listing'
  | 'acceptedDecisionIds'
  | 'contents'
  | 'written'
  | 'claims'
  | 'codeExists'
  | 'workFiles'
  | 'documentScripts'
>;

export function stampDocumentVerification(
  rows: readonly DocumentConformance[],
  ctx: StampContext,
): VerifiedDocumentConformance[] {
  const byId = new Map((ctx.profile?.entries ?? []).map((entry) => [entry.id, entry]));
  const ledger =
    ctx.ledger ?? (ctx.profile === null ? null : obligationLedgerFor(ctx.profile.entries));
  const obligationOf = new Map(
    (ledger?.obligations ?? []).map((o) => [idOf(o.documentId, o.n), o]),
  );
  return rows.map(({ items: answers, ...row }) => {
    const entry = byId.get(row.documentId);
    const items = answers?.map((item) => ({
      ...item,
      verified: itemVerificationOf(
        item,
        obligationOf.get(idOf(row.documentId, item.n)),
        entry,
        ctx,
      ),
    }));
    return {
      ...row,
      ...(items !== undefined && { items }),
      // A row that holds whose document's own check ran on this work and passed is checked
      // (Phase 3); else what the rule checked of its answers.
      verified:
        row.status === 'holds' && documentCheckPassed(entry, ctx)
          ? 'checked'
          : verificationOf(
              { ...row, ...(items !== undefined && { items }) },
              entry,
              obligationOf.get(idOf(row.documentId, 1)),
              ctx,
            ),
      ...(entry !== undefined && {
        severity: effectiveSeverity(entry),
        evidence: entry.evidence,
        concerns: [...entry.concerns],
        scoped: hasScope(entry),
      }),
    };
  });
}

function verificationOf(
  row: Omit<VerifiedDocumentConformance, 'verified'>,
  entry: DocumentProfileEntry | undefined,
  first: Obligation | undefined,
  ctx: StampContext,
): DocumentVerification {
  if (entry === undefined) return 'not_checked';
  switch (row.status) {
    case 'holds': {
      const cited =
        nonEmpty(row.locator) ||
        (row.items ?? []).some((item) => item.status === 'holds' && nonEmpty(item.locator));
      if (entry.evidence === 'cite_file' && snapshotTaken(ctx) && cited) return 'checked';
      const items = row.items ?? [];
      if (items.some((item) => item.verified === 'checked')) return 'checked';
      // A row answering its document whole: its own locator's content check.
      if (items.length > 0 || first === undefined || !nonEmpty(row.locator)) return 'not_checked';
      return checkEvidence(first.evidence, row.locator, ctx, first.documentId).outcome === 'passed'
        ? 'checked'
        : 'not_checked';
    }
    case 'waived': {
      return row.decisionId !== undefined && ctx.acceptedDecisionIds.includes(row.decisionId)
        ? 'checked'
        : 'not_checked';
    }
    case 'not_applicable': {
      return 'not_checked';
    }
  }
}

// What the rule checked of one answer: a `holds` whose cited path resolved against something real
// (`cite_file`) with no failed content check, or whose content check passed — for every citation
// it gives (3.3): one that was not checked leaves the answer not checked.
function itemVerificationOf(
  item: ObligationAnswer,
  obligation: Obligation | undefined,
  entry: DocumentProfileEntry | undefined,
  ctx: StampContext,
): DocumentVerification {
  if (entry === undefined || obligation === undefined) return 'not_checked';
  if (item.status !== 'holds' || !nonEmpty(item.locator)) return 'not_checked';
  return itemLocators(item).every((locator) => citationChecked(locator, obligation, ctx))
    ? 'checked'
    : 'not_checked';
}

function citationChecked(locator: string, obligation: Obligation, ctx: StampContext): boolean {
  const check = checkEvidence(obligation.evidence, locator, ctx, obligation.documentId);
  if (check.outcome === 'passed') return true;
  if (check.outcome === 'failed' || obligation.evidence !== 'cite_file') return false;
  return pathLookedUp(locator, ctx);
}

// The cited path was looked up and found (`lookupAtGate`): one the submission writes, one read at
// submit, or one a real listing or snapshot has — or the cited claim is in the gate's catalogue.
function pathLookedUp(locator: string, ctx: StampContext): boolean {
  const found = lookupAtGate(parseLocator(locator), ctx, {
    need: 'path',
    evidenceKind: 'cite_file',
  });
  return found.found === true;
}

// The worktree was looked at: a listing taken at submit, or the snapshot taken before the run.
function snapshotTaken(ctx: Pick<StampContext, 'listing' | 'pathExists'>): boolean {
  return ctx.listing != null || ctx.pathExists !== null;
}

// The corrective deny voice ("…, then re-submit") — one renderer for every doer, so a document
// denial reads the same everywhere.
export function renderDocumentConformanceFinding(finding: DocumentConformanceFinding): string {
  switch (finding.rule) {
    case 'doc_unknown_id': {
      return `documentConformance names document(s) that were not delivered to this activity: ${finding.ids.join(', ')}. Delivered ids: ${finding.known.join(', ') || '(none)'}. Fix the ids, then re-submit.`;
    }
    case 'doc_rows_missing': {
      const lines = finding.entries
        .map((entry) => `- ${entry.id}:\n${obligationLines(entry.owed)}`)
        .join('\n');
      return `Your submission is missing a documentConformance row for these repository documents, whose obligations you owe an answer:\n${lines}\nAdd one row per document — holds with an answer per obligation in items, not_applicable with a reason, or waived citing an accepted decision — then re-submit.`;
    }
    case 'doc_locator_missing': {
      const pairs = finding.documentIds.map(
        (id, index) => `${id} (evidence "${finding.evidence.at(index) ?? ''}")`,
      );
      return `documentConformance row(s) for ${pairs.join(', ')} claim the document holds but give no locator. Add the locator its evidence kind asks for, then re-submit.`;
    }
    case 'doc_citation_missing': {
      const files = finding.rows.filter((row) => row.claims === undefined);
      const claims = finding.rows.flatMap((row) =>
        row.claims === undefined ? [] : [{ id: row.documentId, ...row, claims: row.claims }],
      );
      const cited = files.map((row) => `${row.documentId} cites "${row.locator}"`);
      return joinedMisses(
        files.length === 0
          ? null
          : `documentConformance ${cited.join('; ')}, which does not exist in the repository. Cite a real path${writtenLine(finding.written)}, then re-submit.`,
        claims,
      );
    }
    case 'doc_not_applicable_unscoped': {
      return `documentConformance row(s) for ${finding.documentIds.join(', ')} say not_applicable, but those documents are not scoped to any paths, areas or request kinds — they apply wherever they are delivered. Answer their obligations (holds; an item may be not_applicable with a reason), or waive them against an accepted decision, then re-submit.`;
    }
    case 'doc_reason_missing': {
      return `documentConformance row(s) for ${finding.documentIds.join(', ')} are not_applicable but give no reason. Add the reason, then re-submit.`;
    }
    case 'doc_waiver_uncited': {
      const cited = finding.rows.map(
        (row) => `${row.documentId} (${decisionNamed(row.decisionId)})`,
      );
      return `documentConformance waives ${cited.join(', ')} without citing an ACCEPTED decision. Accepted ids: ${finding.known.join(', ') || '(none)'}. A waiver needs an accepted decision in _rogo/decisions/, then re-submit.`;
    }
    case 'obligation_answer_missing': {
      return `These obligations have no answer in their document row's items:\n${obligationLines(finding.owed)}\nAdd one item per obligation ({ n, status, locator | reason }), then re-submit.`;
    }
    case 'obligation_unknown_item': {
      return `documentConformance items answer obligation(s) the document does not have: ${finding.ids.join(', ')}. Answer only the obligations listed for you, by their number n, then re-submit.`;
    }
    case 'obligation_must_not_followed': {
      return `${finding.ids.join(', ')} ${finding.ids.length === 1 ? 'is a must obligation' : 'are must obligations'} answered not_followed. A must holds (with evidence), does not apply (not_applicable with a reason), or its document is waived citing an accepted decision, then re-submit.`;
    }
    case 'obligation_evidence_missing': {
      const pairs = finding.items.map((item) => `${item.id} (evidence "${item.evidence}")`);
      return `Item(s) ${pairs.join(', ')} say holds but give no locator. Add the locator each obligation's evidence kind asks for, then re-submit.`;
    }
    case 'obligation_citation_missing': {
      const files = finding.items.filter((item) => item.claims === undefined);
      const claims = finding.items.flatMap((item) =>
        item.claims === undefined ? [] : [{ ...item, claims: item.claims }],
      );
      const cited = files.map((item) => `${item.id} cites "${item.locator}"`);
      return joinedMisses(
        files.length === 0
          ? null
          : `${cited.join('; ')}, which does not exist in the repository. Cite a real path${writtenLine(finding.written)}, then re-submit.`,
        claims,
      );
    }
    case 'citation_section_missing': {
      const cited = finding.items.map((item) => sectionMissLine(item));
      return `${cited.join('; ')}. Name a section the file renders — its heading as written, or write the section — then re-submit.`;
    }
    case 'citation_line_out_of_range': {
      const cited = finding.items.map(
        (item) =>
          `${item.id} cites "${item.locator}", but that file has ${String(item.lineCount)} line${item.lineCount === 1 ? '' : 's'}`,
      );
      return `${cited.join('; ')}. Cite the line the evidence is on now, then re-submit.`;
    }
    case 'quote_line_malformed': {
      const cited = finding.items.map((item) => `${item.id} gives "${item.locator}"`);
      return `${cited.join('; ')}, which is not a quote_line locator. Give one \`path:line — quoted text\`: the file, the line number, and the text as it reads on that line, then re-submit.`;
    }
    case 'quote_line_mismatch': {
      const cited = finding.items.map(
        (item) =>
          `${item.id} quotes "${item.locator}", but that text is not within ${String(QUOTE_LINE_WINDOW)} lines of line ${String(item.line)}, which reads: ${lineAsRead(item.actual)}`,
      );
      return `${cited.join('; ')}. Quote the text as the file has it, at the line it is on, then re-submit.`;
    }
    case 'obligation_not_cited_in_work': {
      return renderWorkCitationFinding(finding);
    }
    case 'name_test_missing': {
      return renderNameTestMissing(finding);
    }
    case 'document_check_failed': {
      return renderDocumentCheckFailed(finding);
    }
    case 'obligation_reason_missing': {
      return `Item(s) ${finding.ids.join(', ')} are not_applicable or not_followed but give no reason. Add the reason, then re-submit.`;
    }
    case 'obligation_claim_assumed': {
      const cited = finding.items.map(
        (item) => `${item.id} cites "${item.locator}" (a \`${item.kind}\` claim)`,
      );
      return `${cited.join('; ')} as evidence for a must, but ${finding.items.length === 1 ? 'that claim is' : 'those claims are'} only your assumption: Rogo's deterministic checks could not decide ${finding.items.length === 1 ? 'it' : 'them'}, and claims of ${finding.items.length === 1 ? 'that kind are' : 'those kinds are'} not verified by reading. A must rests on evidence: cite the code that shows it (\`path:line\`) instead — the claim may stay, as an assumption — or restate the claim so the deterministic check can settle it, then re-submit.`;
    }
  }
}

// One section miss as a denial names it: the sections the file has, or — for a heading it has more
// than once — each one, with the line to cite it by.
function sectionMissLine(item: {
  id: string;
  locator: string;
  sections: readonly string[];
  ambiguous?: readonly SectionCandidate[];
}): string {
  if (item.ambiguous !== undefined && item.ambiguous.length > 0) {
    const candidates = item.ambiguous.map(
      (candidate) => `"${candidate.name}" at line ${String(candidate.line)}`,
    );
    return `${item.id} cites "${item.locator}", a heading that file has more than once (${candidates.join(', ')}) — cite the one you mean by its line, as \`path:line\``;
  }
  return `${item.id} cites "${item.locator}", a section that file does not render (its sections: ${item.sections.join(', ') || '(none)'})`;
}

// A line re-emitted in a quote mismatch: quoted, or said to be empty.
function lineAsRead(actual: string): string {
  return actual === '' ? '(an empty line)' : JSON.stringify(actual);
}

// How many claim keys a claim miss names before "… and N more".
const CLAIMS_NAMED = 12;

// A citation denial: the files that are not there (as it always read), then the claims no
// delivery states (verified-review-cycle 1.4), each with the claims it may cite.
function joinedMisses(
  files: string | null,
  claims: readonly { id: string; locator: string; claims: readonly string[] }[],
): string {
  if (claims.length === 0) return files ?? '';
  const cited = claims.map((item) => `${item.id} cites "${item.locator}"`);
  const known = claims[0]?.claims ?? [];
  const may =
    known.length === 0
      ? 'none is stated'
      : `the claims: ${andMore(
          known.map((key) => `claim:${key}`),
          CLAIMS_NAMED,
        ).join(', ')}`;
  const line = `${cited.join('; ')}, a claim no delivery states (${may}). Cite a claim as \`claim:<id>\` for one this delivery states in its \`claims\`, or \`claim:<producer>/<id>\` for one an upstream delivery stated — or state it as a claim — then re-submit.`;
  return files === null ? line : `${files} ${line}`;
}

// The files the submit writes, offered where a citation did not resolve.
function writtenLine(written: readonly string[] | undefined): string {
  if (written === undefined || written.length === 0) return '';
  return ` — or one this submit writes: ${written.join(', ')} (a section as \`path#Heading\`)`;
}

function obligationLine(obligation: OwedObligation): string {
  return `  - ${obligation.id} [${obligation.level}] ${truncate(obligation.text, 200)}`;
}

function obligationLines(owed: readonly OwedObligation[]): string {
  return owed.map((obligation) => obligationLine(obligation)).join('\n');
}

function decisionNamed(decisionId: string | null): string {
  return decisionId === null ? 'no decision' : `"${decisionId}"`;
}
