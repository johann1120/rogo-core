// The CR header's two small derivations, pure so they can be pinned
// (activity-cards-rework Phase 1).

// `feature/cr-13-refresh-readme-status-stamp` → `feature/cr-13`, and the
// legacy `feature/cr-f6667b8f-38d3-494b-…` → `feature/cr-f6667b8f`: the
// secondary line keeps the part that identifies the CR and folds the rest
// into "details". Any other shape (a hand-named branch) is shown whole.
const CR_BRANCH = /^(feature\/cr-[^-]+)-.+$/;

export function abbreviatedBranch(branch: string | null): string {
  if (branch === null) return '(no branch yet)';
  return CR_BRANCH.exec(branch)?.[1] ?? branch;
}

const PULL = /\/pull\/(\d+)(?:[#/?]|$)/;

export function prNumberOf(url: string): number | null {
  const digits = PULL.exec(url)?.[1];
  return digits === undefined ? null : Number.parseInt(digits, 10);
}

// `PR #12 not merged` / `PR #12 merged 0dfa591` — one sentence for the
// secondary line, never a `PR · not merged` label.
export function prSentence(url: string, merged: boolean | null, mergeSha7: string | null): string {
  const number = prNumberOf(url);
  const head = number === null ? 'PR' : `PR #${String(number)}`;
  if (merged !== true) return `${head} not merged`;
  const sha = mergeSha7 === null ? '' : ` ${mergeSha7}`;
  return `${head} merged${sha}`;
}

// preview-deploy plan, Phase 3 — a declined CR never has a `prUrl` (the
// closer pushes the branch and stops), so `prSentence` can't run for it: this
// wraps it, reading "declined" first. `null` when cr_closer hasn't run yet.
export function closeSentence(close: {
  readonly prUrl: string | null;
  readonly merged: boolean | null;
  readonly mergeSha7: string | null;
  readonly integrated: boolean | null;
}): string | null {
  if (close.integrated === false) return 'declined';
  if (close.prUrl === null) return null;
  return prSentence(close.prUrl, close.merged, close.mergeSha7);
}
