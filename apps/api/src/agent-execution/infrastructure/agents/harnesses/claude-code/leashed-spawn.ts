// Claude Code under the leash (_plans/mvp-rework/01-session-resume.md, Decision 1, layer 2): the
// SDK's `spawnClaudeCodeProcess` (sdk.d.ts:2377; Rogo set none before), so a drive that holds a
// session lease runs the CLI in a process group the leash kills when the lease can no longer be
// proven. The SDK drains the CLI's stderr only on its own spawner; here the leash's side drains
// it, into `onStderr`. The SDK's forwarded `signal` (it aborts after its stdin-EOF grace) runs
// the leash's ladder. `onExit` hears the CLI's exit — its code and signal — so the drive can log
// it with the stderr tail (failure-logging-and-diagnosis 4.1).

import type { SessionLeash } from '../../../../core/ports/SessionLease.port.js';
import { spawnLeashed } from '../leash/leashed-spawn.js';
import type { SdkSpawnedProcess, SdkSpawnOptions } from './sdk.js';

export function leashedClaudeSpawn(
  leash: SessionLeash,
  onStderr?: (line: string) => void,
  onExit?: (code: number | null, signal: NodeJS.Signals | null) => void,
): (options: SdkSpawnOptions) => SdkSpawnedProcess {
  return (options) => {
    const child = spawnLeashed(options.command, options.args, {
      ...(options.cwd !== undefined && { cwd: options.cwd }),
      env: options.env,
      leash,
      signal: options.signal,
      ...(onStderr !== undefined && { onStderr }),
    });
    if (onExit !== undefined) child.once('exit', onExit);
    return child;
  };
}
