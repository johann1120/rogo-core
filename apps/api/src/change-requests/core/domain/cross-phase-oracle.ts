// G6 — cross-phase consistency oracle (deterministic half). Pure checks over a
// phase's declared scope + claimed artifacts vs what actually landed, so a
// phase silently drifting off the prior phase's plan becomes a first-class
// flag instead of an invisible seam failure. The LLM "does the implementation
// satisfy the plan" check (sampled, credential-gated) lives separately and is
// layered on top of these.

export interface CoherenceBreach {
  code:
    | 'planned_file_untouched'
    | 'missing_artifact'
    | 'cited_file_not_in_diff'
    // The sampled LLM judge (G6) found the implementation does not satisfy the plan.
    | 'plan_not_satisfied';
  detail: string;
}

// A phase declared it owns certain files (source_files_in_phase). Any declared
// file that never appears in the diff by the time the phase commits is a
// planned-but-not-implemented breach. (Extra changed files are NOT flagged —
// the cumulative diff legitimately carries earlier phases' work.)
export function checkPlannedFilesTouched(
  declaredScope: readonly string[],
  changedFiles: readonly string[],
): CoherenceBreach[] {
  const changed = new Set(changedFiles);
  return declaredScope
    .filter((f) => !changed.has(f))
    .map((f) => ({ code: 'planned_file_untouched' as const, detail: f }));
}

// Artifacts a phase's output claims to have produced must actually exist.
export function checkArtifactsExist(
  claimedPaths: readonly string[],
  exists: (relPath: string) => boolean,
): CoherenceBreach[] {
  return claimedPaths
    .filter((p) => !exists(p))
    .map((p) => ({ code: 'missing_artifact' as const, detail: p }));
}

// Parse the changed file paths out of a unified `git diff` string (the `+++ b/…`
// side, falling back to the `diff --git` header for deletions).
export function changedFilesFromDiff(diff: string): string[] {
  const files = new Set<string>();
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) {
      const p = line.slice(4).trim();
      if (p !== '/dev/null') files.add(p.replace(/^b\//, ''));
    } else if (line.startsWith('diff --git ')) {
      // `diff --git a/<path> b/<path>` — split on the ` b/` separator (no
      // backtracking regex). Captures renames/deletions the `+++` line misses.
      const rest = line.slice('diff --git '.length);
      const sep = rest.indexOf(' b/');
      if (sep > 0) files.add(rest.slice(sep + 3));
    }
  }
  return [...files];
}
