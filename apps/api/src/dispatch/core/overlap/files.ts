// Whether two pieces of work share a file (_plans/dispatcher-keeps-work-moving.md, 6.2): the finer
// overlap, a feature of `overlap/` beside the hold that asks it (`hold.ts`). Pure.
//
// Two pieces of work that meet on a functional area are held apart because they may change the
// same files. When both file sets are known and complete (`workFilesSchema`: the detailed design's
// files and non-path artifacts, the committed phases' changes, nothing missing) and no file is in
// both, they share the functional area and no file: the hold lets them run together and the
// report keeps the overlap, marked. Anything less is `unknown` and holds as the functional areas
// say, exactly as before:
// - either set absent (no detailed design yet: a draft, a design before the split) or incomplete;
// - the two in different repositories — their files never collide, but a capability links what
//   they mean, and cross-repository disjointness is not decided here (the plan's Backlog).
//
// A file is shared when both name it, compared without case (a checkout on a case-insensitive
// disk makes `Foo.ts` and `foo.ts` one file), or when one names a folder the other's file is in.

import type { OverlapFiles, WorkFiles } from '@rogo/api-schemas';

// `OverlapFiles`, or unknown.
export type FileContact = OverlapFiles | 'unknown';

import { dirOf } from '@rogo/api-schemas/primitives';

export interface FileParty {
  repositoryId: string;
  files?: WorkFiles | null;
}

function known(files: WorkFiles | null | undefined): readonly string[] | null {
  if (files === null || files === undefined || files.incomplete.length > 0) return null;
  return files.paths;
}

function lower(paths: readonly string[]): Set<string> {
  return new Set(paths.map((path) => path.toLowerCase()));
}

// Whether any of `a`'s paths, or a folder one sits in, is among `b`'s.
function reaches(a: readonly string[], b: ReadonlySet<string>): boolean {
  for (const path of a) {
    let at = path.toLowerCase();
    while (at !== '') {
      if (b.has(at)) return true;
      at = dirOf(at);
    }
  }
  return false;
}

export function fileContactOf(a: FileParty, b: FileParty): FileContact {
  if (a.repositoryId !== b.repositoryId) return 'unknown';
  const aPaths = known(a.files);
  const bPaths = known(b.files);
  if (aPaths === null || bPaths === null) return 'unknown';
  return reaches(aPaths, lower(bPaths)) || reaches(bPaths, lower(aPaths)) ? 'shared' : 'none';
}

// Known apart: both sets complete, in one repository, no file in both. Only this lets two pieces
// of work that meet on a functional area through.
export function filesApart(a: FileParty, b: FileParty): boolean {
  return fileContactOf(a, b) === 'none';
}
