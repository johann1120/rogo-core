import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { SessionToolContext } from '../../../src/agent-execution/core/ports/session-tools.js';
import { getLogger } from '../../../src/logger.js';
import { ask, configureAsk } from '../../../src/models/core/ask/ask.js';
import { prepareQuestionEvidence } from '../../../src/models/core/ask/evidence-execution.js';
import { FakeAskLog } from '../../../src/models/core/ask/ports/__fakes__/FakeAskLog.js';
import { FakeModelCompletion } from '../../../src/models/core/ask/ports/__fakes__/FakeModelCompletion.js';
import { registerAskLog, resetAskLog } from '../../../src/models/core/ask/ports/AskLog.port.js';
import {
  type CompletionRequest,
  registerModelCompletion,
  resetModelCompletion,
} from '../../../src/models/core/ask/ports/ModelCompletion.port.js';
import type { AskQuestion } from '../../../src/models/core/ask/types.js';

const context = {
  callId: 'read',
  emitEvent: vi.fn(),
  awaitOwnerAnswer: () => Promise.reject(new Error('no owner')),
} satisfies SessionToolContext;
const question = (content = 'private evidence'): AskQuestion<{ degree: number }> => ({
  purpose: 'evidence_summary',
  model: 'agent/ask',
  prompt: 'Read the evidence and score it.',
  evidence: [{ name: 'design', content }],
  output: { description: 'A degree', schema: z.object({ degree: z.number() }) },
  scope: {},
});
async function readAll(request: CompletionRequest): Promise<string> {
  const tool = request.sessionTools?.tools.find((tool) => tool.name === 'evidence_read');
  if (tool === undefined) throw new Error('No evidence_read tool');
  let offset: number | null = 0;
  let result = '';
  while (offset !== null) {
    const page = (await tool.handler({ name: 'design', offset }, context)) as {
      content: string;
      nextOffset: number | null;
    };
    result += page.content;
    offset = page.nextOffset;
  }
  return result;
}
function completionAt(contextWindow: number): FakeModelCompletion {
  return new FakeModelCompletion(
    new Map([['agent', { billed: false, tools: true, capabilities: { contextWindow } }]]),
  );
}
describe('Ask evidence', () => {
  let model: FakeModelCompletion;
  let log: FakeAskLog;
  beforeEach(() => {
    model = new FakeModelCompletion(
      new Map([
        ['agent', { billed: false, tools: true, capabilities: { contextWindow: 2_000_000 } }],
        ['provider', { billed: true }],
      ]),
    );
    log = new FakeAskLog();
    registerModelCompletion(model);
    registerAskLog(log);
    configureAsk({ defaultModel: null, timeoutMs: 20_000, captureContent: false });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetModelCompletion();
    resetAskLog();
  });
  it('serves whole evidence through the kept tool reference without putting it in messages', async () => {
    const content = 'Evidence:'.repeat(140_000);
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    model.reply(async (request) => {
      expect(await readAll(request)).toBe(content);
      expect(JSON.stringify(request.messages)).not.toContain('Evidence:');
      expect(request.maxTurns).toBeGreaterThanOrEqual(40);
      return '{"degree":3}';
    });
    expect(await ask(question(content))).toMatchObject({ ok: true, value: { degree: 3 } });
    expect(model.requests[0]?.sessionTools?.serverName).toBe('rogo_ask_evidence');
    expect(timeout.mock.calls[0]?.[0]).toBeGreaterThan(20_000);
  });
  it('rejects an evidence-less judgement before calling a provider route', async () => {
    const warn = vi.spyOn(getLogger(), 'warn');
    expect(await ask({ ...question(), model: 'provider/m' })).toMatchObject({
      ok: false,
      reason: 'failed',
    });
    expect(model.requests).toHaveLength(0);
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ failure: 'evidence_unservable' }),
        'ask.failed',
      );
    });
  });
  it('rejects a valid answer when required evidence has unread pages', async () => {
    model.reply('{"degree":3}');
    expect(await ask(question())).toMatchObject({ ok: false, reason: 'invalid' });
    expect(model.requests).toHaveLength(1);
  });
  it('shares the read log and deadline with the one shape-only repair', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    let first: CompletionRequest | undefined;
    model.reply(
      async (request) => {
        first = request;
        await readAll(request);
        return '{"degree":"bad"}';
      },
      (request) => {
        expect(request.sessionTools).toBe(first?.sessionTools);
        expect(request.signal).toBe(first?.signal);
        expect(request.messages.at(-1)?.content).toContain('Fix the shape');
        return Promise.resolve('{"degree":4}');
      },
    );
    expect(await ask(question())).toMatchObject({ ok: true, value: { degree: 4 } });
    expect(timeout).toHaveBeenCalledTimes(1);
  });
  it('keeps explicit caller deadlines and does not reread evidence on a shape repair', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    model.reply(async (request) => {
      await readAll(request);
      return 'bad';
    }, '{"degree":2}');
    expect(await ask({ ...question(), timeoutMs: 1234 })).toMatchObject({ ok: true });
    expect(timeout).toHaveBeenCalledWith(1234);
  });
  it('records calls and unique part names across a failed read and the shape repair, without bodies', async () => {
    model.reply(
      async (request) => {
        const read = request.sessionTools?.tools.find((tool) => tool.name === 'evidence_read');
        await expect(read?.handler({ name: 'unknown' }, context)).rejects.toThrow('Unknown');
        await readAll(request);
        return 'invalid';
      },
      async (request) => {
        await expect(readAll(request)).rejects.toThrow(/only repair the original answer shape/);
        return '{"degree":3}';
      },
    );
    expect(await ask(question())).toMatchObject({ ok: true });
    await vi.waitFor(() => {
      expect(log.rows[0]).toMatchObject({
        outcome: 'ok',
        toolCalls: 3,
        partsRead: ['design'],
        repairs: 1,
      });
    });
    expect(JSON.stringify(log.rows[0])).not.toContain('private evidence');
  });
  it('records evidence read before the runner fails', async () => {
    model.reply(async (request) => {
      await readAll(request);
      throw new Error('transport failed');
    });
    expect(await ask(question())).toMatchObject({ ok: false, reason: 'failed' });
    await vi.waitFor(() => {
      expect(log.rows[0]).toMatchObject({ outcome: 'failed', toolCalls: 1, partsRead: ['design'] });
    });
  });
  it('distinguishes a no-evidence question from an unservable evidence question', async () => {
    model.reply('{"degree":2}');
    const plain = { ...question() };
    delete plain.evidence;
    expect(await ask(plain)).toMatchObject({ ok: true });
    expect(await ask({ ...question(), model: 'provider/m' })).toMatchObject({ ok: false });
    await vi.waitFor(() => {
      expect(log.rows).toHaveLength(2);
      expect(log.rows[0]).toMatchObject({ toolCalls: null, partsRead: null });
      expect(log.rows[1]).toMatchObject({ toolCalls: 0, partsRead: [] });
    });
  });
  it('rejects oversized unknown-capacity evidence before a model call and records the refusal', async () => {
    model = new FakeModelCompletion(new Map([['agent', { billed: false, tools: true }]]));
    registerModelCompletion(model);
    const content = 'selected body '.repeat(100_000);
    expect(await ask(question(content))).toMatchObject({
      ok: false,
      failure: 'evidence_unsupported',
    });
    expect(model.requests).toEqual([]);
    await vi.waitFor(() => {
      expect(log.rows[0]?.executionAudit).toMatchObject({ budget: null, failure: 'context_limit' });
    });
    expect(JSON.stringify(log.rows[0]?.executionAudit)).not.toContain('selected body');
  });

  it('succeeds just inside the declared context envelope and refuses just outside without a call', async () => {
    const q = question('x'.repeat(10_000));
    const execution = await model.prepare({ route: 'agent', model: 'ask' });
    if (execution === null) throw new Error('Missing test execution');
    const initial = prepareQuestionEvidence(q, execution, vi.fn());
    if (!initial.ok || initial.prepared === undefined) throw new Error('Missing baseline budget');
    const capacity = Math.ceil(initial.prepared.budget.requiredInputBytes / 0.8);
    model = completionAt(capacity);
    registerModelCompletion(model);
    model.reply(async (request) => {
      await readAll(request);
      return '{"degree":2}';
    });
    expect(await ask(q)).toMatchObject({ ok: true });
    model = completionAt(capacity - 2);
    registerModelCompletion(model);
    expect(await ask(q)).toMatchObject({ ok: false, failure: 'evidence_unsupported' });
    expect(model.requests).toEqual([]);
  });

  it('refuses a low operator cap and refuses shape repair before required coverage exists', async () => {
    const low = new FakeModelCompletion(
      new Map([
        [
          'agent',
          {
            billed: false,
            tools: true,
            limits: [
              {
                index: 0,
                harness: 'codex',
                unit: 'tool_calls',
                maxTurns: 2,
                contextWindow: 1_000_000,
                source: 'operator',
              },
            ],
          },
        ],
      ]),
    );
    registerModelCompletion(low);
    expect(await ask(question())).toMatchObject({ ok: false, failure: 'evidence_unsupported' });
    expect(low.requests).toEqual([]);
    registerModelCompletion(model);
    model.reply('bad', '{"degree":3}');
    expect(await ask(question())).toMatchObject({ ok: false, reason: 'invalid' });
    expect(model.requests).toHaveLength(1);
  });

  it('never accepts a reply after the evidence meter aborted, even with complete required reads', async () => {
    model.reply(async (request) => {
      await readAll(request);
      const index = request.sessionTools?.tools.find((tool) => tool.name === 'evidence_index');
      if (index === undefined) throw new Error('Missing index');
      for (;;) {
        try {
          await index.handler({}, context);
        } catch {
          break;
        }
      }
      return '{"degree":3}';
    });
    expect(await ask(question())).toMatchObject({ ok: false, failure: 'evidence_budget' });
  });

  it('gives each fresh substantive attempt its own coverage and keeps the aggregate audit', async () => {
    model.reply(async (request) => {
      await readAll(request);
      request.onExecutionRestart?.();
      return '{"degree":3}';
    });
    expect(await ask(question())).toMatchObject({ ok: false, reason: 'invalid' });
    await vi.waitFor(() => {
      expect(log.rows[0]?.executionAudit?.coverage).toMatchObject({
        requiredParts: 1,
        completedParts: 0,
      });
    });
    model.reply(async (request) => {
      await readAll(request);
      return '{"degree":2}';
    }, '{"degree":2}');
    expect(await ask(question())).toMatchObject({ ok: true });
    expect(await ask(question())).toMatchObject({ ok: false, reason: 'invalid' });
  });

  it('records the same effective limits it sends and bounds a route lookup that ignores cancellation', async () => {
    model.reply(async (request) => {
      expect(request.messages[2]?.content).toContain(`${String(request.maxTurns)} tool_calls`);
      expect(request.executionBudget?.links[0]?.substantiveLimit).toBe(request.maxTurns);
      await readAll(request);
      return '{"degree":3}';
    });
    const q = {
      ...question(),
      evidence: [
        {
          name: 'design',
          content: 'body',
          provenance: { snapshotIds: ['manifest'], sourceIds: ['source'] },
        },
      ],
    };
    expect(await ask(q)).toMatchObject({ ok: true });
    await vi.waitFor(() => {
      expect(log.rows[0]?.executionAudit).toMatchObject({
        policy: 'evidence-support-v1',
        budget: { unit: 'tool_calls' },
        coverage: { requiredParts: 1, completedParts: 1, manifestIds: ['manifest'] },
        failure: null,
      });
    });
    vi.spyOn(model, 'prepare').mockImplementationOnce(
      () =>
        new Promise(() => {
          /* The resolver deliberately ignores cancellation. */
        }),
    );
    expect(await ask({ ...question(), timeoutMs: 10 })).toMatchObject({
      ok: false,
      reason: 'timeout',
    });
  });
  it('rejects a reply after the wall-clock deadline even before a timer callback can run', async () => {
    const started = Date.now();
    model.reply(async (request) => {
      await readAll(request);
      vi.spyOn(Date, 'now').mockReturnValue(started + 10_000);
      return '{"degree":3}';
    });
    expect(await ask({ ...question(), timeoutMs: 1000 })).toMatchObject({
      ok: false,
      reason: 'timeout',
    });
  });
  it('refuses an oversized model reply before validation or repair, even when its degree is valid', async () => {
    model.reply(async (request) => {
      await readAll(request);
      return JSON.stringify({ degree: 3, padding: 'x'.repeat(20_000) });
    });
    expect(await ask(question())).toMatchObject({ ok: false, failure: 'evidence_unsupported' });
    expect(model.requests).toHaveLength(1);
    await vi.waitFor(() => {
      expect(log.rows[0]?.executionAudit?.failure).toBe('evidence_unsupported');
    });
  });
});
