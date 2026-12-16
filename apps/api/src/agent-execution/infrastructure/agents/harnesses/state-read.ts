// Reading a harness's own state — its transcript, its usage, its session log
// (_plans/run-logging/run-logging-and-error-handling.md, 3.4): a file or folder that is not there
// (ENOENT, `isAbsence`) is absent, as it always was; any other failure — a permission, a full
// table of open files — keeps the same fallback but is said at warn with its `err`, so missing
// numbers are never silent.

import { getLogger } from '../../../../logger.js';
import { errorCodeOf, isAbsence } from '../../../../shared/core/domain/absent-on.js';

// The catch handler: `fallback` either way, a `harness.state.unreadable` line when it was not
// absence. `reader` names what was being read (`dsh.session_log`, `codex.rollout`, …).
export function absentOrWarn<T>(
  fallback: T,
  at: { readonly reader: string; readonly path: string },
): (error: unknown) => T {
  return (error) => {
    if (!isAbsence(error)) {
      getLogger().warn(
        { reader: at.reader, path: at.path, code: errorCodeOf(error) ?? null, err: error },
        'harness.state.unreadable',
      );
    }
    return fallback;
  };
}

// A line of a harness's record that does not parse — a torn last line, a garbled one — skipped
// as before, at debug. Its length only: the line is the model's content.
export function lineSkipped(reader: string, line: string, error: unknown): void {
  getLogger().debug({ reader, bytes: line.length, err: error }, 'harness.state.line_skipped');
}
