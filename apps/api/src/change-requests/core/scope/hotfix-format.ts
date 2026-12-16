// The Ask hotfix's edits, formatted by the repository's fix commands (model-step-tools 7.2): every
// edit operation's files go through `fixCommands` (the same setting the developer's
// `format_files` runs) in Ask's sandbox before they are written to the hotfix branch. A formatter
// that fails never loses the edit: the files are written as edited and the answer says why. The
// adapter and its fake both apply this, so they cannot disagree.

import type { AskFormatResult } from '../ports/AskWorkspace.port.js';

export interface FormattedHotfixFiles {
  readonly files: readonly { path: string; content: string }[];
  // What the answer says of the formatting.
  readonly says: string;
}

/** The files to write, and what formatting them did. `format` runs the commands in the sandbox. */
export async function formatHotfixFiles(
  files: readonly { path: string; content: string }[],
  commands: readonly string[],
  format: (
    files: readonly { path: string; content: string }[],
    commands: readonly string[],
  ) => Promise<AskFormatResult>,
): Promise<FormattedHotfixFiles> {
  if (commands.length === 0)
    return {
      files,
      says: 'The repository names no fix commands (`settings.verification.fixCommands`): written as edited.',
    };
  const named = commands.map((command) => `\`${command}\``).join(', ');
  const result = await format(files, commands);
  if (result.failed !== null) {
    const why = result.failed.timedOut ? 'timed out' : `exited ${String(result.failed.exitCode)}`;
    const tail = result.failed.output.trim().split('\n').slice(-5).join('\n');
    const output = tail === '' ? '' : `\n${tail}`;
    return {
      files,
      says: `\`${result.failed.command}\` ${why}: written as edited, not formatted.${output}`,
    };
  }
  const before = new Map(files.map((file) => [file.path, file.content]));
  const changed = result.files.filter((file) => before.get(file.path) !== file.content);
  return {
    files: result.files,
    says:
      changed.length === 0
        ? `Formatted with ${named}: nothing to change.`
        : `Formatted with ${named}: ${changed.map((file) => file.path).join(', ')} changed.`,
  };
}
