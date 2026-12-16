// pipeline-efficiency #6 — one record per model request, read from dsh's own
// session log.
//
// `cr:timing` saw one row per session: agent loop 0 s, no cache share, no
// first-token time. Every number the CR-3 review needed came from the session
// log instead, by hand. These logs are written in the shape dsh 0.1.2-rc.1
// really writes (taken from rig sessions): a request is a `step`, `turn` is
// the prompt it answered, and `step` restarts at 1 on every turn.

/* eslint-disable security/detect-non-literal-fs-filename -- every path is under a directory this spec just mkdtemp'd. */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createDshLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/dsh/launch-profile.js';
import {
  INTERRUPTED,
  NO_RESPONSE,
  readSessionLog,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/dsh/session-log.js';

const T0 = Date.parse('2026-09-25T17:20:00.000Z');
const at = (ms: number): string => new Date(T0 + ms).toISOString();

interface Reply {
  tools?: string[];
  usage?: Record<string, number>;
  provider?: string;
  model?: string;
  // What a gateway says answered; ollama writes none.
  responseModel?: string;
  responseId?: string;
  stopReason?: string;
  interrupted?: boolean;
}

// Rows are built in the key order dsh serialises them in — `type`, `seq`,
// `time`, `data: { turn, step, … }` — because that order is what the chunk
// rows are read by.
class SessionLog {
  private seq = 0;
  private readonly rows: unknown[] = [];

  row(type: string, ms: number, data: Record<string, unknown>): this {
    this.rows.push({ type, seq: this.seq++, time: T0 + ms, data });
    return this;
  }

  // The batched chunk rows carry `seq0` / `time0`: the first delta's.
  batch(type: string, ms: number, turn: number, step: number): this {
    this.rows.push({
      type,
      seq0: this.seq,
      time0: T0 + ms,
      data: { turn, step, index: 0, dt: [0, 1] },
    });
    this.seq += 2;
    return this;
  }

  chunk(ms: number, turn: number, step: number, chunk: Record<string, unknown>): this {
    return this.row('assistant/chunk', ms, { turn, step, chunk });
  }

  start(ms: number, turn: number, step: number): this {
    return this.row('step/start', ms, { turn, step });
  }

  end(ms: number, turn: number, step: number): this {
    return this.row('step/end', ms, { turn, step });
  }

  failed(ms: number, turn: number, step: number, code: string, message: string): this {
    return this.chunk(ms, turn, step, {
      type: 'finish',
      reason: { kind: 'error', failure: { message, code } },
    });
  }

  retry(ms: number, turn: number, step: number, code: string, message: string): this {
    return this.row('llm/retry', ms, {
      retryId: `r${String(this.seq)}`,
      turn,
      step,
      provider: 'ollama',
      retry: 1,
      maxRetries: 5,
      failure: { message, code },
    });
  }

  message(ms: number, turn: number, step: number, reply: Reply): this {
    const content = [
      { type: 'reasoning', text: 'thinking' },
      ...(reply.tools ?? []).map((name, i) => ({
        type: 'tool-call',
        id: `call_${String(i)}`,
        name,
        arguments: '{}',
      })),
    ];
    const provider = reply.provider ?? 'ollama';
    const model = reply.model ?? 'qwen3.8:27b';
    const replayState =
      reply.responseId === undefined
        ? undefined
        : {
            response: {
              kind: 'pi-ai',
              provider,
              model,
              ...(reply.responseModel !== undefined && { responseModel: reply.responseModel }),
              responseId: reply.responseId,
              stopReason: reply.stopReason ?? 'toolUse',
            },
          };
    return this.row('assistant/message', ms, {
      ...(reply.interrupted === true && { interrupted: true }),
      turn,
      step,
      message: {
        role: 'assistant',
        content,
        source: {
          kind: 'model',
          provider,
          model,
          ...(replayState !== undefined && { replayState }),
        },
      },
      ...(reply.usage !== undefined && { usage: reply.usage }),
    });
  }

  // A raw line, written verbatim — how a torn tail is spelled.
  raw(line: string): this {
    this.rows.push(line);
    return this;
  }

  lines(): string {
    return this.rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n');
  }
}

const logOf = (): SessionLog => new SessionLog();

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

// `<DATA_DIR>/harness/dsh/sessions/<project key>/<session id>/session.jsonl`.
async function written(
  sessionId: string,
  content: string,
): Promise<{ dataDir: string; file: string }> {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'rogo-dsh-requests-'));
  dirs.push(dataDir);
  const dir = path.join(
    dataDir,
    'harness',
    'dsh',
    'sessions',
    '--data-worktrees-cr-3--',
    sessionId,
  );
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'session.jsonl');
  await writeFile(file, content, 'utf8');
  return { dataDir, file };
}

// Two prompts: the run's, then a follow-up after Rogo's soft deadline
// cancelled the first mid-request.
function twoPrompts() {
  return (
    logOf()
      .row('session', 0, {})
      .row('turn/start', 0, { turn: 1 })
      // 1 — retried once after a transport failure, then answered.
      .start(10, 1, 1)
      .row('user/message', 10, { content: [{ type: 'text', text: 'go' }] })
      .chunk(1400, 1, 1, { type: 'block-start', index: 0, blockType: 'reasoning' })
      .batch('reasoning-chunks', 1450, 1, 1)
      .failed(1500, 1, 1, 'TRANSPORT', 'Stream ended without finish_reason')
      .retry(1501, 1, 1, 'TRANSPORT', 'Stream ended without finish_reason')
      .row('llm/retry-started', 1900, { turn: 1, step: 1, retry: 1 })
      .chunk(2000, 1, 1, { type: 'block-start', index: 0, blockType: 'reasoning' })
      .batch('tool-call-chunks', 2100, 1, 1)
      .message(3000, 1, 1, {
        tools: ['read', 'bash'],
        usage: { inputTokens: 4, outputTokens: 339, totalTokens: 24_673, cacheReadTokens: 24_330 },
        responseId: 'chatcmpl-753',
      })
      .row('tool/call', 3001, { turn: 1, step: 1, callId: 'call_0', name: 'read' })
      .row('tool/result', 3010, { turn: 1, step: 1, message: {} })
      .end(3020, 1, 1)
      // 2 — the batched row is written first but its first delta came later:
      // the earliest chunk is the first token, not the first line.
      .start(3030, 1, 2)
      .batch('reasoning-chunks', 3400, 1, 2)
      .chunk(3380, 1, 2, { type: 'block-start', index: 0, blockType: 'reasoning' })
      .message(4000, 1, 2, {
        tools: ['mcp__rogo_developer__report_step'],
        usage: {
          inputTokens: 373,
          outputTokens: 171,
          totalTokens: 25_219,
          cacheReadTokens: 24_675,
        },
        provider: 'openrouter',
        model: '@preset/rogo-deepseek-v4-flash',
        responseModel: 'deepseek/deepseek-v4-flash-0731',
        responseId: 'gen-1790297604-ZojowyTr3qGIEHVkCGVf',
      })
      .end(4050, 1, 2)
      // 3 — cancelled by Rogo's nudge while it streamed.
      .start(4060, 1, 3)
      .chunk(4200, 1, 3, { type: 'reasoning-delta', index: 0, text: 'Let me' })
      .message(5000, 1, 3, { interrupted: true })
      .end(5001, 1, 3)
      .row('turn/end', 5001, { turn: 1, reason: { kind: 'aborted' } })
      .row('turn/start', 5010, { turn: 2 })
      // 4 — the follow-up's first request: step numbering starts again.
      .start(5020, 2, 1)
      .batch('text-chunks', 6000, 2, 1)
      .message(6500, 2, 1, {
        usage: { inputTokens: 900, outputTokens: 60, totalTokens: 960 },
        responseId: 'chatcmpl-9',
        stopReason: 'stop',
      })
      .end(6510, 2, 1)
      // 5 — retried, and the run died inside the retry: no response, no end.
      .start(6520, 2, 2)
      .chunk(7000, 2, 2, { type: 'block-start', index: 0, blockType: 'text' })
      .retry(7100, 2, 2, 'RATE_LIMIT', '429 Too Many Requests')
      .raw(
        '{"type":"assistant/message","seq":99,"time":1790299949886,"data":{"turn":2,"step":2,"mes',
      )
  );
}

describe('the dsh session log → one record per model request', () => {
  it('reads each step as a request, numbered across the session, with the prompt it answered', async () => {
    const { file } = await written('s-two-prompts', twoPrompts().lines());

    const { requests } = await readSessionLog(file);

    expect(requests.map((r) => [r.index, r.prompt])).toEqual([
      [1, 1],
      [2, 1],
      [3, 1],
      [4, 2],
      [5, 2],
    ]);
  });

  it('records the retried request whole: its first token, retries, cache read and tools', async () => {
    const { file } = await written('s-retried', twoPrompts().lines());

    const [first] = (await readSessionLog(file)).requests;

    expect(first).toEqual({
      index: 1,
      prompt: 1,
      provider: 'ollama',
      model: 'qwen3.8:27b',
      // ollama names no answering model: the one asked for answered.
      answeredModel: null,
      responseId: 'chatcmpl-753',
      stopReason: 'toolUse',
      // dsh's `inputTokens` is the uncached share; the cache read is apart.
      uncachedInputTokens: 4,
      cachedInputTokens: 24_330,
      outputTokens: 339,
      toolCalls: ['read', 'bash'],
      retries: 1,
      startedAt: at(10),
      // The failed attempt's first chunk: the wait is the request's, retries included.
      firstTokenAt: at(1400),
      // The response's own time, not `step/end` — the tools ran in between.
      endedAt: at(3000),
      // Answered in the end: the transport failure was retried away.
      error: null,
    });
  });

  it('takes the earliest streamed chunk as the first token, whichever row carries it', async () => {
    const { file } = await written('s-first-token', twoPrompts().lines());

    const second = (await readSessionLog(file)).requests[1];

    expect(second?.firstTokenAt).toBe(at(3380));
    expect(second).toMatchObject({
      provider: 'openrouter',
      model: '@preset/rogo-deepseek-v4-flash',
      responseId: 'gen-1790297604-ZojowyTr3qGIEHVkCGVf',
      toolCalls: ['mcp__rogo_developer__report_step'],
      cachedInputTokens: 24_675,
    });
  });

  it('names the model that answered a gateway preset, and none when it is the one asked for', async () => {
    const same = logOf()
      .start(0, 1, 1)
      .message(900, 1, 1, {
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        provider: 'openrouter',
        model: 'qwen/qwen3.8-flash',
        responseModel: 'qwen/qwen3.8-flash',
        responseId: 'gen-2',
        stopReason: 'stop',
      })
      .end(901, 1, 1);
    const [preset, asked] = await Promise.all([
      written('s-preset', twoPrompts().lines()).then(
        async ({ file }) => await readSessionLog(file),
      ),
      written('s-asked', same.lines()).then(async ({ file }) => await readSessionLog(file)),
    ]);

    // The OpenRouter preset is a fallback chain; the row names who answered.
    expect(preset.requests[1]).toMatchObject({
      model: '@preset/rogo-deepseek-v4-flash',
      answeredModel: 'deepseek/deepseek-v4-flash-0731',
    });
    expect(asked.requests[0]).toMatchObject({ model: 'qwen/qwen3.8-flash', answeredModel: null });
  });

  it('marks an interrupted request, and one the run died inside', async () => {
    const { file } = await written('s-cut-off', twoPrompts().lines());

    const { requests } = await readSessionLog(file);

    expect(requests[2]).toMatchObject({
      responseId: null,
      outputTokens: 0,
      firstTokenAt: at(4200),
      endedAt: at(5000),
      error: INTERRUPTED,
    });
    // No `step/end` and a torn tail: never finished, and the retry says why.
    expect(requests[4]).toMatchObject({
      retries: 1,
      firstTokenAt: at(7000),
      endedAt: null,
      responseId: null,
      error: 'RATE_LIMIT: 429 Too Many Requests',
    });
    // A usage row with no `cacheReadTokens` read nothing from the cache.
    expect(requests[3]).toMatchObject({ cachedInputTokens: 0, stopReason: 'stop', error: null });
  });

  it('sums the usage exactly as before, and the requests foot to it', async () => {
    const { file } = await written('s-usage', twoPrompts().lines());

    const { usage, requests } = await readSessionLog(file);

    expect(usage).toEqual({
      // (4 + 24 330) + (373 + 24 675) + 900 read
      inputTokens: 50_282,
      outputTokens: 570,
      totalTokens: 50_852,
      cachedInputTokens: 49_005,
    });
    const read = requests.reduce((n, r) => n + r.uncachedInputTokens + r.cachedInputTokens, 0);
    const wrote = requests.reduce((n, r) => n + r.outputTokens, 0);
    expect([read, wrote]).toEqual([usage?.inputTokens, usage?.outputTokens]);
  });

  it('names an upstream failure from its finish chunk, ahead of the retry before it', async () => {
    const log = logOf()
      .start(0, 1, 1)
      .chunk(500, 1, 1, { type: 'block-start', index: 0, blockType: 'reasoning' })
      .failed(900, 1, 1, 'RATE_LIMIT', '429 Too Many Requests')
      .retry(901, 1, 1, 'RATE_LIMIT', '429 Too Many Requests')
      .chunk(2000, 1, 1, { type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } })
      .failed(
        2400,
        1,
        1,
        'PI_AI_ERROR',
        'Upstream error from Sail Research: invalid or incomplete DSML tool-call block',
      )
      .end(2400, 1, 1)
      .row('turn/end', 2400, { turn: 1, reason: { kind: 'error' } });
    const { file } = await written('s-upstream', log.lines());

    const { usage, requests } = await readSessionLog(file);

    expect(usage).toBeNull();
    expect(requests).toEqual([
      expect.objectContaining({
        index: 1,
        retries: 1,
        endedAt: at(2400),
        error:
          'PI_AI_ERROR: Upstream error from Sail Research: invalid or incomplete DSML tool-call block',
      }),
    ]);
  });

  it('says no response was recorded when nothing on record explains the missing one', async () => {
    const log = logOf()
      .start(0, 1, 1)
      .chunk(300, 1, 1, { type: 'reasoning-delta', index: 0, text: 'with the reason' });
    const { file } = await written('s-silent', log.lines());

    const { requests } = await readSessionLog(file);

    expect(requests).toEqual([
      expect.objectContaining({ firstTokenAt: at(300), endedAt: null, error: NO_RESPONSE }),
    ]);
  });

  it('is what the dsh launch profile reads back for the session', async () => {
    const { dataDir } = await written('s-profile', twoPrompts().lines());
    const profile = createDshLaunchProfile({ dataDir });

    const recorded = await profile.recordedSession?.({
      sessionId: 's-profile',
      cwd: '/w',
      model: 'ollama/qwen3.8:27b',
    });

    expect(recorded?.requests).toHaveLength(5);
    expect(recorded?.usage?.outputTokens).toBe(570);
  });
});
