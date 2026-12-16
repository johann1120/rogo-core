// What a retry of a failed step throws away (_plans/push-failure-and-redo-recovery.md, Phase 4).
//
// `retry_step` is a redo from the failed step. Inside a gate it rewinds to where the gate's first
// round started, and drops every round's commits and verdicts with it. CR-15 (prod, 2026-11-04):
// "Retry the failed step" hid that it would drop three commits, the developer's round-2 fixes
// among them. So the approval card says what a retry drops, and `explain_cr` suggests the retry
// only when it drops nothing finished — otherwise it suggests reading the redo's preview first.

import type { RedoPreview } from '@rogo/api-schemas';

const SHOWN_COMMITS = 5;

// The finished work a redo drops, in one sentence; null when it drops none.
export function whatARetryDrops(
  preview: Pick<RedoPreview, 'target' | 'branch' | 'verdicts'>,
): string | null {
  const { count, commits } = preview.branch.dropped;
  const verdicts = preview.verdicts.length;
  if (count === 0 && verdicts === 0) return null;
  const parts: string[] = [];
  if (count > 0) {
    const named = commits
      .slice(0, SHOWN_COMMITS)
      .map((commit) => commitWords(commit))
      .join('; ');
    const more = count > SHOWN_COMMITS ? `; and ${String(count - SHOWN_COMMITS)} more` : '';
    parts.push(`${plural(count, 'commit')} (${named}${more})`);
  }
  if (verdicts > 0) parts.push(plural(verdicts, 'review verdict'));
  return `It redoes from ${preview.target.label} and drops ${parts.join(' and ')}.`;
}

// A dropped commit by its short sha and subject: since step records left git
// (_plans/cr-lands-as-one-commit.md 1.2) the branch holds code commits only, and each is a
// person's, an agent's or a phase's work; the step results a retry drops are its verdicts.
function commitWords(commit: { sha: string; subject: string }): string {
  return `${commit.sha.slice(0, 7)} ${commit.subject}`;
}

function plural(n: number, noun: string): string {
  return `${String(n)} ${noun}${n === 1 ? '' : 's'}`;
}
