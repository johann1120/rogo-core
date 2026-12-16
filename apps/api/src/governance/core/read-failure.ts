// A failed read in a governance compiler, logged and nothing else (run-logging-and-error-handling,
// 16.2): every call site keeps the result it had — the file skipped, the directory empty, the
// read null — and this only says why. Expected absence (ENOENT, and whatever else the site names)
// at debug; anything else — EACCES, EMFILE, EISDIR — at warn with `err`, since it reads as "no
// file" to the compiler but is not. `area-map.ts`'s `listOnDisk` is the classification.

import type { AbsentCode } from '../../shared/core/domain/absent-on.js';
import { errorCodeOf, isAbsence } from '../../shared/core/domain/absent-on.js';
import { getGovernanceLog } from './ports/GovernanceLog.port.js';

export function noteReadFailure(
  event: string,
  error: unknown,
  fields: Record<string, unknown>,
  absentCodes: readonly AbsentCode[] = ['ENOENT'],
): void {
  const log = getGovernanceLog();
  if (isAbsence(error, absentCodes)) {
    log.debug({ ...fields, code: errorCodeOf(error) }, event);
  } else {
    log.warn({ ...fields, err: error }, event);
  }
}

// `noteReadFailure`, then null — the shape of a `.catch(() => null)` read.
export function nullOnReadFailure(
  event: string,
  fields: Record<string, unknown>,
  absentCodes?: readonly AbsentCode[],
): (error: unknown) => null {
  return (error: unknown) => {
    noteReadFailure(event, error, fields, absentCodes);
    return null;
  };
}
