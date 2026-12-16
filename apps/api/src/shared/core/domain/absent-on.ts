// The one sanctioned way a catch turns an error into "absent"
// (_plans/run-logging/run-logging-and-error-handling.md, the contract's "Expected absence"): a
// file or path that may not exist reads as absent on the codes named — ENOENT and the like —
// and every other error is rethrown, so a permission error or a full disk is never read as
// "not there". Portable: no Node import.
//
//   const text = await readFile(path, 'utf8').catch((error: unknown) => absentOn(error, ['ENOENT']));
//   // text: string | undefined

export type AbsentCode = 'ENOENT' | 'ENOTDIR' | 'EISDIR';

export function errorCodeOf(error: unknown): string | undefined {
  if (error === null || typeof error !== 'object') return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

// Undefined when `error` carries one of `codes`; rethrows it otherwise.
export function absentOn(error: unknown, codes: readonly AbsentCode[] = ['ENOENT']): undefined {
  const code = errorCodeOf(error);
  if (code !== undefined && (codes as readonly string[]).includes(code)) return;
  throw error;
}

// True when `error` carries one of `codes` — for a catch that must branch rather than return.
export function isAbsence(error: unknown, codes: readonly AbsentCode[] = ['ENOENT']): boolean {
  const code = errorCodeOf(error);
  return code !== undefined && (codes as readonly string[]).includes(code);
}
