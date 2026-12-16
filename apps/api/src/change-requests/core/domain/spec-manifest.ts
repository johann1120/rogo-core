// The server-owned spec manifest of a required verification script
// (developer-loop-speed-and-judge-convergence 5.5/5.6): the spec files the
// developer's sandbox could not run — the phase's plan steps' `verifiedBy.specs`
// and the delivery's `deferredSpecs` — which the required script must run on its
// managed lease, and which the runner then proves were run from the run's own
// reports. A manifest file the run did not report is a failed check, never a pass.

import { specManifestPath } from '../../../shared/core/domain/spec-path.js';

// One manifest file and what the run that read the delivered tree did with it:
//   passed   reported with at least one executed test, none failed
//   failed   reported with a failed test
//   not_run  absent from every report the run wrote, or reported with nothing executed
//   missing  not a file in the delivered tree
//   invalid  not a repository-relative path the runner will hand to a script
export type SpecManifestStatus = 'passed' | 'failed' | 'not_run' | 'missing' | 'invalid';

export interface SpecManifestEntry {
  file: string;
  status: SpecManifestStatus;
}

export const SPEC_MANIFEST_MAX_FILES = 200;

// Which manifest paths the runner marks `invalid` — not a repository-relative path a script may
// hand to a test runner — is `specPathProblem` (`spec-path.ts`), the rule both submit gates
// hold `deferredSpecs` and `verifiedBy.specs` to.

// The manifest's files: trimmed, `./` dropped (`specManifestPath`), deduplicated, in first-seen
// order.
export function specManifestFiles(...lists: readonly (readonly string[])[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const file of lists.flat()) {
    const normalized = specManifestPath(file);
    if (normalized === '' || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

const SPEC_MANIFEST_HEADING = 'Deferred specs (the required script must run each one):';

export function specManifestPassed(entries: readonly SpecManifestEntry[]): boolean {
  return entries.every((entry) => entry.status === 'passed');
}

const STATUS_TEXT: Record<SpecManifestStatus, string> = {
  passed: 'passed',
  failed: 'FAILED',
  not_run: "NOT RUN: absent from the run's reports",
  missing: 'MISSING: not a file in the delivered tree',
  invalid: 'INVALID: not a repository-relative spec path',
};

export function formatSpecManifest(entries: readonly SpecManifestEntry[]): string {
  if (entries.length === 0) return '';
  return [
    SPEC_MANIFEST_HEADING,
    ...entries.map((entry) => `- ${entry.file}: ${STATUS_TEXT[entry.status]}`),
  ].join('\n');
}
