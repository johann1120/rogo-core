// `design.locator-resolve` — every place a design cites resolves (design-levels-adoption 1.3:
// moved behind the check registry from both design gates' rules 6 and 6b, unchanged): every cited
// path is in the worktree and a cited line is inside its file (req §5, D16), and every symbol a
// citation names occurs in its file outside a comment (design-review-convergence 5.3). Asked of the
// one citation reader (`design-rules.ts` over `shared/core/domain/citation`), so the gate and the
// judge cannot disagree. Held by the architect's and the detailed design's levels alike.
//
// What the reader could not tell — no listing, a file the gate did not read — is NOT CHECKED,
// never refused. Pure.

import { normalizeRepoPath } from '@rogo/api-schemas/primitives';

import type { CitationSources } from '../../../../../shared/core/domain/citation/index.js';
import type { Check, CheckResult } from '../../../doer-reviewer/check.js';
import { flag, itemsOf } from '../../../doer-reviewer/check.js';
import {
  type CitationReads,
  citationPathFinding,
  citationSourcesOf,
  citationSymbolFinding,
  type SharedDesignFinding,
  symbolCitationsOf,
} from '../design-rules.js';
import type { Citation } from '../schema.js';

export type LocatorFinding = Extract<
  SharedDesignFinding,
  { rule: 'citation_path_missing' | 'citation_line_past_end' | 'citation_symbol_missing' }
>;

export const designLocatorResolveCheck: Check<readonly Citation[], CitationReads, LocatorFinding> =
  {
    id: 'design.locator-resolve',
    describe:
      'every cited path exists, every cited line is inside its file, and every named symbol occurs in its file',
    mode: 'blocking',
    run: (citations, reads) => resultOf(citations, citationSourcesOf(reads)),
  };

function resultOf(
  citations: readonly Citation[],
  sources: CitationSources,
): CheckResult<LocatorFinding> {
  const findings = [
    citationPathFinding(citations, sources),
    citationSymbolFinding(citations, sources),
  ].filter((finding): finding is LocatorFinding => finding !== null);
  const flagged = new Map<string, string[]>();
  for (const finding of findings) flag(flagged, pathsNamedBy(finding), finding.rule);
  return {
    checkId: designLocatorResolveCheck.id,
    findings,
    items: itemsOf(
      'part',
      citations.map((citation) => pathOf(citation.path)),
      flagged,
      unreadSymbolPaths(citations, sources),
    ),
  };
}

function pathOf(path: string): string {
  return normalizeRepoPath(path) ?? path;
}

function pathsNamedBy(finding: LocatorFinding): string[] {
  switch (finding.rule) {
    case 'citation_path_missing': {
      return finding.paths.map((path) => pathOf(path));
    }
    case 'citation_line_past_end':
    case 'citation_symbol_missing': {
      return finding.citations.map((citation) => pathOf(citation.path));
    }
  }
}

// The cited files a named symbol was not looked up in: no bytes were read for them.
function unreadSymbolPaths(citations: readonly Citation[], sources: CitationSources): Set<string> {
  const contents = sources.contents;
  return new Set(
    symbolCitationsOf(citations)
      .map((citation) => pathOf(citation.path))
      .filter((path) => {
        const entry = contents?.get(path);
        return entry === undefined || entry === null;
      }),
  );
}
