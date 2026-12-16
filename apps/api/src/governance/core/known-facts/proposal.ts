// A refuted claim with a document as its evidence becomes a proposed fact (verified-review-cycle
// 10.1): the document's words where the refutation read them, the document and line, and the
// functional area the claim's subject belongs to by the code map. Pure: the caller passes the
// refutations it has (the submit gate's deterministic checks, a delivery's verdict record) and the
// code map's lookup.
//
// Which refutations make one: a `doc_fact` refutation, or any refutation whose evidence is in a
// document (`isDocumentPath`) — and only one that read words there: a refutation that found the
// file absent, or the quote nowhere, has nothing to state as a fact.

import { KNOWN_FACT_QUOTE_MAX, KNOWN_FACT_STATEMENT_MAX } from '@rogo/api-schemas';
import { normalizeRepoPath, oneLine } from '@rogo/api-schemas/primitives';

import {
  defaultStatementOf,
  factKeyOf,
  isDocumentPath,
  type KnownFactRecord,
  quoteOfEvidence,
} from './fact.js';

/** One refuted claim and the evidence it was refuted on. */
export interface Refutation {
  claim: {
    id: string;
    kind: string;
    statement?: string;
    subject: { path: string; symbol?: string | undefined };
    expected: unknown;
  };
  evidence: {
    path: string;
    line?: number | undefined;
    // The words read there, as written.
    read?: string | undefined;
  };
}

/** A fact as proposed, before the store gives it an id. */
export interface FactProposal {
  functionalArea: string;
  factKey: string;
  statement: string;
  source: KnownFactRecord['source'];
  origin: Omit<KnownFactRecord['origin'], 'changeRequestId' | 'activityRecordId' | 'activityType'>;
}

export interface ProposalOptions {
  // The code map's functional areas for a repo path; `[]` when it claims none, null with no map.
  areasOf: (path: string) => readonly string[] | null;
  // The area a fact goes to when the code map names none for the claim's subject: the change
  // request's primary area, when it has one.
  fallbackArea?: string;
}

/** Whether a refutation is evidenced by a document (`doc_fact`, or evidence in a document). */
export function isDocumentEvidenced(refutation: Refutation): boolean {
  return refutation.claim.kind === 'doc_fact' || isDocumentPath(refutation.evidence.path);
}

/**
 * The facts `refutations` propose, one per identity: two claims refuted on the same words of the
 * same document propose one fact (the first claim is its origin).
 */
export function proposalsFromRefutations(
  refutations: readonly Refutation[],
  options: ProposalOptions,
): FactProposal[] {
  const out = new Map<string, FactProposal>();
  for (const refutation of refutations) {
    const proposal = proposalOf(refutation, options);
    if (proposal === null) continue;
    const key = `${proposal.functionalArea}\n${proposal.factKey}`;
    if (!out.has(key)) out.set(key, proposal);
  }
  return [...out.values()];
}

function proposalOf(refutation: Refutation, options: ProposalOptions): FactProposal | null {
  if (!isDocumentEvidenced(refutation)) return null;
  const path = normalizeRepoPath(refutation.evidence.path);
  if (path === null || path === '' || !isDocumentPath(path)) return null;
  const quote = quoteOfEvidence(refutation.evidence.read);
  if (quote === null) return null;
  const bounded = quote.length > KNOWN_FACT_QUOTE_MAX ? null : quote;
  if (bounded === null) return null;
  const area = areaOf(refutation, options);
  if (area === null) return null;
  const { claim } = refutation;
  const section = sectionOf(claim);
  return {
    functionalArea: area,
    factKey: factKeyOf({ path, quote: bounded }),
    statement: defaultStatementOf(bounded, KNOWN_FACT_STATEMENT_MAX),
    source: {
      path,
      ...(refutation.evidence.line !== undefined && { line: refutation.evidence.line }),
      ...(section !== undefined && { section }),
      quote: bounded,
    },
    origin: {
      claimId: claim.id,
      claimStatement: oneLine(claim.statement ?? '', 500),
      ...(expectedLine(claim.expected) !== undefined && {
        claimExpected: expectedLine(claim.expected),
      }),
    },
  };
}

// The code map's area for the claim's SUBJECT (what the claim was about), the first one it names;
// the fallback when it names none.
function areaOf(refutation: Refutation, options: ProposalOptions): string | null {
  const subject = normalizeRepoPath(refutation.claim.subject.path) ?? refutation.claim.subject.path;
  const areas = options.areasOf(subject);
  return areas?.[0] ?? options.fallbackArea ?? null;
}

// A `doc_fact` claim's section name, when its symbol names one.
function sectionOf(claim: Refutation['claim']): string | undefined {
  if (claim.kind !== 'doc_fact') return undefined;
  const symbol = claim.subject.symbol?.trim();
  return symbol === undefined || symbol === '' ? undefined : symbol.slice(0, 200);
}

function expectedLine(expected: unknown): string | undefined {
  if (expected === undefined || expected === null) return undefined;
  const text = typeof expected === 'string' ? expected : JSON.stringify(expected);
  return oneLine(text, 500);
}
