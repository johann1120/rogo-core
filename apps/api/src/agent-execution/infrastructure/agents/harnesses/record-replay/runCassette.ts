// H1 — the on-disk cassette format for record/replay of a headless agent RUN
// (the batch IHeadlessAgentRunner, the VCR pattern at the port). A cassette is the
// full RunResult a real run produced — finalText, per-turn capture (G1), token
// usage, cost, stopReason — keyed by a hash of the behaviour-determining inputs
// (prompt, systemPromptAppend, model, maxTurns, permissionMode, settingSources,
// additionalDirectories). Replay recomputes that key and returns the recorded
// result with no SDK and no credentials. Mirrors agentSessionTrace.ts (C4), but
// for the batch runner whose output is a value, not an event stream.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { shortDigest } from '../../../../../shared/core/domain/content-digest.js';
import type { RunParams, RunResult } from '../../../../core/ports/HeadlessAgentRunner.port.js';

export interface RunCassette {
  // Schema marker so a future format change is detectable.
  version: 1;
  // Hash of the behaviour-determining inputs — the lookup key on replay.
  key: string;
  correlationId: string | undefined;
  // The recorded run outcome (incl. G1 per-turn capture). No credential ever
  // lives in RunResult — authMode picks the env credential in the adapter.
  result: RunResult;
  recordedAt: string;
}

// Stable cassette key: a content hash of everything that determines the run's
// behaviour. Excludes authMode (a credential selector, not behaviour) and
// correlationId (varies per run). The same logical run hashes the same way.
export function cassetteKey(params: RunParams): string {
  const canonical = JSON.stringify({
    prompt: params.prompt,
    systemPromptAppend: params.systemPromptAppend ?? null,
    model: params.model,
    maxTurns: params.maxTurns ?? null,
    permissionMode: params.permissionMode ?? null,
    settingSources: params.settingSources ?? null,
    additionalDirectories: params.additionalDirectories ?? null,
    cwd: params.cwd,
  });
  return shortDigest(canonical, 32);
}

export function cassetteFileName(key: string): string {
  return `${key}.json`;
}

/* eslint-disable security/detect-non-literal-fs-filename -- dir is an operator-set env path; fileName is a sanitized hash, never user input. */
export function writeCassette(dir: string, cassette: RunCassette): string {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const full = path.join(dir, cassetteFileName(cassette.key));
  writeFileSync(full, `${JSON.stringify(cassette, null, 2)}\n`, 'utf8');
  return full;
}

// Reads the cassette whose key matches `key` from `dir`, or null if absent.
export function readCassette(dir: string, key: string): RunCassette | null {
  const full = path.join(dir, cassetteFileName(key));
  if (!existsSync(full)) return null;
  const parsed = JSON.parse(readFileSync(full, 'utf8')) as { version?: unknown; result?: unknown };
  if (parsed.version !== 1 || typeof parsed.result !== 'object' || parsed.result === null) {
    throw new Error(`invalid run cassette at ${full} (bad version or result)`);
  }
  return parsed as unknown as RunCassette;
}
/* eslint-enable security/detect-non-literal-fs-filename */
