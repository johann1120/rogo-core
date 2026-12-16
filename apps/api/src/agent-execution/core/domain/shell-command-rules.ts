// The shell commands a step's contract may refuse by rule (model-step-tools 12.2, 12.3), in the
// spelling a contract's `disallowedTools` carries them: Claude Code's own (`Bash(git:*)`), a
// command prefix on Rogo's `Bash`. Claude Code holds each as a deny rule; another harness holds
// what its launch profile can translate and says what it cannot (`_docs/code-harness-
// architecture.md`, "Shell command rules").
//
// A prefix rule sees the command line a harness was handed, not what runs inside it: `sh -c '…'`,
// a command after `cd x &&` on a harness that does not split compound commands, or an edit by
// redirection (`cat > f`) passes it. The turn audit's count (`shell-calls.ts`, flags
// `shell_git_write` / `shell_edit`) is the measure of what still gets through.

import { isRogoToolName } from './rogo-tool-vocabulary.js';

// What the developer is refused: every git command — Rogo commits for the step, and the change's
// git reads are tools (`changes`, `diff`, `file_at`, `history`, `restore_file`) — and the in-place
// editors its edit tools replace (`Edit`, `edit_files`). File deletes, moves and new folders stay
// on the shell: no tool does them yet, so refusing them would take a capability away.
export const RAW_GIT_AND_SHELL_EDIT_RULES: readonly string[] = [
  'Bash(git:*)',
  'Bash(sed -i:*)',
  'Bash(sed --in-place:*)',
  'Bash(perl -i:*)',
  'Bash(perl -pi:*)',
];

const COMMAND_RULE = /^Bash\((.+):\*\)$/;

/** The command prefix a rule refuses (`git`, `sed -i`), or null when `entry` is not a rule. */
export function commandRulePrefix(entry: string): string | null {
  const match = COMMAND_RULE.exec(entry);
  const prefix = match?.[1]?.trim() ?? '';
  return prefix === '' ? null : prefix;
}

/** A contract's tool entry: a name of Rogo's vocabulary, or a command rule on `Bash`. */
export function isRogoToolEntry(entry: string): boolean {
  return isRogoToolName(entry) || commandRulePrefix(entry) !== null;
}
