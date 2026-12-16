// C2 — differential replay through the PRODUCTION projection. The incident was
// a reducer producing the wrong UI from a correct event stream; the fold is
// pure, but nothing replayed a real event log through it. This harness folds a
// recorded `SessionEvent` stream through the imported `projectSession` (the
// exact code every session panel runs, through `useSession`) and projects a
// comparable shape, so we can:
//
//   1. self-check — assert the replayed client state matches the server's
//      /session/snapshot read model (B4). A projection/read-model divergence
//      (the class of the incident) becomes a failing assertion instead of a
//      silent wrong screen.
//   2. differential — replay two streams (a good and a bad one), and localize
//      the FIRST event index at which their projected states diverge.
//
// Stage 2's chunk 4h moved it from the old reducer (`sessionReducer.ts`, fed
// through a legacy event adapter) onto the projection: one session hook, one
// event vocabulary, and the same one the server folds.
//
// Pure + framework-free (no React, no socket, no network) so it is unit-tested
// and reused by `pnpm replay` (scripts/replay.ts).

import type { SessionEvent, SessionStatus } from '@rogo/api-schemas';

import {
  type SessionProjection as LiveProjection,
  projectSession,
} from '../components/agent-session/projection';

// The shape of the server's /session/snapshot `state` (B4's
// `projectSessionState`), the fields this harness compares. Duplicated here —
// not imported — for the same reason snapshotTypes duplicates the API types:
// the web build must not pull the api package graph in.
export interface ServerSessionState {
  status: 'unknown' | SessionStatus;
  lastTool: string | null;
  pendingPermissions: { toolUseId: string; name: string }[];
  error: string | null;
  done: boolean;
}

// A projection derivable from BOTH the client's session projection AND the
// server read model, reduced to the fields whose divergence is a real bug.
// `phase` collapses every live status into one "active" so only terminal
// disagreement (the incident class) is asserted strictly.
export interface SessionProjection {
  phase: 'active' | 'done' | 'error';
  lastTool: string | null;
  errorMessage: string | null;
  // Informational only: the client keeps a permission pending until a
  // decision is logged for it, while the server also infers resolution from a
  // following `tool.started` on the same refId. Reported by fullDiff, NOT by
  // the strict parity check.
  pendingToolUseIds: string[];
}

export function replaySession(events: readonly SessionEvent[]): LiveProjection {
  return projectSession(events);
}

function phaseOf(error: string | null, done: boolean): SessionProjection['phase'] {
  if (error !== null) return 'error';
  if (done) return 'done';
  return 'active';
}

export function projectClientState(state: LiveProjection): SessionProjection {
  const lastTool = state.items.findLast((item) => item.kind === 'tool');
  return {
    phase: phaseOf(state.errorReason, state.ended),
    lastTool: lastTool?.kind === 'tool' ? lastTool.toolName : null,
    errorMessage: state.errorReason,
    pendingToolUseIds: state.items.flatMap((item) =>
      item.kind === 'permission' && item.decision === null ? [item.refId] : [],
    ),
  };
}

export function projectServerState(state: ServerSessionState): SessionProjection {
  return {
    phase: phaseOf(state.error, state.done),
    lastTool: state.lastTool,
    errorMessage: state.error,
    pendingToolUseIds: state.pendingPermissions.map((p) => p.toolUseId),
  };
}

export function replayToProjection(events: readonly SessionEvent[]): SessionProjection {
  return projectClientState(replaySession(events));
}

// The fields that MUST agree between client and server (the incident class).
function strictDiff(a: SessionProjection, b: SessionProjection): string[] {
  const diffs: string[] = [];
  if (a.phase !== b.phase) diffs.push(`phase: ${a.phase} ≠ ${b.phase}`);
  if (a.lastTool !== b.lastTool)
    diffs.push(`lastTool: ${String(a.lastTool)} ≠ ${String(b.lastTool)}`);
  if (a.errorMessage !== b.errorMessage) {
    diffs.push(`error: ${String(a.errorMessage)} ≠ ${String(b.errorMessage)}`);
  }
  return diffs;
}

// strictDiff plus the soft pending-permission comparison (informational).
export function fullDiff(a: SessionProjection, b: SessionProjection): string[] {
  const diffs = strictDiff(a, b);
  const ap = a.pendingToolUseIds.join(',');
  const bp = b.pendingToolUseIds.join(',');
  if (ap !== bp) diffs.push(`pendingPermissions: [${ap}] ≠ [${bp}] (client retains until decided)`);
  return diffs;
}

// The parity oracle: does replaying the events through the production
// projection agree with the server's read model on the bug-class fields?
export interface ParityResult {
  ok: boolean;
  client: SessionProjection;
  server: SessionProjection;
  diffs: string[];
}

export function checkParity(
  events: readonly SessionEvent[],
  serverState: ServerSessionState,
): ParityResult {
  const client = replayToProjection(events);
  const server = projectServerState(serverState);
  const diffs = strictDiff(client, server);
  return { ok: diffs.length === 0, client, server, diffs };
}

// Differential: fold a "good" and a "bad" stream step by step and return the
// FIRST event index at which their projected states diverge (and how), or null
// if they never diverge. Localizes the breaking event. The projection is a
// fold over the whole log, so each step re-projects the prefix — quadratic,
// and fine for a recorded session.
export interface Divergence {
  index: number;
  diffs: string[];
  goodKind: string | null;
  badKind: string | null;
}

export function localizeDivergence(
  good: readonly SessionEvent[],
  bad: readonly SessionEvent[],
): Divergence | null {
  const max = Math.max(good.length, bad.length);
  for (let i = 0; i < max; i += 1) {
    const diffs = fullDiff(
      replayToProjection(good.slice(0, i + 1)),
      replayToProjection(bad.slice(0, i + 1)),
    );
    if (diffs.length > 0) {
      return {
        index: i,
        diffs,
        goodKind: good.at(i)?.kind ?? null,
        badKind: bad.at(i)?.kind ?? null,
      };
    }
  }
  return null;
}
