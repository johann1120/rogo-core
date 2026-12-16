// A code review finding's quote held to its line (model-step-tools 9.3): beside `admissibleFindings`
// (a finding whose file the worktree does not have is dropped), the quote a finding copies must be
// at, or within a few lines of, the line it cites — checked exactly as the conformance rule checks a
// `quote_line` locator (`checkQuotedLine`, `path:line — quoted text`), on the bytes the submit read.
// A quote that is not there is refused with the line as it reads now, so the reviewer fixes the
// citation in one turn; a file the gate did not read is not checked, never refused.

import type { CodeReviewFinding } from '@rogo/api-schemas';
import { normalizeRepoPath, splitLines } from '@rogo/api-schemas/primitives';

import { checkQuotedLine } from '../../../../governance/core/obligation-ledger/evidence-checks.js';
import { readCited, type SubmitReader } from '../../structured-contract/worktree-read.js';

export interface MisquotedFinding {
  readonly id: string;
  readonly file: string;
  readonly line: number;
  readonly quote: string;
  // The cited line as the file reads now.
  readonly actual: string;
}

/** The findings whose quote is not at their line, on the bytes the gate read. */
export function misquotedFindings(
  findings: readonly CodeReviewFinding[],
  contents?: ReadonlyMap<string, string | null>,
): MisquotedFinding[] {
  if (contents === undefined) return [];
  return findings.flatMap((finding): MisquotedFinding[] => {
    const file = normalizeRepoPath(finding.file);
    if (file === null || (contents.get(file) ?? null) === null) return [];
    const check = checkQuotedLine(`${file}:${String(finding.line)} — ${finding.quote}`, {
      contents,
    });
    if (check.outcome !== 'failed' || check.failure.kind !== 'quote_mismatch') return [];
    return [
      {
        id: finding.id,
        file,
        line: finding.line,
        quote: finding.quote,
        actual: check.failure.actual,
      },
    ];
  });
}

/**
 * The files the findings cite, read through the submit's reader (one file cap per submit) — what
 * `misquotedFindings` checks against. Null when there is nothing to read or nowhere to read it.
 */
export async function findingContentsOf(
  findings: readonly CodeReviewFinding[],
  worktreeRoot: string | undefined,
  reader?: SubmitReader,
): Promise<ReadonlyMap<string, string | null> | null> {
  const paths = [...new Set(findings.flatMap((finding) => normalizeRepoPath(finding.file) ?? []))];
  const reads = await readCited(paths, worktreeRoot, reader);
  return reads === null ? null : new Map(reads.map((read) => [read.path, read.content]));
}

// The shortest quote a finding may carry (`codeReviewFindingSchema.quote`).
const MIN_QUOTE_CHARS = 8;

/**
 * A quote of the first lines of `content` a check of line 1 accepts: the first of them long enough
 * to be a quote — what the canned dispute cites, so the hermetic reviewer's finding holds up as a
 * model's must. Null when none is.
 */
export function openingQuoteOf(content: string | null): string | null {
  if (content === null) return null;
  const line = splitLines(content)
    .slice(0, 4)
    .map((text) => text.trim())
    .find((text) => text.length >= MIN_QUOTE_CHARS);
  return line ?? null;
}
