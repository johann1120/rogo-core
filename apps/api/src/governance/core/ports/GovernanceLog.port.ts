// Where governance core writes its log lines (run-logging-and-error-handling, Area 16).
//
// A port rather than an import of `logger.ts` because the compilers are shared with the
// `pnpm code-map:lint` / `documents:lint` / `obligations:list` scripts, which run in a target
// repo with no api env: `logger.ts` reads `env.ts`, which exits on a missing DATABASE_URL. The
// api and the worker register the api logger at wiring; a script, a spec or anything not wired
// writes nowhere (the compilers' results carry their warnings either way). The frame's ids are
// written by the api logger's mixin, never here.

export interface GovernanceLog {
  debug(fields: Record<string, unknown>, msg: string): void;
  info(fields: Record<string, unknown>, msg: string): void;
  warn(fields: Record<string, unknown>, msg: string): void;
}

function writeNothing(): void {
  /* unwired: silent */
}

const silent: GovernanceLog = { debug: writeNothing, info: writeNothing, warn: writeNothing };

let _impl: GovernanceLog = silent;

export function registerGovernanceLog(impl: GovernanceLog): void {
  _impl = impl;
}

// Never throws: unwired is silent, not an error.
export function getGovernanceLog(): GovernanceLog {
  return _impl;
}

export function resetGovernanceLog(): void {
  _impl = silent;
}
