// The one owner of the browsers a worktree's checks drive (prod CR-23): where they live, which
// revision the worktree's own Playwright needs, whether it is there, and the command that puts it
// there. Every check path asks it — the verification runner before the repository's checks and
// before browser-smoke, `check_environment` for what a model reads — so no caller decides a
// browser path, installs one itself or relies on a browser some earlier run left behind.
//
// Building it decides nothing about running it: `prepare` hands the env and the install command
// back, and the runner runs that command like every other (its limits, logging and secrets).

// What the worktree needs and whether this box has it. Read off the filesystem, nothing run.
export type BrowserReadiness =
  // The worktree has no Playwright: its checks drive no browser.
  | { state: 'not_needed' }
  // The revision its Playwright needs is in `root`.
  | { state: 'ready'; root: string; playwright: string; revision: string }
  // It is not there yet; `prepare` names the install that puts it there.
  | { state: 'missing'; root: string; playwright: string; revision: string | null };

export interface BrowserPreparation {
  // Set on every command of the run, so each finds the same browsers.
  env: Record<string, string>;
  // The worktree Playwright's own install of the revision it needs; a no-op when it is there.
  install: { file: string; args: string[] } | null;
  readiness: BrowserReadiness;
}

export interface IBrowserProvisioner {
  readiness(worktreePath: string): Promise<BrowserReadiness>;
  prepare(worktreePath: string): Promise<BrowserPreparation>;
}
