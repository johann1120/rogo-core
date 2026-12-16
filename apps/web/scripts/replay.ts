// C2 — `pnpm replay` CLI. Folds a recorded session event stream through the
// PRODUCTION session projection (`projectSession`) and either self-checks it
// against the server read model or diffs two streams to localize the breaking
// event. Host-run dev tool — reads only ROGO_API_URL, never the web app
// config.
//
//   pnpm replay self <crId> <ticketId>      # parity vs /session/snapshot
//   pnpm replay diff <goodEvents.json> <badEvents.json>

import { readFileSync } from 'node:fs';

import type { SessionEvent } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';

import {
  checkParity,
  localizeDivergence,
  type ServerSessionState,
} from '../src/agent-execution/lib/sessionReplay';

const API = process.env['ROGO_API_URL'] ?? 'http://localhost:4500';

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${API}${path}`);
  if (!res.ok) throw new Error(`GET ${path} → ${String(res.status)} ${res.statusText}`);
  return (await res.json()) as T;
}

async function self(crId: string, ticketId: string): Promise<void> {
  const base = `/api/change-requests/${crId}/tickets/${ticketId}/session`;
  const eventsBody = await getJson<{ data: { events: SessionEvent[] } }>(`${base}/events`);
  const snapshotBody = await getJson<{ data: { state: ServerSessionState } }>(`${base}/snapshot`);
  const events = eventsBody.data.events;
  const serverState = snapshotBody.data.state;

  const result = checkParity(events, serverState);
  console.log(`replay self ${ticketId} — ${String(events.length)} events`);
  console.log(`  client: ${JSON.stringify(result.client)}`);
  console.log(`  server: ${JSON.stringify(result.server)}`);
  if (result.ok) {
    console.log('  PARITY OK — client replay matches the server read model');
  } else {
    console.error(`  DIVERGENCE:\n    ${result.diffs.join('\n    ')}`);
    process.exit(1);
  }
}

function loadEvents(file: string): SessionEvent[] {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- operator-supplied path.
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
  if (Array.isArray(parsed)) return parsed as SessionEvent[];
  // Accept a /session/events response body too.
  const data = (parsed as { data?: { events?: SessionEvent[] } }).data;
  if (data?.events) return data.events;
  throw new Error(`${file}: expected a SessionEvent[] or a /session/events body`);
}

function diff(goodFile: string, badFile: string): void {
  const d = localizeDivergence(loadEvents(goodFile), loadEvents(badFile));
  if (d === null) {
    console.log('replay diff — streams never diverge on the bug-class fields');
    return;
  }
  console.log(`replay diff — first divergence at event index ${String(d.index)}`);
  console.log(`  good event kind: ${String(d.goodKind)}  |  bad event kind: ${String(d.badKind)}`);
  console.log(`  diffs:\n    ${d.diffs.join('\n    ')}`);
  process.exit(1);
}

// No top-level await: tsx runs this package as CommonJS, where one does not
// compile ("Top-level await is currently not supported with the cjs output
// format"), and `pnpm replay` failed before it read a single event.
async function main(): Promise<void> {
  const [mode, a, b] = process.argv.slice(2);
  if (mode === 'self' && a && b) {
    await self(a, b);
  } else if (mode === 'diff' && a && b) {
    diff(a, b);
  } else {
    console.error('usage: replay self <crId> <ticketId>  |  replay diff <good.json> <bad.json>');
    process.exit(1);
  }
}

// eslint-disable-next-line unicorn/prefer-top-level-await -- CommonJS under tsx, see main() above
main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exit(1);
});
