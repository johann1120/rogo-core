// `user_session` on DeepSeek Harness: what a developer is told when they pick the
// activity up in their own editor (execution-profiles Phase 8).
//
// `dsh web` opens dsh's own browser UI on the worktree the deep link already
// put them in. The model is chosen in that UI (Settings → Models), because a
// `dsh web` launch has no model flag: the instructions name the route and
// model the profile pinned so the developer picks the same one. The route
// itself is declared in the developer's OWN dsh home — Rogo's routes are env
// on the box the api runs on, not a file a `dsh web` on a laptop can read.

import { splitModelRef } from '../../../../../models/core/domain/providers/provider.js';
import type { ExecutionProfile } from '../../../../core/domain/execution-profile.js';
import type { ProvisionedFile } from '../../../../core/domain/slash-commands.js';
import type {
  IUserSessionLauncher,
  UserSessionLaunch,
  UserSessionToolingInput,
} from '../../../../core/ports/UserSessionLauncher.port.js';

export class DshUserSessionLauncher implements IUserSessionLauncher {
  launch(profile: ExecutionProfile): UserSessionLaunch {
    if (profile.harness !== 'dsh') {
      throw new Error(
        `DshUserSessionLauncher was handed profile '${profile.id}' on harness '${profile.harness}'.`,
      );
    }
    const route = profile.model === null ? null : splitModelRef(profile.model);
    return {
      harnessName: 'DeepSeek Harness',
      startCommand:
        route === null
          ? 'dsh web'
          : `dsh web   # your dsh home must declare route '${route.providerId}'; then pick it and model '${route.servedName}' under Settings → Models`,
      // dsh has no hosted surface: the browser UI it opens is local.
      hostedWebSession: false,
    };
  }

  // Nothing yet: the dsh bundle has no skill mechanism to carry `/rogo-verdict`
  // through, and a Claude Code skill in a dsh worktree would be a file nothing
  // reads. The brief in the step folder states the delivery contract in full.
  toolingFiles(_input: UserSessionToolingInput): ProvisionedFile[] {
    return [];
  }
}
