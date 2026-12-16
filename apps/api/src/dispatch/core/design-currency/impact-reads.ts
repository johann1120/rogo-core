// What the change-impact judge reads on demand (model-step-tools 10.4), in place of every selected
// document handed in whole as required evidence:
//
//   landedOverlap  for each landed commit that matters to the change request: its files, the files
//                  it shares with the change request's own (`fileContactOf`'s rule: the same path
//                  case aside, or one a folder of the other), the lines in common where both sides'
//                  hunks are known, and the functional areas it collides on — the Dispatcher's own
//                  overlap facts, so a judgement starts from what is in common.
//   landedDiff     one landed commit's diff of one path.
//   designSection  one section of a selected document: a markdown document's by heading, an
//                  accepted record's (JSON) by its top-level field; with no heading, the sections
//                  it has, each with its size.
//
// Pure over what it is handed: the change request's facts, the commits, the documents, and the
// landed commits' changes read through `ILandedChanges`.

import type { LandedCommit } from '@rogo/api-schemas';
import {
  dirOf,
  gitDiffHunkRanges,
  gitDiffSections,
  headings,
  lineWindow,
  sectionRange,
  splitLines,
  truncate,
} from '@rogo/api-schemas/primitives';

import type { DispatchChangeRequest } from '../facts/facts.js';
import type { ILandedChanges, LandedChange } from '../ports/LandedChanges.port.js';

// The most paths a commit's row lists of its own files; the count is always whole.
const FILES_SHOWN = 50;
// The most characters one section or diff answer holds; past it, `cut` says so.
const IMPACT_READ_CHARS = 30_000;

export class ImpactReadRefused extends Error {
  override readonly name = 'ImpactReadRefused';
}

type Range = readonly [number, number];

export interface LandedOverlapCommit {
  readonly sha: string;
  readonly subject: string;
  readonly changeRequest: string | null;
  readonly collidesOn: readonly string[];
  readonly files: number;
  readonly shown: readonly string[];
  // Its files the change request's own reach: the same file, or a folder of one.
  readonly common: readonly string[];
  // For a common file both sides changed with known hunks: the base-side line ranges in common.
  readonly sameLines: readonly { path: string; ranges: readonly Range[] }[];
  // The commit's changes could not be read.
  readonly unread?: true;
}

export interface LandedOverlap {
  // The change request's own files: known and complete, known in part, or not known yet.
  readonly own: { state: 'complete' | 'incomplete' | 'unknown'; count: number };
  readonly commits: readonly LandedOverlapCommit[];
  readonly says: string;
}

function lowerSet(paths: readonly string[]): Set<string> {
  return new Set(paths.map((path) => path.toLowerCase()));
}

// Whether `path`, or a folder it sits in, is among `set`.
function reaches(path: string, set: ReadonlySet<string>): boolean {
  let at = path.toLowerCase();
  while (at !== '') {
    if (set.has(at)) return true;
    at = dirOf(at);
  }
  return false;
}

function overlapOf(a: readonly Range[], b: readonly Range[]): Range[] {
  const out: Range[] = [];
  for (const [from, to] of a)
    for (const [otherFrom, otherTo] of b) {
      const start = Math.max(from, otherFrom);
      const end = Math.min(to, otherTo);
      if (start <= end) out.push([start, end]);
    }
  return out;
}

function hunksOf(change: LandedChange): Map<string, Range[]> {
  const out = new Map<string, Range[]>();
  for (const section of gitDiffSections(change.diff, change.files))
    if (section.path !== null) out.set(section.path, gitDiffHunkRanges(section.content));
  return out;
}

function ownOf(cr: Pick<DispatchChangeRequest, 'files' | 'changedLines'>): {
  paths: string[];
  state: LandedOverlap['own']['state'];
} {
  const changed = Object.keys(cr.changedLines ?? {});
  const planned = cr.files?.paths ?? [];
  const paths = [...new Set([...planned, ...changed])];
  if (cr.files === null) return { paths, state: paths.length === 0 ? 'unknown' : 'incomplete' };
  return { paths, state: cr.files.incomplete.length > 0 ? 'incomplete' : 'complete' };
}

const OWN_WORDS: Readonly<Record<LandedOverlap['own']['state'], string>> = {
  unknown:
    'its own files are not known yet (no detailed design or committed change): a file in common cannot be ruled out',
  incomplete: 'its own files are known in part: no file in common is no proof of no impact',
  complete: 'its own files are known',
};

function commitRow(
  commit: LandedCommit,
  read: LandedChange | null,
  own: { paths: readonly string[]; lower: ReadonlySet<string> },
  ownLines: Readonly<Record<string, readonly Range[]>>,
): LandedOverlapCommit {
  const base = {
    sha: commit.sha,
    subject: commit.subject,
    changeRequest: commit.changeRequest?.displayNumber ?? null,
    collidesOn: commit.functionalAreas.map((area) => area.functionalAreaId),
  };
  if (read === null)
    return { ...base, files: 0, shown: [], common: [], sameLines: [], unread: true };
  // A landed file its own reach (the same file, or one under a folder it names), or a folder one of
  // its own files sits in.
  const common = read.files.filter((path) => {
    const one = new Set([path.toLowerCase()]);
    return reaches(path, own.lower) || own.paths.some((mine) => reaches(mine, one));
  });
  const hunks = hunksOf(read);
  const ownByLower = new Map(
    Object.entries(ownLines).map(([path, ranges]) => [path.toLowerCase(), ranges]),
  );
  const sameLines = common.flatMap((path) => {
    const mine = ownByLower.get(path.toLowerCase());
    const theirs = hunks.get(path);
    if (mine === undefined || theirs === undefined) return [];
    const ranges = overlapOf(mine, theirs);
    return ranges.length === 0 ? [] : [{ path, ranges }];
  });
  return {
    ...base,
    files: read.files.length,
    shown: read.files.slice(0, FILES_SHOWN),
    common,
    sameLines,
  };
}

/** The landed commits against the change request's own files and lines, one row a commit. */
export async function landedOverlap(
  cr: Pick<DispatchChangeRequest, 'ref' | 'files' | 'changedLines'>,
  landed: readonly LandedCommit[],
  changes: ILandedChanges,
  signal?: AbortSignal,
): Promise<LandedOverlap> {
  const own = ownOf(cr);
  const mine = { paths: own.paths, lower: lowerSet(own.paths) };
  const commits: LandedOverlapCommit[] = [];
  for (const commit of landed) {
    signal?.throwIfAborted();
    const read = await changes.of(cr.ref.repositoryId, commit.sha, signal);
    commits.push(commitRow(commit, read, mine, cr.changedLines ?? {}));
  }
  const touching = commits.filter((commit) => commit.common.length > 0);
  const lines = commits.filter((commit) => commit.sameLines.length > 0);
  const ownWords = OWN_WORDS[own.state];
  return {
    own: { state: own.state, count: own.paths.length },
    commits,
    says: `${String(commits.length)} landed commit${commits.length === 1 ? '' : 's'}; ${String(touching.length)} share${touching.length === 1 ? 's' : ''} a file with it, ${String(lines.length)} the same lines; ${ownWords}.`,
  };
}

export interface LandedDiff {
  readonly sha: string;
  readonly path: string;
  readonly diff: string;
  readonly cut: boolean;
}

/** One landed commit's diff of one path; a commit not among `landed` is refused. */
export async function landedDiff(
  repositoryId: string,
  landed: readonly LandedCommit[],
  changes: ILandedChanges,
  sha: string,
  path: string,
  signal?: AbortSignal,
): Promise<LandedDiff> {
  const commit = landed.find(
    (one) => one.sha === sha || (sha.length >= 7 && one.sha.startsWith(sha)),
  );
  if (commit === undefined)
    throw new ImpactReadRefused(
      `${sha} is not a landed commit of this judgement; landed: ${landed.map((one) => one.sha.slice(0, 12)).join(', ') || 'none'}.`,
    );
  const read = await changes.of(repositoryId, commit.sha, signal);
  if (read === null) throw new ImpactReadRefused(`The changes of ${commit.sha} could not be read.`);
  const wanted = path.replace(/^\.\//, '');
  const section = gitDiffSections(read.diff, read.files).find(
    (one) => one.path !== null && one.path.toLowerCase() === wanted.toLowerCase(),
  );
  if (section === undefined)
    throw new ImpactReadRefused(
      `${commit.sha.slice(0, 12)} did not change ${wanted}; it changed: ${read.files.slice(0, FILES_SHOWN).join(', ')}.`,
    );
  const cut = section.content.length > IMPACT_READ_CHARS;
  return {
    sha: commit.sha,
    path: section.path ?? wanted,
    diff: cut ? section.content.slice(0, IMPACT_READ_CHARS) : section.content,
    cut,
  };
}

export interface DesignDocument {
  readonly path: string;
  readonly content: string;
}

export type DesignSection =
  | {
      readonly path: string;
      readonly sections: readonly { name: string; characters: number }[];
    }
  | {
      readonly path: string;
      readonly section: string;
      readonly text: string;
      readonly cut: boolean;
    };

function jsonRecord(content: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(content);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    // silent-catch-ok: not JSON is a markdown document, read by heading.
    return null;
  }
}

function readLimited(text: string): { text: string; cut: boolean } {
  return { text: truncate(text, IMPACT_READ_CHARS), cut: text.length > IMPACT_READ_CHARS };
}

/**
 * One section of a selected document by its heading (markdown) or its top-level field (an accepted
 * record); without `section`, the sections it has with their sizes.
 */
export function designSection(
  documents: readonly DesignDocument[],
  path: string,
  section?: string,
): DesignSection {
  const document = documents.find((one) => one.path === path);
  if (document === undefined)
    throw new ImpactReadRefused(
      `No selected document ${path}; the documents: ${documents.map((one) => one.path).join(', ') || 'none'}.`,
    );
  const record = jsonRecord(document.content);
  if (record !== null) {
    const fields = new Map(Object.entries(record));
    if (section === undefined)
      return {
        path,
        sections: [...fields].map(([name, value]) => ({
          name,
          characters: JSON.stringify(value).length,
        })),
      };
    if (!fields.has(section))
      throw new ImpactReadRefused(
        `${path} has no field ${section}; its fields: ${[...fields.keys()].join(', ')}.`,
      );
    return { path, section, ...readLimited(JSON.stringify(fields.get(section), null, 1)) };
  }
  const found = headings(document.content);
  if (section === undefined) {
    const lines = splitLines(document.content);
    return {
      path,
      sections: found.map((heading) => {
        const range = sectionRange(document.content, heading);
        const text = range === null ? '' : lineWindow(lines, range.start, range.end).join('\n');
        return { name: `${'#'.repeat(heading.level)} ${heading.text}`, characters: text.length };
      }),
    };
  }
  // By its text or as listed (`## Requirements`), else by its slug.
  const named = found.find(
    (heading) =>
      heading.text === section || `${'#'.repeat(heading.level)} ${heading.text}` === section,
  );
  const range = sectionRange(document.content, named ?? section);
  if (range === null)
    throw new ImpactReadRefused(
      `${path} has no section "${section}"; its headings: ${found.map((heading) => heading.text).join(', ') || 'none'}.`,
    );
  return {
    path,
    section: range.heading.text,
    ...readLimited(lineWindow(document.content, range.start, range.end).join('\n')),
  };
}
