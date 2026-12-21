// Compatibility read API; all purpose metadata and limits belong to the declaration registry.
import { ASK_DECLARATIONS, type AskPurpose } from './declarations.js';

export type { AskPurpose } from './declarations.js';

const PURPOSES: ReadonlyMap<string, AskPurpose> = new Map(
  ASK_DECLARATIONS.map((declaration) => [
    declaration.name,
    Object.freeze({
      maxOutputTokens: declaration.maxOutputTokens,
      ...(declaration.model !== undefined && { model: declaration.model }),
      ...(declaration.maxTurns !== undefined && { maxTurns: declaration.maxTurns }),
      ...(declaration.timeoutMs !== undefined && { timeoutMs: declaration.timeoutMs }),
      ...(declaration.optionalCalls !== undefined && {
        optionalCalls: declaration.optionalCalls,
      }),
      ...(declaration.bytesPerToken !== undefined && {
        bytesPerToken: declaration.bytesPerToken,
      }),
      ...(declaration.argumentBytes !== undefined && {
        argumentBytes: declaration.argumentBytes,
      }),
      ...(declaration.needsTools !== undefined && { needsTools: declaration.needsTools }),
      ...(declaration.classifiedFailures !== undefined && {
        classifiedFailures: declaration.classifiedFailures,
      }),
    }),
  ]),
);
const DEFAULT_PURPOSE: AskPurpose = Object.freeze({ maxOutputTokens: 1000 });

export function askPurposeNames(): string[] {
  return [...PURPOSES.keys()];
}

export function askPurpose(purpose: string): AskPurpose {
  return PURPOSES.get(purpose) ?? DEFAULT_PURPOSE;
}

// Configuration lists purpose metadata without receiving execution-selection internals.
export const ASK_USE_METADATA = Object.freeze(
  ASK_DECLARATIONS.map(({ name, label, description, accepts, required }) =>
    Object.freeze({ name, label, description, accepts, required }),
  ),
);
