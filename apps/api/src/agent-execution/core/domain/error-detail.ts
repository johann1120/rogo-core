// What a failure was, kept where the tools can read it (_plans/cr-diagnosis-finds-the-cause.md
// 1.4): an error's cause chain as `[{ name, message, code? }]`, outermost first, innermost last.
// Each message is Rogo's own error text — secret-scrubbed and bounded like a refused call's
// result (`boundedErrorText`). An error that carries `evidence` — what its failure was decided on,
// a judge's reply (run-logging 2.3) — keeps it beside its message on its own link, bounded at
// 4 KB by `failureEvidence` and never cut to the message's 1 KB. Pure: no I/O, no logger.

import { failureEvidence } from '../../../shared/core/domain/failure-evidence.js';
import { boundedErrorText } from './agent-trace-redaction.js';

export interface ErrorDetailEntry {
  readonly name: string;
  readonly message: string;
  // The error's own code when it has one (a Prisma `P2010`, a Node `ECONNRESET`).
  readonly code?: string;
  // What the failure was decided on (the error's own `evidence`): scrubbed, at most 4 KB.
  readonly evidence?: string;
}

// Enough for any real wrap chain; a cycle or a pathological chain stops here.
const MAX_CHAIN = 10;

// The cause chain of what was thrown, outermost first. A thrown non-Error is one entry.
export function errorDetailOf(error: unknown): ErrorDetailEntry[] {
  if (!(error instanceof Error)) {
    return [{ name: typeof error, message: boundedErrorText(String(error)) }];
  }
  const chain: ErrorDetailEntry[] = [];
  const seen = new Set<unknown>();
  for (
    let current: unknown = error;
    current !== undefined && current !== null && chain.length < MAX_CHAIN;
    current = current instanceof Error ? current.cause : undefined
  ) {
    if (seen.has(current)) break;
    seen.add(current);
    chain.push(entryOf(current));
  }
  return chain;
}

// The chain's messages in one line, outermost first, bounded as one error text — the
// `session.interrupted` `reason`.
export function messageChainOf(error: unknown): string {
  return boundedErrorText(
    errorDetailOf(error)
      .map((entry) => entry.message)
      .join(' <- '),
  );
}

// The innermost message of the chain: what actually failed.
export function innermostMessageOf(error: unknown): string {
  return errorDetailOf(error).at(-1)?.message ?? '';
}

function entryOf(current: unknown): ErrorDetailEntry {
  if (!(current instanceof Error)) {
    return { name: typeof current, message: boundedErrorText(String(current)) };
  }
  const code = codeOf(current);
  const evidence = evidenceOf(current);
  return {
    name: current.name,
    message: boundedErrorText(current.message),
    ...(code !== undefined && { code }),
    ...(evidence !== undefined && { evidence }),
  };
}

function evidenceOf(error: Error): string | undefined {
  const evidence: unknown = (error as { evidence?: unknown }).evidence;
  return typeof evidence === 'string' ? failureEvidence(evidence) : undefined;
}

function codeOf(error: Error): string | undefined {
  const code: unknown = (error as { code?: unknown }).code;
  if (typeof code === 'string' && code.length > 0) return boundedErrorText(code);
  if (typeof code === 'number') return String(code);
  return undefined;
}
