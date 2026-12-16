// A run's harness transcript files copied into the CR store (_plans/one-cr-store.md 7.3): when the
// run ends, every file of every path the harness reported for each session of the attempt
// (`agent_sessions.transcript_files`) — Claude Code's under `$DATA_DIR/harness/claude_code/projects/…`,
// Codex's `rollout-*.jsonl`, dsh's session folder — goes into `cr_transcripts`, its bytes on
// `shared.blobs`. Nothing here names a harness's files: the harness reports them, and its declared
// capability (`sessionFiles`) says what they hold — a harness that keeps no session transcript
// (Grok: `usage.json`, its token usage only) has its files copied as `usage`.
//
// After the copy Rogo reads the store, never the harness files again; the harness keeps them, since
// an answer or a step-in resumes its session from them. A reported path that is not there is
// recorded `missing`, and a file over the cap `too_large`, so the sweep does not try it again.
//
// Copied at three moments, each idempotent (a file its session has copied is kept as it is):
//   - the run's end, in the executor (`copyAttempt`), a failure logged and never the step's;
//   - the sweep (`sweepTranscripts`), for an ended attempt whose worker died before the copy;
//   - a reader that finds no copy of an ended attempt (the run record), before it reads.
// A session still open is never copied: its files are still being written.

import type { Logger } from 'pino';

import type { RecordedAgentSession } from '../../../agent-execution/core/ports/AgentTraceRepository.port.js';
import type { HarnessTranscriptFiles } from '../../../agent-execution/core/ports/HarnessTranscriptFiles.port.js';
import type { CrTranscriptCopy, CrTranscriptKind, ICrStore } from '../ports/CrStore.port.js';

export interface TranscriptCopyDeps {
  readonly store: () => ICrStore;
  // Every session the attempt's runs recorded (`agent_sessions`), oldest first.
  readonly sessions: (activityRecordId: string) => Promise<readonly RecordedAgentSession[]>;
  // The harness's own files, read only here.
  readonly files: HarnessTranscriptFiles;
  // What a session of the harness reports as its files hold; null: nothing to copy.
  readonly kindOf: (harness: string | null) => CrTranscriptKind | null;
  readonly logger: Pick<Logger, 'info' | 'warn' | 'debug'>;
}

export interface AttemptCopied {
  // Sessions copied by this call (a session copied before is not counted).
  readonly sessions: number;
  readonly files: number;
}

// The files of one ended session, as the copy stores them.
async function sessionCopy(
  deps: TranscriptCopyDeps,
  activityRecordId: string,
  session: RecordedAgentSession,
  kind: CrTranscriptKind,
): Promise<CrTranscriptCopy[]> {
  const out: CrTranscriptCopy[] = [];
  const base = {
    activityRecordId,
    agentSessionId: session.id,
    harness: session.harness,
    kind,
  };
  for (const [pathIndex, sourcePath] of session.transcriptFiles.entries()) {
    const read = await deps.files.read(sourcePath);
    if (!read.found) {
      out.push({
        ...base,
        state: 'missing',
        sourcePath,
        relativePath: '',
        pathIndex,
        content: null,
        bytes: 0,
      });
      continue;
    }
    for (const file of read.files) {
      out.push({
        ...base,
        state: 'copied',
        sourcePath,
        relativePath: file.relative,
        pathIndex,
        content: file.content,
        bytes: file.content.byteLength,
      });
    }
    for (const file of read.tooLarge) {
      out.push({
        ...base,
        state: 'too_large',
        sourcePath,
        relativePath: file.relative,
        pathIndex,
        content: null,
        bytes: file.bytes,
      });
    }
    // A folder the harness made and left empty: nothing in it, said as a missing path would be.
    if (read.files.length === 0 && read.tooLarge.length === 0) {
      out.push({
        ...base,
        state: 'missing',
        sourcePath,
        relativePath: '',
        pathIndex,
        content: null,
        bytes: 0,
      });
    }
  }
  return out;
}

// Every ended session of the attempt that reported files and has no copy yet, copied.
export async function copyAttemptTranscripts(
  deps: TranscriptCopyDeps,
  crId: string,
  activityRecordId: string,
): Promise<AttemptCopied> {
  const store = deps.store();
  const held = await store.transcripts.list(crId, { activityRecordId });
  const copied = new Set(held.map((row) => row.agentSessionId));
  let sessions = 0;
  let files = 0;
  for (const session of await deps.sessions(activityRecordId)) {
    if (copied.has(session.id) || session.transcriptFiles.length === 0) continue;
    if (session.endedAt === null || session.endedAt === undefined) continue;
    const kind = deps.kindOf(session.harness);
    if (kind === null) continue;
    const copy = await sessionCopy(deps, activityRecordId, session, kind);
    await store.transcripts.save(crId, copy);
    sessions += 1;
    files += copy.length;
    deps.logger.info(
      {
        agentSessionId: session.id,
        harness: session.harness,
        kind,
        files: copy.length,
        bytes: copy.reduce((sum, file) => sum + (file.content?.byteLength ?? 0), 0),
        missing: copy.filter((file) => file.state === 'missing').length,
        tooLarge: copy.filter((file) => file.state === 'too_large').length,
      },
      'transcript.copied',
    );
  }
  return { sessions, files };
}

// How far back the sweep looks: a worker killed before its copy is found on the next pass; an
// older attempt is copied the first time it is read.
export const TRANSCRIPT_SWEEP_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const SWEEP_BATCH = 50;

// One pass: every ended attempt the index finds with a session not yet copied (newest first, a
// batch at most). One attempt's failure is logged and the pass goes on; the next pass retries it.
export async function sweepTranscripts(
  deps: TranscriptCopyDeps,
  now: Date,
): Promise<{ attempts: number; failed: number }> {
  const since = new Date(now.getTime() - TRANSCRIPT_SWEEP_WINDOW_MS);
  const found = await deps.store().index.untranscribed(since, SWEEP_BATCH);
  let attempts = 0;
  let failed = 0;
  for (const { crId, activityRecordId } of found) {
    try {
      const copied = await copyAttemptTranscripts(deps, crId, activityRecordId);
      if (copied.sessions > 0) attempts += 1;
    } catch (error) {
      failed += 1;
      deps.logger.warn(
        { err: error, changeRequestId: crId, activityRecordId },
        'transcript.copy_failed',
      );
    }
  }
  if (attempts > 0 || failed > 0) {
    deps.logger.info({ found: found.length, attempts, failed }, 'transcript.sweep.copied');
  } else deps.logger.debug({ found: found.length }, 'transcript.sweep.copied');
  return { attempts, failed };
}
