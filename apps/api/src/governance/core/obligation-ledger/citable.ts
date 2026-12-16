// What a doer's own submission writes, as a `cite_file` answer may name it
// (design-review-convergence 7.7). A design's answer to `check.side-effects` lives in the design's
// "Side effects" section, and a plan's in the step that carries it — files the accepted submit
// renders, which the worktree snapshot taken before the run cannot hold. The doer's contract
// declares them (`answersObligations.citablePaths`), and the conformance rule counts them as
// existing.
//
// A file is declared by its path and the bytes the accepted submit writes there — computed from
// the same pure render, so the gate reads the bytes that will land. What a `#section` of it can
// name is read off those bytes by the citation reader (`sectionsOf`: a markdown heading, a YAML id
// path), never declared beside them (one-citation-reader-and-shared-helpers 4.4); only a file whose
// render failed declares its section names instead. How a locator is read, and whether what it
// names is there, is the reader's (`shared/core/domain/citation/`).

import { normalizeRepoPath } from '@rogo/api-schemas/primitives';

import type { WrittenFile } from '../../../shared/core/domain/citation/index.js';

// One file the submission writes — the citation reader's `WrittenFile`: its path, and `content`,
// the bytes the submission writes there from the contract's pure render (what a `path:line`, a
// quote or a `#section` into work not on disk yet is checked against). `sections`: only for a file
// whose render failed, the names a `#section` of it may take (the plan's ids); absent with
// `content`, whose sections are read off the bytes. Neither: the file exists, nothing in it is
// checked.
export type CitableFile = WrittenFile;

// A bare string is a file with no content (a developer's created file): it exists, nothing in it
// is checked.
export type CitablePath = string | CitableFile;

/**
 * The file a citable entry names, its path as citations are compared: a repo path
 * (`normalizeRepoPath`), or as written when it is not one (absolute, or using `..`).
 */
export function citableFileOf(citable: CitablePath): CitableFile {
  const file = typeof citable === 'string' ? { path: citable } : citable;
  return { ...file, path: normalizeRepoPath(file.path) ?? file.path };
}
