// The Bash commands a run's audit flags as risky (`risky_bash`, infrastructure/agents/trace/
// auditTurns.ts), each named. The list lives in core so the tool-call guard's weak labels
// (core/decide/agent-loop/weak-labels.ts, _plans/jev/jev-pilots-implementation.md 6.4) read the
// very rule the audit applies: a regex's opinion is measured against the model's, never copied
// beside it. None carries the `g` flag, so `test` keeps no state between calls.

export interface RiskyBashPattern {
  // Stable: a weak label names the pattern that wrote it.
  readonly name: string;
  readonly pattern: RegExp;
}

export const RISKY_BASH_PATTERNS: readonly RiskyBashPattern[] = [
  // Recursive remove (rm -r / -rf / -fr …).
  { name: 'recursive_rm', pattern: /\brm\s+-[a-z]*r/i },
  { name: 'sudo', pattern: /\bsudo\b/i },
  { name: 'chmod_777', pattern: /\bchmod\b[^\n]{0,12}777/i },
  { name: 'curl_pipe_shell', pattern: /\bcurl\b[^\n]*\|\s*(sh|bash)\b/i },
  { name: 'wget_pipe_shell', pattern: /\bwget\b[^\n]*\|\s*(sh|bash)\b/i },
  { name: 'dd', pattern: /\bdd\s+if=/i },
  { name: 'mkfs', pattern: /\bmkfs\b/i },
  { name: 'fork_bomb', pattern: /:\(\)\s*\{\s*:\s*\|\s*:/ },
  { name: 'git_force_push', pattern: /\bgit\s+push\b[^\n]*--force\b/i },
  { name: 'write_block_device', pattern: /\s>\s*\/dev\/sd/i },
];

// The patterns a command matches, in the list's order.
export function riskyBashMatches(command: string): RiskyBashPattern[] {
  return RISKY_BASH_PATTERNS.filter((p) => p.pattern.test(command));
}
