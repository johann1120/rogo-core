// An attempt's session transcript, read while it runs (_plans/cr-live-session-transcript-tool.md,
// phases 1-2): the attempt's hosted session row — the anchor the session driver writes while the
// run is live (harness, cwd, the provider's session id) — then the harness's own runner reads the
// file. Nothing here knows a harness's format; a harness whose runner has no `readTranscript`
// keeps none Rogo reads. A finished attempt whose hosted row a later drive took over falls back to
// the session its run recorded at its end (`agent_sessions`: harness, session id, transcript
// files; 1.2). The service the `cr_transcript` tool calls.
//
// The harness files sit behind the CR store (_plans/one-cr-store.md 7.3): a running attempt's live
// hosted session is read from the harness as before; an ended one is read from the store's copy of
// the files its run reported, taken when the run ended, and from the harness's own files only while
// no copy is there yet. A copy of usage only (a harness that keeps no session transcript) is
// `harness_keeps_none`.

import { harnessIdSchema } from '@rogo/api-schemas';
import { getCrStore } from '../../../change-requests/core/ports/CrStore.port.js';
import { getLogger } from '../../../logger.js';
import { KEEPS_NO_TRANSCRIPT, type SessionTranscriptEntry } from '../domain/session-transcript.js';
import { getAgentTraceRepository } from '../ports/AgentTraceRepository.port.js';
import {
  type CopiedTranscriptFile,
  getHeadlessRunner,
  type IHeadlessAgentRunner,
} from '../ports/HeadlessAgentRunner.port.js';
import { findHostedSessionStore, type HostedSessionRow } from '../ports/HostedSessionStore.port.js';

export type AttemptTranscriptUnreadable = 'no_session' | 'harness_keeps_none' | 'not_found';

export interface AttemptTranscript {
  // From the session row; null when there is none.
  readonly harness: string | null;
  readonly sessionId: string | null;
  readonly entries: readonly SessionTranscriptEntry[];
  // Null when the transcript was read.
  readonly unreadable: AttemptTranscriptUnreadable | null;
}

// The hosted session row anchored on the attempt: the last drive's record is the anchor's.
async function sessionRowOf(
  changeRequestId: string,
  activityRecordId: string,
): Promise<HostedSessionRow | null> {
  const store = findHostedSessionStore();
  if (store === undefined) return null;
  for (const key of await store.keysOfChangeRequest(changeRequestId)) {
    const row = await store.get(key);
    if (row?.activityRecordId === activityRecordId) return row;
  }
  return null;
}

function runnerOf(harness: string | null): IHeadlessAgentRunner | null {
  const id = harnessIdSchema.safeParse(harness);
  if (!id.success) return null;
  try {
    return getHeadlessRunner(id.data);
  } catch (error: unknown) {
    getLogger().debug({ err: error, runnerHarness: id.data }, 'transcript.runner_unregistered');
    return null;
  }
}

// Where the attempt's session is: its live hosted row, else what its run recorded.
interface SessionOf {
  readonly harness: string | null;
  readonly sessionId: string | null;
  readonly cwd: string;
  readonly files: readonly string[];
  // The recorded session's row (`agent_sessions.id`), whose copy the store keeps; absent for a
  // live hosted row.
  readonly recordedId?: string;
  // The store's copy of its files (7.3): read in place of the harness's.
  readonly copied?: readonly CopiedTranscriptFile[];
  // The copy holds only token usage: the harness keeps no session transcript.
  readonly usageOnly?: boolean;
}

async function sessionOf(
  changeRequestId: string,
  activityRecordId: string,
): Promise<SessionOf | null> {
  const row = await sessionRowOf(changeRequestId, activityRecordId);
  const live: SessionOf | null =
    row === null
      ? null
      : {
          harness: row.tuple.harness,
          sessionId: row.providerSessionId,
          cwd: row.tuple.cwd ?? '',
          files: [],
        };
  if (live?.sessionId != null) return live;
  // An ended row keeps its attempt but no longer the provider's id: the run recorded it.
  const recorded = await getAgentTraceRepository().latestSessionOfActivity(activityRecordId);
  if (recorded === null) return live;
  return {
    harness: recorded.harness,
    sessionId: recorded.providerSessionId,
    cwd: '',
    files: recorded.transcriptFiles,
    recordedId: recorded.id,
  };
}

// The recorded session as the store answers it: its copy's files, when the run's end copied them.
async function withStoreCopy(
  changeRequestId: string,
  session: SessionOf | null,
): Promise<SessionOf | null> {
  if (session?.recordedId === undefined) return session;
  const store = getCrStore();
  const rows = await store.transcripts.list(changeRequestId, {
    agentSessionId: session.recordedId,
  });
  if (rows.length === 0) return session;
  if (rows.every((row) => row.kind === 'usage')) return { ...session, usageOnly: true };
  const copied: CopiedTranscriptFile[] = [];
  for (const row of rows) {
    if (row.kind !== 'transcript' || row.state !== 'copied' || row.digest === null) continue;
    const content = await store.transcripts.content(changeRequestId, row.digest);
    if (content !== null) copied.push({ relative: row.relativePath, content });
  }
  return { ...session, copied };
}

export async function readAttemptTranscript(
  changeRequestId: string,
  activityRecordId: string,
): Promise<AttemptTranscript> {
  return readSessionTranscript(
    await withStoreCopy(changeRequestId, await sessionOf(changeRequestId, activityRecordId)),
  );
}

// A feature's hosted session's transcript, by its session key (an intake's `cr-intake:<id>`,
// _plans/intake-reruns-and-ask-about-intake.md, 5.1): the row the host keeps while it is open
// names its harness, its cwd and the provider's id. No row, or one with no provider id yet, is
// `no_session`.
export async function readHostedSessionTranscript(key: string): Promise<AttemptTranscript> {
  const row = (await findHostedSessionStore()?.get(key)) ?? null;
  return readSessionTranscript(
    row?.providerSessionId == null
      ? null
      : {
          harness: row.tuple.harness,
          sessionId: row.providerSessionId,
          cwd: row.tuple.cwd ?? '',
          files: [],
        },
  );
}

// The lower-level read both share: the session's harness runner reads its own file.
async function readSessionTranscript(session: SessionOf | null): Promise<AttemptTranscript> {
  if (session === null) {
    return { harness: null, sessionId: null, entries: [], unreadable: 'no_session' };
  }
  const { harness, sessionId } = session;
  const unread = (unreadable: AttemptTranscriptUnreadable): AttemptTranscript => ({
    harness,
    sessionId,
    entries: [],
    unreadable,
  });
  if (session.usageOnly === true) return unread('harness_keeps_none');
  const runner = runnerOf(harness);
  if (runner?.readTranscript === undefined) return unread('harness_keeps_none');
  const parsed = harnessIdSchema.parse(harness);
  const entries = await runner.readTranscript({
    sessionId: sessionId ?? '',
    cwd: session.cwd,
    harness: parsed,
    ...(session.copied === undefined
      ? session.files.length > 0 && { files: session.files }
      : { copied: session.copied }),
  });
  if (entries === KEEPS_NO_TRANSCRIPT) return unread('harness_keeps_none');
  if (entries === null) return unread('not_found');
  return { harness, sessionId, entries, unreadable: null };
}
