// The design rules both halves of a design are held to (_plans/mvp-rework/07-design-split.md):
// the architect's whole design before the split, and the detailed design after it. Each is a
// function over the part of a payload it judges and the registers it resolves against — never
// over one contract's payload — so the two gates cannot apply them differently:
//
//   citations     every cited path exists in the worktree (req §5) and a cited line is inside its
//                 file, and every symbol a citation names occurs in its file outside a comment
//                 (design-review-convergence 5.3) — each asked of the one citation reader
//                 (`shared/core/domain/citation`), so the gate and the judge cannot disagree;
//   analyses      what the triage demanded is discharged, the failure matrix answers every mode
//                 of a dependency it lists, and a red cell's accepted risk or derived requirement
//                 names one in the register (req §28) — the architect's own registers for a whole
//                 design, the approved high-level design's for the detail;
//   verification  every requirement id claimed satisfied has a verification entry or an open
//                 question naming it (req §§26–27).
//
// Pure: the findings are data, rendered by the architect's gate (`renderDesignGateFinding`).

import type { AnalysisKind } from '@rogo/api-schemas';
import { ANALYSIS_PAYLOAD_KEY } from '@rogo/api-schemas';
import { normalizeRepoPath } from '@rogo/api-schemas/primitives';

import type {
  CitationSources,
  Listing,
  Locator,
  LookupRequest,
} from '../../../../shared/core/domain/citation/index.js';
import {
  lookup,
  pathsToRead,
  structuredLocator,
} from '../../../../shared/core/domain/citation/index.js';

import type { Citation } from './schema.js';
import { failureCellSchema } from './schema.js';

// A citation's path and the symbol the cited file does not name.
export interface CitedSymbol {
  path: string;
  symbol: string;
}

// A citation's path and a line past the end of that file, with the lines it has.
export interface CitedLine {
  path: string;
  line: number;
  lineCount: number;
}

export type SharedDesignFinding =
  | { rule: 'analysis_missing'; kind: string; key: string }
  | { rule: 'failure_matrix_incomplete'; dependency: string; missing: string[] }
  | { rule: 'resolution_unknown_risk'; ids: string[]; known: string[] }
  | { rule: 'resolution_unknown_derived'; ids: string[]; known: string[] }
  | { rule: 'citation_path_missing'; paths: string[] }
  | { rule: 'citation_line_past_end'; citations: CitedLine[] }
  | { rule: 'citation_symbol_missing'; citations: CitedSymbol[] }
  | { rule: 'verification_missing'; ids: string[] };

// ── citations ───────────────────────────────────────────────────────────────

/**
 * What the citation rules read a design's citations against: the worktree's typed listing taken
 * before the run (null: it could not be taken — nothing is refused on it), and the files
 * `prepareGate` read for this submission (`citedPathsToRead`). Absent `contents`: nothing was read.
 */
export interface CitationReads {
  listing: Listing | null;
  citedContents?: CitationSources['contents'] | undefined;
}

/** The reader's sources for one gate context. */
export function citationSourcesOf(reads: CitationReads): CitationSources {
  return {
    listing: reads.listing,
    ...(reads.citedContents !== undefined && { contents: reads.citedContents }),
  };
}

/**
 * The cited paths that are not there, once each; else the cited lines past the end of their file
 * (D16) — a line of a file that is not there is the path's finding. Null when every one resolves.
 * What the reader could not tell (no listing, a file it did not read) is NOT CHECKED, never
 * refused.
 */
export function citationPathFinding(
  citations: readonly Citation[],
  sources: CitationSources,
): SharedDesignFinding | null {
  const missing = new Map<string, string>();
  const pastEnd = new Map<string, CitedLine>();
  for (const citation of citations) {
    const found = lookup(lineLocatorOf(citation), sources, { need: 'place' });
    if (found.found !== false) continue;
    const key = found.path ?? citation.path;
    if (found.why === 'line_past_end') {
      const cited = { path: citation.path, line: found.line, lineCount: found.lineCount };
      pastEnd.set(`${key}:${String(found.line)}`, cited);
    } else if (!missing.has(key)) {
      missing.set(key, citation.path);
    }
  }
  if (missing.size > 0) return { rule: 'citation_path_missing', paths: [...missing.values()] };
  return pastEnd.size > 0
    ? { rule: 'citation_line_past_end', citations: [...pastEnd.values()] }
    : null;
}

/**
 * The named symbols their cited file does not hold outside a comment (`findSymbol`). A file not
 * read (`contents` absent, the path missing from it, or a read that failed) is NOT CHECKED, never
 * refused; a path that is not there is `citationPathFinding`'s to refuse, so it is skipped too.
 */
export function citationSymbolFinding(
  citations: readonly Citation[],
  sources: CitationSources,
): SharedDesignFinding | null {
  if (sources.contents === undefined) return null;
  const missing = new Map<string, CitedSymbol>();
  for (const citation of symbolCitationsOf(citations)) {
    const found = lookup(structuredLocator(citation), sources, { need: 'place' });
    if (found.found !== false || found.why !== 'name_not_found') continue;
    missing.set(`${found.path ?? citation.path} ${citation.symbol}`, citation);
  }
  return missing.size > 0
    ? { rule: 'citation_symbol_missing', citations: [...missing.values()] }
    : null;
}

/** Every citation a symbol is looked up for: one that names a symbol and does not propose it. */
export function symbolCitationsOf(citations: readonly Citation[]): CitedSymbol[] {
  return citations.flatMap((citation) =>
    citation.symbol === undefined || citation.proposed === true
      ? []
      : [{ path: citation.path, symbol: citation.symbol }],
  );
}

/**
 * The paths `prepareGate` reads for these citations, in citation order, each once: every file
 * whose bytes a cited line or a named symbol needs, and every path whose existence `listing`
 * cannot tell (`pathsToRead`). The submit's reader keeps its own per-submit cap.
 */
export function citedPathsToRead(
  citations: readonly Citation[],
  listing: Listing | null,
  cap: number,
): string[] {
  const requests: LookupRequest[] = [
    ...citations.map((citation) => ({ locator: lineLocatorOf(citation), need: 'place' as const })),
    ...symbolCitationsOf(citations).map((citation) => ({
      locator: structuredLocator(citation),
      need: 'place' as const,
    })),
  ];
  return pathsToRead(requests, { listing }, { cap }).flat();
}

/** Citations deduped by what each claims: one line cited for two symbols is two claims. */
export function uniqueCitations(all: readonly Citation[]): Citation[] {
  const seen = new Set<string>();
  const unique: Citation[] = [];
  for (const citation of all) {
    // `./src/a.ts`, `src\a.ts` and `src/a.ts` name one file.
    const path = normalizeRepoPath(citation.path) ?? citation.path;
    const key = `${path} ${String(citation.line ?? '')} ${citation.justification} ${citation.symbol ?? ''} ${citation.proposed === true ? 'proposed' : ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(citation);
  }
  return unique;
}

// A citation as the reader reads its path: the file, at its line when it names one.
function lineLocatorOf(citation: Citation): Locator {
  return structuredLocator(
    citation.line === undefined
      ? { path: citation.path }
      : { path: citation.path, line: citation.line },
  );
}

// ── analyses (req §28) ──────────────────────────────────────────────────────

// The analyses as both payloads carry them: a whole design's failure matrix a row per mode, each
// resolved; the detailed design's one row per dependency, its mode and resolution optional
// (design-levels-adoption 6.3).
export interface AnalysesView {
  strideRows?: readonly { resolution: Resolution }[] | undefined;
  failureMatrix?:
    | readonly {
        dependency: string;
        mode?: string | undefined;
        resolution?: Resolution | undefined;
      }[]
    | undefined;
  capacityMath?: readonly unknown[] | undefined;
}

// How a design's failure matrix is held: a whole design's owes a behaviour for every mode of each
// dependency it lists; the detailed design's is one row per dependency, as guidance
// (design-levels-adoption 6.3), and owes none.
export interface FailureMatrixForm {
  everyMode: boolean;
}

const WHOLE_DESIGN_MATRIX: FailureMatrixForm = { everyMode: true };

interface Resolution {
  kind: string;
  riskId?: string;
  requirementId?: string;
}

// What a red cell's resolution may point at.
export interface ResolutionRegisters {
  risks: readonly string[];
  derived: readonly string[];
}

/**
 * The demanded analyses present, the failure matrix complete per dependency (where `form` asks for
 * every mode), and every red cell's accepted risk or derived requirement in the registers. The
 * first finding wins, as each check presupposes the one before.
 */
export function analysesFinding(
  analyses: AnalysesView | undefined,
  demanded: readonly AnalysisKind[],
  registers: ResolutionRegisters,
  form: FailureMatrixForm = WHOLE_DESIGN_MATRIX,
): SharedDesignFinding | null {
  const stride = analyses?.strideRows ?? [];
  const failure = analyses?.failureMatrix ?? [];
  const capacity = analyses?.capacityMath ?? [];
  // Resolved through the ONE kind → payload-key map, so the demander's id space and the
  // discharger's field names cannot drift apart.
  const discharged = new Map<AnalysisKind, { key: string; count: number }>([
    ['threat_model', { key: ANALYSIS_PAYLOAD_KEY.threat_model, count: stride.length }],
    ['failure_modes', { key: ANALYSIS_PAYLOAD_KEY.failure_modes, count: failure.length }],
    ['capacity', { key: ANALYSIS_PAYLOAD_KEY.capacity, count: capacity.length }],
  ]);
  for (const kind of demanded) {
    const entry = discharged.get(kind);
    if (entry === undefined || entry.count === 0) {
      return { rule: 'analysis_missing', kind, key: entry?.key ?? kind };
    }
  }
  return (
    (form.everyMode ? failureMatrixShape(failure) : null) ??
    resolutionRefs([...stride, ...failure], registers)
  );
}

const FAILURE_MODES = failureCellSchema.shape.mode.options;

// The forced answer per edge: a dependency listed in the matrix owes a behaviour for every
// failure mode, not only the one that was easy to write.
function failureMatrixShape(
  cells: readonly { dependency: string; mode?: string | undefined }[],
): SharedDesignFinding | null {
  const byDependency = new Map<string, Set<string>>();
  for (const cell of cells) {
    const modes = byDependency.get(cell.dependency) ?? new Set<string>();
    if (cell.mode !== undefined) modes.add(cell.mode);
    byDependency.set(cell.dependency, modes);
  }
  for (const [dependency, modes] of byDependency) {
    const missing = FAILURE_MODES.filter((mode) => !modes.has(mode));
    if (missing.length > 0) return { rule: 'failure_matrix_incomplete', dependency, missing };
  }
  return null;
}

// A red cell resolved as "accepted risk" or "derived requirement" has to point at one that
// exists — otherwise the resolution is a word, not a fact.
function resolutionRefs(
  rows: readonly { resolution?: Resolution | undefined }[],
  registers: ResolutionRegisters,
): SharedDesignFinding | null {
  const badRisks = new Set<string>();
  const badDerived = new Set<string>();
  for (const { resolution } of rows) {
    if (resolution === undefined) continue;
    const risk = resolution.kind === 'accepted_risk' ? resolution.riskId : undefined;
    if (risk !== undefined && !registers.risks.includes(risk)) badRisks.add(risk);
    const derived =
      resolution.kind === 'derived_requirement' ? resolution.requirementId : undefined;
    if (derived !== undefined && !registers.derived.includes(derived)) badDerived.add(derived);
  }
  if (badRisks.size > 0) {
    return { rule: 'resolution_unknown_risk', ids: [...badRisks], known: [...registers.risks] };
  }
  return badDerived.size > 0
    ? { rule: 'resolution_unknown_derived', ids: [...badDerived], known: [...registers.derived] }
    : null;
}

// ── verification (req §§26–27) ──────────────────────────────────────────────

/**
 * Every requirement id in `claimed` with a verification entry or an open question naming it.
 * "I cannot classify this" is an answer too — as an open question, never a blank.
 */
export function verificationFinding(
  claimed: Iterable<string>,
  verification: readonly { requirementId: string }[],
  openQuestions: readonly { requirementId?: string | undefined }[],
): SharedDesignFinding | null {
  const verified = new Set(verification.map((entry) => entry.requirementId));
  const questioned = new Set(
    openQuestions
      .map((question) => question.requirementId)
      .filter((id): id is string => id !== undefined),
  );
  const missing = [...new Set(claimed)].filter((id) => !verified.has(id) && !questioned.has(id));
  return missing.length > 0 ? { rule: 'verification_missing', ids: missing } : null;
}
