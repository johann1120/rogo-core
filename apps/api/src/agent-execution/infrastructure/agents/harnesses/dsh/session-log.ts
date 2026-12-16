// What dsh recorded about a run, read back from its own session log after
// `session/close` has flushed it: the run's token usage, and one record per
// model request (pipeline-efficiency #6).
//
// dsh's ACP surface carries neither. `usage_update` reports context occupancy
// only (`used` / `size`, straight off its token meter) and its prompt response
// carries `stopReason` alone: `@deepseek-ai/dsh-acp` 0.1.2-rc.1 builds the
// update from the committed message's own `usage` and then keeps nothing but
// the meter's number. Nor does anything on the wire say where a request
// starts, when its first token came, or how much of it the cache served. All
// of that exists in exactly one place — the log `session-persistence-jsonl`
// writes (uncompressed, one JSONL row per committed event).
//
// The rows read, as dsh 0.1.2-rc.1 writes them:
//   `step/start` / `step/end`  `data: { turn, step }` — one model request.
//                              `turn` is the prompt (1 = the run's, 2+ its
//                              follow-ups); `step` restarts at 1 every turn.
//   `assistant/message`        the request's response: `data.message` (content
//                              blocks, `source` with provider / model / the
//                              provider's response id, stop reason and — on a
//                              gateway — the model that answered),
//                              `data.usage`, and `time` = when it ended.
//                              `data.interrupted` when the run cancelled it.
//   `llm/retry`                a transport retry inside the request, with the
//                              failure that caused it.
//   the chunk rows             `assistant/chunk` (`time`) and the batched
//                              `reasoning-chunks` / `text-chunks` /
//                              `tool-call-chunks` (`time0`): what streamed. A
//                              `finish` chunk of kind `error` names why an
//                              attempt failed — retried or not, so it is the
//                              first source of a failed request's error.

import { createReadStream } from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { absentOn } from '../../../../../shared/core/domain/absent-on.js';
import type { ModelRequest, TokenUsage } from '../../../../core/domain/agent.js';
import type { RecordedSession } from '../acp/launch-profile.js';
import { absentOrWarn, lineSkipped } from '../state-read.js';

// Said by a request that has a start, no response and no failure on record:
// the run died or was stopped while the request was out.
export const NO_RESPONSE = 'no response was recorded for this request';
// Said by a request the run cancelled while it streamed (dsh writes the
// partial message with `interrupted: true` and no usage).
export const INTERRUPTED = 'interrupted before its response completed';

// The rows that need a full parse. Everything else is skipped on its head.
const PARSED = new Set(['step/start', 'step/end', 'assistant/message', 'llm/retry']);

// `{"type":"<type>"` — the first key of every row dsh writes. Anchored, so a
// line of reasoning chunks costs a few characters to reject, not a scan.
const ROW_HEAD = /^\{"type":"([^"]+)"/;

// The head of a streamed chunk row, turn / step / time included. The chunk
// rows are the log's bulk — tens of thousands per run — and only the earliest
// per request matters, so they are read from this and never parsed. A dsh
// that serialised them differently would cost the first-token times, and
// nothing else.
const CHUNK_HEAD =
  /^\{"type":"(?:assistant\/chunk|reasoning-chunks|text-chunks|tool-call-chunks)","seq0?":\d+,"time0?":(\d+),"data":\{"turn":(\d+),"step":(\d+)/;

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function positiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

// dsh's `{ message, code }` failure as one line, `<code>: <message>` — the
// code (`PI_AI_ERROR`, `TRANSPORT`) says whose failure it was.
function failureOf(value: unknown): string | null {
  const { message, code } = record(value);
  const said = text(message);
  if (said === null) return null;
  const kind = text(code);
  return kind === null ? said : `${kind}: ${said}`;
}

// A row worth parsing, or null. `type` comes first in every row dsh writes; a
// line that does not start that way is searched for the names instead, so a
// reordered serialisation costs time, never a row. A torn final line — the
// log format's normal tail — fails the parse and is skipped.
function parsedRow(
  line: string,
): { type: string; time: unknown; data: Record<string, unknown> } | null {
  const head = ROW_HEAD.exec(line);
  const candidate =
    head === null
      ? [...PARSED].some((type) => line.includes(`"${type}"`))
      : PARSED.has(head[1] ?? '');
  if (!candidate) return null;
  let row: unknown;
  try {
    row = JSON.parse(line);
  } catch (error: unknown) {
    lineSkipped('dsh.session_log', line, error);
    return null;
  }
  const { type, time, data } = record(row);
  if (typeof type !== 'string' || !PARSED.has(type)) return null;
  return { type, time, data: record(data) };
}

// One request as the log is read. Times are epoch milliseconds until the end.
interface Draft {
  readonly index: number;
  readonly prompt: number;
  startedAt: number;
  firstTokenAt: number | null;
  stepEndedAt: number | null;
  answeredAt: number | null;
  interrupted: boolean;
  provider: string | null;
  model: string | null;
  // `replayState.response.responseModel`, as the route said it.
  responseModel: string | null;
  responseId: string | null;
  stopReason: string | null;
  uncachedInputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  readonly toolCalls: string[];
  retries: number;
  // Why the last attempt failed, from its `finish` chunk — the provider's own
  // words, and the only record of a failure the harness did not retry.
  streamFailure: string | null;
  // The failure the last `llm/retry` row gave for retrying.
  retryFailure: string | null;
}

class RequestLog {
  // Keyed `<turn>/<step>`; insertion order is the order they were sent.
  private readonly drafts = new Map<string, Draft>();

  // The request a structural row belongs to, opened on first sight. That is
  // its `step/start` in every log seen; a row that somehow came first opens
  // it at its own time, and the `step/start` then corrects it.
  open(data: Record<string, unknown>, time: number): Draft | null {
    const turn = positiveInt(data['turn']);
    const step = positiveInt(data['step']);
    if (turn === null || step === null) return null;
    const key = `${String(turn)}/${String(step)}`;
    const known = this.drafts.get(key);
    if (known !== undefined) return known;
    const draft: Draft = {
      index: this.drafts.size + 1,
      prompt: turn,
      startedAt: time,
      firstTokenAt: null,
      stepEndedAt: null,
      answeredAt: null,
      interrupted: false,
      provider: null,
      model: null,
      responseModel: null,
      responseId: null,
      stopReason: null,
      uncachedInputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      toolCalls: [],
      retries: 0,
      streamFailure: null,
      retryFailure: null,
    };
    this.drafts.set(key, draft);
    return draft;
  }

  // A streamed chunk: the earliest one per request is its first token.
  chunk(turn: string, step: string, time: number): void {
    const draft = this.drafts.get(`${turn}/${step}`);
    if (draft === undefined) return;
    if (draft.firstTokenAt === null || time < draft.firstTokenAt) draft.firstTokenAt = time;
  }

  // A `finish` chunk of kind `error` — why an attempt failed, including one
  // the harness did not retry, which leaves no `llm/retry` row to say so.
  chunkFailure(line: string, turn: string, step: string): void {
    const draft = this.drafts.get(`${turn}/${step}`);
    if (draft === undefined) return;
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch (error: unknown) {
      lineSkipped('dsh.session_log', line, error);
      return;
    }
    const reason = record(record(record(record(row)['data'])['chunk'])['reason']);
    if (reason['kind'] !== 'error') return;
    draft.streamFailure = failureOf(reason['failure']) ?? draft.streamFailure;
  }

  requests(): ModelRequest[] {
    return [...this.drafts.values()].map((draft) => {
      const answered = draft.answeredAt !== null;
      const endedAt = draft.answeredAt ?? draft.stepEndedAt;
      let error: string | null = null;
      if (draft.interrupted) error = INTERRUPTED;
      else if (!answered) error = draft.streamFailure ?? draft.retryFailure ?? NO_RESPONSE;
      return {
        index: draft.index,
        prompt: draft.prompt,
        provider: draft.provider,
        model: draft.model,
        // Only when it says something `model` does not: the same rule as
        // `agent_sessions.answered_model`.
        answeredModel:
          draft.responseModel !== null && draft.responseModel !== draft.model
            ? draft.responseModel
            : null,
        responseId: draft.responseId,
        stopReason: draft.stopReason,
        uncachedInputTokens: draft.uncachedInputTokens,
        cachedInputTokens: draft.cachedInputTokens,
        outputTokens: draft.outputTokens,
        toolCalls: draft.toolCalls,
        retries: draft.retries,
        startedAt: new Date(draft.startedAt).toISOString(),
        firstTokenAt:
          draft.firstTokenAt === null ? null : new Date(draft.firstTokenAt).toISOString(),
        endedAt: endedAt === null ? null : new Date(endedAt).toISOString(),
        error,
      };
    });
  }
}

// The run's usage, summed across every `assistant/message` row.
//
// Only that row type is summed, deliberately: a row type that starts carrying
// the same usage under another name would double-count, and a wrong number is
// worse than a missing one. If dsh renames the row, this reads nothing and the
// caller keeps the folded `usage_update`, exactly as before.
class UsageSum {
  private rows = 0;
  private inputTokens = 0;
  private outputTokens = 0;
  private totalTokens = 0;
  private cachedInputTokens = 0;

  add(usage: Record<string, unknown>): void {
    this.rows += 1;
    // Rogo's `inputTokens` is every token the model READ, cache hits
    // included; dsh reports the uncached share and the cache read apart.
    const cached = count(usage['cacheReadTokens']);
    const read = count(usage['inputTokens']) + cached;
    const written = count(usage['outputTokens']);
    this.inputTokens += read;
    this.outputTokens += written;
    this.cachedInputTokens += cached;
    this.totalTokens += count(usage['totalTokens']) || read + written;
  }

  total(): TokenUsage | null {
    if (this.rows === 0) return null;
    return {
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      totalTokens: this.totalTokens,
      ...(this.cachedInputTokens > 0 && { cachedInputTokens: this.cachedInputTokens }),
    };
  }
}

function answer(draft: Draft, data: Record<string, unknown>, time: number): void {
  draft.answeredAt = time;
  if (data['interrupted'] === true) draft.interrupted = true;
  const message = record(data['message']);
  const source = record(message['source']);
  const response = record(record(source['replayState'])['response']);
  draft.provider = text(source['provider']) ?? draft.provider;
  draft.model = text(source['model']) ?? draft.model;
  draft.responseModel = text(response['responseModel']) ?? draft.responseModel;
  draft.responseId = text(response['responseId']) ?? draft.responseId;
  draft.stopReason = text(response['stopReason']) ?? draft.stopReason;
  const usage = record(data['usage']);
  draft.uncachedInputTokens += count(usage['inputTokens']);
  draft.cachedInputTokens += count(usage['cacheReadTokens']);
  draft.outputTokens += count(usage['outputTokens']);
  const content: unknown = message['content'];
  if (!Array.isArray(content)) return;
  for (const block of content as unknown[]) {
    const { type, name } = record(block);
    const called = text(name);
    if (type === 'tool-call' && called !== null) draft.toolCalls.push(called);
  }
}

// One line of the log into the usage sum and the requests.
class SessionReader {
  private readonly usage = new UsageSum();
  private readonly log = new RequestLog();

  read(line: string): void {
    const chunk = CHUNK_HEAD.exec(line);
    if (chunk === null) {
      this.row(parsedRow(line));
      return;
    }
    const [, time = '', turn = '', step = ''] = chunk;
    this.log.chunk(turn, step, Number(time));
    if (line.includes('"type":"finish"') && line.includes('"kind":"error"')) {
      this.log.chunkFailure(line, turn, step);
    }
  }

  result(): RecordedSession {
    return { usage: this.usage.total(), requests: this.log.requests() };
  }

  private row(row: ReturnType<typeof parsedRow>): void {
    if (row === null) return;
    const usage = row.data['usage'];
    if (row.type === 'assistant/message' && typeof usage === 'object' && usage !== null) {
      this.usage.add(record(usage));
    }
    if (typeof row.time !== 'number' || !Number.isFinite(row.time)) return;
    const draft = this.log.open(row.data, row.time);
    if (draft === null) return;
    switch (row.type) {
      case 'step/start': {
        draft.startedAt = row.time;
        break;
      }
      case 'step/end': {
        draft.stepEndedAt = row.time;
        break;
      }
      case 'assistant/message': {
        answer(draft, row.data, row.time);
        break;
      }
      default: {
        // `llm/retry`: another attempt at the same request.
        draft.retries += 1;
        draft.retryFailure = failureOf(row.data['failure']) ?? draft.retryFailure;
      }
    }
  }
}

// One streamed pass over the log: a run that burned its budget leaves tens of
// megabytes of reasoning chunks, and a few hundred lines matter.
export async function readSessionLog(file: string): Promise<RecordedSession> {
  const reader = new SessionReader();
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- resolved under the configured session root.
  const stream = createReadStream(file, { encoding: 'utf8' });
  const lines = createInterface({ input: stream, crlfDelay: Number.POSITIVE_INFINITY });
  try {
    for await (const line of lines) reader.read(line);
  } finally {
    lines.close();
    stream.destroy();
  }
  return reader.result();
}

// The session directory is `<root>/<project key>/<session id>/`. The project
// key is dsh's own lossy, truncating encoding of the cwd; the session id it
// stores verbatim. Looking the run up by its id keeps that encoding dsh's
// business instead of a copy of it here that can drift.
//
// A root or a log that is not there is no log (null). Any other failure — a permission, no file
// handles left — is said at warn and is no log either (run-logging 3.4); `findSessionLog` throws
// it instead, for the live budget, which must not read an unreadable log as no spend (3.5).
export async function sessionLogPath(root: string, sessionId: string): Promise<string | null> {
  return await findSessionLog(root, sessionId).catch(
    absentOrWarn(null, { reader: 'dsh.session_log', path: root }),
  );
}

export async function findSessionLog(root: string, sessionId: string): Promise<string | null> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the configured session root.
  const projects = await readdir(root, { withFileTypes: true }).catch((error: unknown) => {
    absentOn(error);
    return [];
  });
  for (const project of projects) {
    if (!project.isDirectory()) continue;
    const file = path.join(root, project.name, sessionId, 'session.jsonl');
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- under that same root.
    const handle = await open(file, 'r').catch((error: unknown) => {
      absentOn(error, ['ENOENT', 'ENOTDIR']);
    });
    if (handle !== undefined) {
      await handle.close();
      return file;
    }
  }
  return null;
}
