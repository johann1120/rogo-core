// C4 — the on-disk trace format for record/replay of an interactive Agent SDK
// session. A trace is the exact ordered SessionEventBody stream a real session
// emitted (session.status / agent.text / tool.* / permission.* included),
// keyed by the session's correlationId, plus the non-secret open() params so a
// replay reproduces the same session shape. Deterministic regression fixtures
// for the otherwise non-deterministic live LLM.
//
// Bodies, not stamped events: the envelope (id/turnId/ts) and seq are minted
// per run by the bridge and the log, so recording them would make every replay
// differ from its fixture on fields that carry no behaviour.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type {
  AgentSessionParams,
  SessionEventBody,
} from '../../../../core/ports/AgentSessionRunner.port.js';

export interface AgentSessionTrace {
  // Schema marker so a future format change is detectable.
  version: 1;
  correlationId: string | undefined;
  // The open() params, MINUS the secret-adjacent ones (authMode is kept; no
  // credential ever lives in params — those come from process env in the
  // adapter). cwd is kept because a replay does not touch the filesystem.
  params: Pick<AgentSessionParams, 'cwd' | 'model' | 'permissionMode' | 'authMode'>;
  // Verbatim event stream, in emit order.
  events: SessionEventBody[];
  recordedAt: string;
}

// Deterministic trace filename for a session. correlationId is the canonical key
// (P1.1); fall back to the runner-assigned session id when none was threaded.
export function traceFileName(correlationId: string | undefined, sessionId: string): string {
  const key = correlationId && correlationId !== '' ? correlationId : sessionId;
  // Sanitize to a safe basename (ids are uuids / corr_<uuid>, but be defensive).
  return `${key.replaceAll(/[^A-Za-z0-9_.-]/g, '_')}.json`;
}

// dir is an operator-set env path; fileName is a sanitized id basename — neither
// is user input, so the non-literal-fs-filename checks are safe to silence.
/* eslint-disable security/detect-non-literal-fs-filename */
export function writeTrace(dir: string, fileName: string, trace: AgentSessionTrace): string {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const full = path.join(dir, fileName);
  writeFileSync(full, `${JSON.stringify(trace, null, 2)}\n`, 'utf8');
  return full;
}

export function readTrace(file: string): AgentSessionTrace {
  const raw = readFileSync(file, 'utf8');
  // Parse loosely first so the runtime validation isn't elided as "always true".
  const parsed = JSON.parse(raw) as { version?: unknown; events?: unknown };
  if (parsed.version !== 1 || !Array.isArray(parsed.events)) {
    throw new Error(`invalid agent-session trace at ${file} (bad version or events)`);
  }
  return parsed as unknown as AgentSessionTrace;
}
/* eslint-enable security/detect-non-literal-fs-filename */
