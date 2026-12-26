// `user_session` on Claude Code: what a developer is told when they pick the activity
// up in their own editor (execution-profiles Phase 8).
//
// `claude` with no arguments is the whole command on purpose. The deep link
// opens the worktree FOLDER (D3 — `vscode://vscode-remote/…` has no command
// slot), so the developer is already in the right directory and the brief is
// already committed beside them; a longer invocation would be a second way to
// say the same thing and a second thing to keep correct.

import type { ExecutionProfile } from '../../../../core/domain/execution-profile.js';
import {
  devVerdictSkillFiles,
  type ProvisionedFile,
} from '../../../../core/domain/slash-commands.js';
import type {
  IUserSessionLauncher,
  UserSessionLaunch,
  UserSessionToolingInput,
} from '../../../../core/ports/UserSessionLauncher.port.js';

export class ClaudeUserSessionLauncher implements IUserSessionLauncher {
  launch(profile: ExecutionProfile): UserSessionLaunch {
    if (profile.harness !== 'claude_code') {
      throw new Error(
        `ClaudeUserSessionLauncher was handed profile '${profile.id}' on harness '${profile.harness}'.`,
      );
    }
    return {
      harnessName: 'Claude Code',
      // The model the profile names, passed explicitly: the developer's own
      // config would otherwise decide, and then the activity would run on a
      // different model than the one the profile chose.
      startCommand: [
        'claude',
        ...(profile.model === null ? [] : ['--model', profile.model]),
        ...(profile.effort === null ? [] : ['--effort', profile.effort]),
      ].join(' '),
      // claude.ai/code is Claude's hosted surface, so this harness — and only
      // this harness — can also be worked without an editor at all.
      hostedWebSession: true,
    };
  }

  // `/rogo-verdict` to deliver and `/rogo-start` to orient, both rewritten for
  // the CR branch the dev worktree sits beside and the step it is open for
  // (harness-session-modes Phase 4).
  toolingFiles(input: UserSessionToolingInput): ProvisionedFile[] {
    return devVerdictSkillFiles(
      input.crBranch,
      input.reconcileUrl,
      input.step,
      input.openTicketsUrl,
    );
  }
}
