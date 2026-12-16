// `user_session` — the developer runs the agent in their OWN editor.
//
// A THIRD, narrow contract rather than a method on either runner port (ISP).
// The other two ports are about a session we hold: we open it, we stream it, we
// close it. This one is about a session we do not hold at all — the only thing
// the platform contributes is telling the developer which harness to start and
// how. There is nothing to stream and nothing to close.
//
// Deliberately synchronous and pure: a launch is derived from the profile, not
// fetched. What it does NOT carry is the folder link — a
// `vscode://vscode-remote/…` URL needs an ssh host, a unix account and a
// worktree path, none of which are properties of a profile (see D3: the link
// opens a folder and cannot carry a command, which is exactly why the harness
// has to reach the developer through the instructions file instead).

import type { ExecutionProfile, HarnessId } from '../domain/execution-profile.js';
import type { ProvisionedFile, StepBriefFacts } from '../domain/slash-commands.js';

export interface UserSessionLaunch {
  // How the harness is named to a person, e.g. 'Claude Code'.
  harnessName: string;
  // The exact command to run in the opened folder to start it.
  startCommand: string;
  // Whether this harness can also be driven from a HOSTED web session
  // (claude.ai/code). Claude-only today; a harness with no hosted surface gets
  // no link rather than a dead one.
  hostedWebSession: boolean;
}

// What a dev worktree needs written into it so the developer can DELIVER from
// this harness (harness-session-modes Phase 4): the CR branch the result must
// land on, and the reconcile endpoint to nudge once it has.
export interface UserSessionToolingInput {
  crBranch: string;
  reconcileUrl?: string | undefined;
  // Which step the worktree is open for, so the harness can write an
  // orientation skill naming it. Null when the caller does not know — the
  // delivery tooling still works; only the orientation is skipped.
  step?: StepBriefFacts | null;
  // Where the harness can ask which tickets are STILL PENDING on this CR.
  // `step` is a snapshot taken when the workspace was opened and is never
  // rewritten afterwards, so by itself it goes stale the moment the developer
  // delivers — the orientation skill checks it against this list rather than
  // sending them back into a step they already finished.
  openTicketsUrl?: string | undefined;
}

export interface IUserSessionLauncher {
  launch(profile: ExecutionProfile): UserSessionLaunch;
  // The harness's own delivery tooling for a dev worktree — Claude Code's
  // `/rogo-verdict` skill; empty for a harness whose bundle cannot carry one
  // yet (the brief in the step folder states the contract regardless). Every
  // path returned here MUST be in `PROVISIONED_TOOLING_PATHS`, or a whole-tree
  // commit sweeps it into the change.
  toolingFiles(input: UserSessionToolingInput): ProvisionedFile[];
}

// Per-harness, like the two runner registries (execution-profiles Phase 4).
// Adding a harness is one more registration; nothing branches on harness id
// outside this map.
const _byHarness = new Map<HarnessId, IUserSessionLauncher>();

export function registerUserSessionLauncher(harness: HarnessId, impl: IUserSessionLauncher): void {
  _byHarness.set(harness, impl);
}

// Throws naming the harness. No fallback: guessing a start command would hand a
// developer a command their harness does not have, which is worse than no
// instructions at all.
export function getUserSessionLauncher(harness: HarnessId): IUserSessionLauncher {
  const impl = _byHarness.get(harness);
  if (!impl) {
    const known = [..._byHarness.keys()].join(', ') || '(none)';
    throw new Error(
      `No user-session launcher registered for harness '${harness}'. Registered: ${known}.`,
    );
  }
  return impl;
}

export function hasUserSessionLauncher(harness: HarnessId): boolean {
  return _byHarness.has(harness);
}

export function resetUserSessionLaunchers(): void {
  _byHarness.clear();
}
