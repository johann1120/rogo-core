import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { EVIDENCE_SUPPORT_POLICY } from '../../../src/agent-execution/core/domain/execution-budget.js';
import { ask, configureAsk } from '../../../src/models/core/ask/ask.js';
import { FakeAskLog } from '../../../src/models/core/ask/ports/__fakes__/FakeAskLog.js';
import { FakeModelCompletion } from '../../../src/models/core/ask/ports/__fakes__/FakeModelCompletion.js';
import { registerAskLog, resetAskLog } from '../../../src/models/core/ask/ports/AskLog.port.js';
import {
  type CompletionRequest,
  registerModelCompletion,
  resetModelCompletion,
} from '../../../src/models/core/ask/ports/ModelCompletion.port.js';
import type { AskQuestion } from '../../../src/models/core/ask/types.js';
import {
  registerModelUses,
  resetModelUses,
} from '../../../src/models/core/ports/ModelUses.port.js';
import { FakeModelUses } from '../../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import { readAskEvidence } from '../../_helpers/read-ask-evidence.js';

const verdict = z.object({ verdict: z.enum(['affects', 'unaffected', 'unsure']) });
const marker = 'the landed change affects the refund amount';
class ReducingCompletion extends FakeModelCompletion {
  readonly reads: Map<string, string>[] = [];
  summaryComplete = true;
  read = true;
  fail = false;
  summaryText?: string;
  onSummary?: (request: CompletionRequest) => void;
  override async complete(request: CompletionRequest) {
    const evidence = this.read ? await readAskEvidence(request) : new Map<string, string>();
    this.reads.push(evidence);
    const containsMarker = JSON.stringify([...evidence]).includes(marker);
    const summary = request.jsonSchema?.name === 'evidence_summary';
    if (summary) this.onSummary?.(request);
    const reply = summary
      ? {
          summary:
            this.summaryText ??
            (containsMarker ? marker : 'Selected facts retained; no further relation established.'),
          complete: this.summaryComplete,
        }
      : { verdict: containsMarker ? 'affects' : 'unsure' };
    this.reply(this.fail ? new Error('provider unavailable') : JSON.stringify(reply));
    return super.complete(request);
  }
}
const question = (characters = 222_377, count = 19): AskQuestion<z.infer<typeof verdict>> => ({
  purpose: 'change_impact',
  prompt: 'Assess the selected change request against the landed changes. Preserve uncertainty.',
  evidence: Array.from({ length: count }, (_, index) => ({
    name: `document:${String(index)}`,
    content: 'x'.repeat(Math.floor(characters / count)) + (index === count - 1 ? marker : ''),
    required: true,
    provenance: { snapshotIds: ['snapshot'], sourceIds: ['source'] },
  })),
  reduceEvidence: true,
  scope: { changeRequestId: 'cr-impact' },
  output: { description: 'Change impact', schema: verdict },
});
let log: FakeAskLog;
let model: ReducingCompletion;
beforeEach(() => {
  model = new ReducingCompletion(new Map([['agent', { billed: false, tools: true }]]));
  log = new FakeAskLog();
  registerModelCompletion(model);
  registerAskLog(log);
  registerModelUses(new FakeModelUses());
  configureAsk({ defaultModel: null, timeoutMs: 20_000, captureContent: false });
});
afterEach(() => {
  resetModelCompletion();
  resetAskLog();
  resetModelUses();
  vi.useRealTimers();
});

describe('bounded evidence reduction', () => {
  it.each([
    222_377, 1_189_770,
  ])('assesses %i evidence characters at unknown capacity after reading every original fragment', async (size) => {
    const q = question(size);
    const prepare = vi.spyOn(model, 'prepare');
    expect(await ask(q)).toMatchObject({ ok: true, value: { verdict: 'affects' } });
    expect(prepare).toHaveBeenCalledTimes(1);
    const sourceReads = model.reads
      .slice(0, -1)
      .flatMap((read) => {
        const content = read.get('selected_evidence');
        return content === undefined
          ? []
          : (JSON.parse(content) as { name: string; content: string }[]);
      })
      .filter((part) => part.name.startsWith('document:'));
    expect(sourceReads.map((part) => part.content).join('')).toBe(
      q.evidence?.map((part) => part.content).join(''),
    );
    expect(model.requests.length).toBeGreaterThan(1);
    expect(model.requests.length).toBeLessThanOrEqual(
      EVIDENCE_SUPPORT_POLICY.maxReductionCalls + 1,
    );
    await vi.waitFor(() => {
      expect(log.rows).toHaveLength(model.requests.length);
    });
    expect(log.rows.every((row) => row.outcome === 'ok')).toBe(true);
    expect(log.rows.at(-1)).toMatchObject({
      purpose: 'change_impact',
      executionAudit: { budget: { contextTokens: 128_000 } },
    });
    expect(log.rows.slice(0, -1).every((row) => row.purpose === 'evidence_summary')).toBe(true);
    expect(log.rows.at(-1)?.executionAudit?.coverage?.manifestIds.length).toBeGreaterThan(0);
    expect(log.rows.at(-1)?.executionAudit?.reduction?.summaryAskIds).toEqual(
      log.rows.slice(0, -1).map((row) => row.id),
    );
    expect(log.rows.at(-1)?.executionAudit?.reduction?.sourceManifestIds).toEqual(['snapshot']);
    expect(JSON.stringify(log.rows)).not.toContain(marker);
  });

  it('uses a smaller fallback capacity for every summary and final answer', async () => {
    model = new ReducingCompletion(
      new Map([
        [
          'agent',
          {
            billed: false,
            tools: true,
            capabilities: { contextWindow: 500_000 },
            limits: [0, 1].map((index) => ({
              index,
              harness: 'codex' as const,
              unit: 'tool_calls' as const,
              maxTurns: 96,
              contextWindow: index === 0 ? 500_000 : 128_000,
              source: 'test',
            })),
          },
        ],
      ]),
    );
    registerModelCompletion(model);
    expect(await ask(question())).toMatchObject({ ok: true });
    await vi.waitFor(() => {
      expect(log.rows).toHaveLength(model.requests.length);
    });
    expect(log.rows.every((row) => row.executionAudit?.budget?.contextTokens === 128_000)).toBe(
      true,
    );
  });

  it('reduces summaries again when one pass still exceeds context capacity', async () => {
    model.summaryText = marker + 'x'.repeat(1100);
    expect(await ask(question(1_189_770))).toMatchObject({
      ok: true,
      value: { verdict: 'affects' },
    });
    const summaryReads = model.reads
      .slice(0, -1)
      .map((read) => read.get('selected_evidence') ?? '');
    expect(summaryReads.some((content) => content.includes('summary:'))).toBe(true);
  });

  it('preserves multibyte evidence and surrogate pairs across fragment boundaries', async () => {
    const content = '💡你é'.repeat(20_000) + marker;
    expect(await ask({ ...question(), evidence: [{ name: 'unicode', content }] })).toMatchObject({
      ok: true,
    });
    const fragments = model.reads
      .slice(0, -1)
      .flatMap(
        (read) =>
          JSON.parse(read.get('selected_evidence') ?? '[]') as { name: string; content: string }[],
      );
    expect(
      fragments
        .filter((part) => part.name.startsWith('unicode'))
        .map((part) => part.content)
        .join(''),
    ).toBe(content);
  });

  it('respects one deadline for reduction and the final assessment', async () => {
    vi.useFakeTimers();
    model.onSummary = () => {
      vi.setSystemTime(Date.now() + 2000);
    };
    expect(await ask({ ...question(), timeoutMs: 1000 })).toMatchObject({
      ok: false,
      reason: 'timeout',
    });
    expect(model.requests).toHaveLength(1);
    expect(model.requests[0]?.jsonSchema?.name).toBe('evidence_summary');
  });

  it('keeps a fitting question as one ordinary assessment', async () => {
    expect(await ask(question(100, 1))).toMatchObject({ ok: true });
    expect(model.requests).toHaveLength(1);
    expect(model.requests[0]?.jsonSchema?.name).toBe('change_impact');
  });

  it('does not implicitly reduce an ordinary unsupported question', async () => {
    const q = question();
    delete q.reduceEvidence;
    expect(await ask(q)).toMatchObject({ ok: false, failure: 'evidence_unsupported' });
    expect(model.requests).toHaveLength(0);
  });

  it('groups small parts losslessly when their separate tool overhead exceeds capacity', async () => {
    const q = question(12_870, 5);
    expect(await ask(q)).toMatchObject({ ok: true, value: { verdict: 'affects' } });
    expect(model.requests).toHaveLength(1);
    const selected = JSON.parse(model.reads[0]?.get('selected_evidence') ?? '[]') as {
      name: string;
      content: string;
    }[];
    expect(selected).toEqual(q.evidence?.map(({ name, content }) => ({ name, content })));
  });

  it('refuses work beyond the finite reduction-call allowance before calling a model', async () => {
    expect(await ask(question(8_000_000, 1))).toMatchObject({
      ok: false,
      failure: 'evidence_unsupported',
    });
    expect(model.requests).toHaveLength(0);
  });

  it('refuses summaries made without reading their evidence', async () => {
    model.read = false;
    expect(await ask(question())).toMatchObject({ ok: false });
    expect(model.requests).toHaveLength(1);
    expect(model.requests[0]?.jsonSchema?.name).toBe('evidence_summary');
  });

  it('never converts an incomplete summary into an unaffected answer', async () => {
    model.summaryComplete = false;
    expect(await ask(question())).toMatchObject({ ok: false, failure: 'evidence_unsupported' });
    expect(model.requests.every((request) => request.jsonSchema?.name === 'evidence_summary')).toBe(
      true,
    );
  });

  it('stops immediately on a summary provider failure', async () => {
    model.fail = true;
    expect(await ask(question())).toMatchObject({ ok: false, reason: 'failed' });
    expect(model.requests).toHaveLength(1);
  });

  it('shares cancellation with all summaries and starts no final assessment after cancellation', async () => {
    const abort = new AbortController();
    model.onSummary = (request) => {
      expect(request.signal?.aborted).toBe(false);
      abort.abort(new Error('stop'));
    };
    expect(await ask({ ...question(), signal: abort.signal })).toMatchObject({ ok: false });
    expect(model.requests).toHaveLength(1);
  });

  it('refuses a nonsplittable execution limit before making a summary call', async () => {
    model = new ReducingCompletion(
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
                maxTurns: 1,
                contextWindow: 128_000,
                source: 'test',
              },
            ],
          },
        ],
      ]),
    );
    registerModelCompletion(model);
    expect(await ask(question())).toMatchObject({ ok: false, failure: 'evidence_unsupported' });
    expect(model.requests).toHaveLength(0);
  });
});
