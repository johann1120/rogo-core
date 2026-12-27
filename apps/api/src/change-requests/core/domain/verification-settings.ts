import { isRecord } from '@rogo/api-schemas/primitives';

import { VERIFICATION_REQUIRED_SCRIPT_TIMEOUT_MS } from '../../../platform/core/domain/settings/review-limits.js';

// A required script's limit when it declares none: its setting's default. A run reads the frozen
// value instead (`verificationLimitsOf`) and hands it to `readRequiredVerificationScripts`.
export const DEFAULT_REQUIRED_VERIFICATION_TIMEOUT_MS =
  VERIFICATION_REQUIRED_SCRIPT_TIMEOUT_MS.default;

// Operator-authored commands, shared by the mandatory phase validator and document checks.
// A repository may name an allowlist entry; it cannot supply its command.
export interface VerificationScript {
  command: string;
  timeoutMs?: number;
  install?: boolean;
}

export interface RequiredVerificationScript extends VerificationScript {
  name: string;
}

// Registrar patches preserve unrelated settings and existing allowlisted commands. Required
// names are replaced only when explicitly supplied, including [] to disable the requirement.
export function patchVerificationSettings(
  settings: unknown,
  patch: { envPath?: string; scripts?: unknown; requiredScripts?: unknown },
): Record<string, unknown> {
  const current = object(settings);
  const verification = object(current['verification']);
  const next = {
    ...current,
    verification: {
      ...verification,
      ...(patch.envPath !== undefined && { envPath: patch.envPath }),
      ...(patch.scripts !== undefined && {
        scripts: { ...object(verification['scripts']), ...object(patch.scripts) },
      }),
      ...(patch.requiredScripts !== undefined && { requiredScripts: patch.requiredScripts }),
    },
  };
  if (patch.scripts !== undefined) {
    if (
      patch.scripts === null ||
      typeof patch.scripts !== 'object' ||
      Array.isArray(patch.scripts)
    ) {
      throw new Error('verification scripts must be an object of script definitions');
    }
    // Validate every supplied command even when it is not mandatory yet.
    const names = Object.keys(patch.scripts);
    const validation = readRequiredVerificationScripts({
      verification: { ...next.verification, requiredScripts: names },
    });
    if (validation.error !== undefined) throw new Error(validation.error);
  }
  if (patch.scripts !== undefined || patch.requiredScripts !== undefined) {
    const validation = readRequiredVerificationScripts(next);
    if (validation.error !== undefined) throw new Error(validation.error);
  }
  return next;
}

function object(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function scriptOf(value: unknown): VerificationScript | null {
  const obj = object(value);
  const command = obj['command'];
  if (typeof command !== 'string' || command.trim() === '') return null;
  const timeoutMs = obj['timeoutMs'];
  const install = obj['install'];
  return {
    command: command.trim(),
    ...(typeof timeoutMs === 'number' &&
      Number.isFinite(timeoutMs) &&
      timeoutMs > 0 && { timeoutMs }),
    ...(typeof install === 'boolean' && { install }),
  };
}

// What `run_check` reads of the verification setting (model-step-tools 6.1), operator text all:
// `prepare` — the commands that generate code and build what a typecheck reads (null: not named);
// `fileCommands` — the command a file-scoped `lint` or `spec` runs, its files following it as argv
// (absent: the repository's own `lint` or `test` script takes them).
export interface RunCheckSettings {
  prepare: string[] | null;
  fileCommands: { lint?: string; spec?: string };
  // `fixCommands` (model-step-tools 7.2): the commands that fix files in place — a formatter, a
  // linter's `--fix` — each run with the files after it as argv. Empty: none named.
  fixCommands: string[];
  // The command that takes pictures of the screen named after it. Absent: the repository has none.
  screenCommand?: string;
}

export function readRunCheckSettings(settings: Record<string, unknown>): RunCheckSettings {
  const verification = object(settings['verification']);
  const prepare = verification['prepare'];
  const files = object(verification['fileCommands']);
  const command = (value: unknown): string | undefined =>
    typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
  const lint = command(files['lint']);
  const spec = command(files['spec']);
  const screen = command(verification['screenCommand']);
  return {
    prepare: Array.isArray(prepare)
      ? prepare.flatMap((entry) => {
          const named = command(entry);
          return named === undefined ? [] : [named];
        })
      : null,
    fileCommands: { ...(lint !== undefined && { lint }), ...(spec !== undefined && { spec }) },
    fixCommands: Array.isArray(verification['fixCommands'])
      ? verification['fixCommands'].flatMap((entry) => {
          const named = command(entry);
          return named === undefined ? [] : [named];
        })
      : [],
    ...(screen !== undefined && { screenCommand: screen }),
  };
}

export function readVerificationScripts(
  settings: Record<string, unknown>,
): ReadonlyMap<string, VerificationScript> {
  const scripts = object(object(settings['verification'])['scripts']);
  return new Map(
    Object.entries(scripts).flatMap(([key, value]) => {
      const script = scriptOf(value);
      return script === null ? [] : [[key, script] as const];
    }),
  );
}

// Required entries fail closed: dropping a malformed timeout or command here could silently
// remove the operator's browser gate. Optional document checks retain their existing reader.
export function runsSpecsAfterDelivery(settings: Record<string, unknown>): boolean | null {
  const required = readRequiredVerificationScripts(settings);
  if (required.error !== undefined) return null;
  return required.scripts.length > 0;
}

export function readRequiredVerificationScripts(
  settings: Record<string, unknown>,
  defaultTimeoutMs: number = DEFAULT_REQUIRED_VERIFICATION_TIMEOUT_MS,
): {
  scripts: RequiredVerificationScript[];
  error?: string;
} {
  const verification = object(settings['verification']);
  const required = verification['requiredScripts'];
  if (required === undefined) return { scripts: [] };
  if (
    !Array.isArray(required) ||
    required.some((key) => typeof key !== 'string' || key.trim() === '')
  ) {
    return { scripts: [], error: 'verification.requiredScripts must be an array of script names' };
  }
  const allowlist = object(verification['scripts']);
  const scripts: RequiredVerificationScript[] = [];
  for (const name of new Set(required as string[])) {
    const raw = object(Object.entries(allowlist).find(([key]) => key === name)?.[1]);
    const script = scriptOf(raw);
    if (
      script === null ||
      (raw['timeoutMs'] !== undefined && script.timeoutMs === undefined) ||
      // Node timers above this limit overflow to 1ms instead of honoring the gate's budget.
      (script.timeoutMs !== undefined && script.timeoutMs > 2_147_483_647) ||
      (raw['install'] !== undefined && script.install === undefined)
    ) {
      return { scripts: [], error: `Required verification script '${name}' is missing or invalid` };
    }
    scripts.push({
      name,
      ...script,
      timeoutMs: script.timeoutMs ?? defaultTimeoutMs,
    });
  }
  return { scripts };
}
