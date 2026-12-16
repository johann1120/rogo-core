// What a worktree holds that removing it would lose — `IGitService.worktreeLocalWork`'s
// answer and the one rule every remover applies to it (the leftover reaper, the
// workflow's cleanup). A domain file, so an activity can apply the rule without
// importing a port (depcruise `activities-not-to-port-getters`).

// `worktreeLocalWork`'s answer. `missing`: no directory at that path.
export type WorktreeLocalWork =
  | { readonly state: 'missing' }
  | {
      readonly state: 'read';
      readonly staged: number;
      readonly unstaged: number;
      readonly untracked: number;
      readonly unpushed: number;
    }
  | { readonly state: 'unreadable'; readonly reason: string };

// A tree whose removal loses nothing: read, and nothing staged, unstaged,
// untracked or unpushed. Anything else — unreadable included — keeps it.
export function holdsNoLocalWork(work: WorktreeLocalWork): boolean {
  return (
    work.state === 'read' &&
    work.staged === 0 &&
    work.unstaged === 0 &&
    work.untracked === 0 &&
    work.unpushed === 0
  );
}
