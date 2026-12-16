// A purpose's frozen corpus put to the real decision model (_plans/jev/jev-pilots-implementation.md
// 3.3): every case in both option orders, measured per question beside today's rule
// (`core/decide/eval.ts`). On demand, never in `pnpm check`; it needs the model's route on this box
// (its provider's URL and key: OpenRouter's off production).
// Run where the api runs — normally the api container, through the root script:
//
//   pnpm decide:eval park_triage
//   pnpm decide:eval -- park_triage --model openrouter/typesafe/jev-1.13 --corpus /tmp/corpus.jsonl
//
// The model is the purpose's model use, or `--model`'s entry. The corpus is
// `test/fixtures/decide/<purpose>/corpus.jsonl` unless `--corpus` names one; a corpus for another
// question version than the purpose asks is refused. The model is asked through its port directly,
// so no decision row is written: an evaluation is not traffic. Exits 0 when every call answered,
// 1 otherwise, 2 on a usage error.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { scrubSecretsInString } from '../src/agent-execution/core/domain/agent-trace-redaction.js';
import {
  type EvalAsk,
  formatEval,
  parseCorpus,
  runEval,
  summariseEval,
} from '../src/change-requests/core/decide/eval.js';
import { getDecisionModel } from '../src/change-requests/core/decide/ports/DecisionModel.port.js';
import {
  type DecidePurposeName,
  decidePurpose,
  decideUseId,
  isDecidePurposeName,
} from '../src/change-requests/core/decide/purposes.js';
import type { ModelEntryRecord } from '../src/models/core/domain/providers/provider.js';
import { getModelUses } from '../src/models/core/ports/ModelUses.port.js';
import { getProviderRegistry } from '../src/models/core/ports/ProviderRegistry.port.js';

const USAGE =
  'usage: pnpm decide:eval -- <purpose> [--model <provider>/<served name>] [--corpus <file>]';

export class UsageError extends Error {
  constructor(message: string) {
    super(`${message}\n${USAGE}`);
    this.name = 'UsageError';
  }
}

export interface DecideEvalArgs {
  readonly purpose: DecidePurposeName;
  readonly model: string | null;
  readonly corpus: string | null;
}

export function parseDecideEvalArgs(argv: readonly string[]): DecideEvalArgs {
  const args = argv[0] === '--' ? argv.slice(1) : [...argv];
  let values: { model?: string | undefined; corpus?: string | undefined };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args,
      options: { model: { type: 'string' }, corpus: { type: 'string' } },
      allowPositionals: true,
      strict: true,
    }));
  } catch (error) {
    throw new UsageError(errorMessage(error));
  }
  const [purpose, ...rest] = positionals;
  if (purpose === undefined || !isDecidePurposeName(purpose)) {
    throw new UsageError(
      'name a purpose: park_triage, gate_comment_addressed, tool_call_guard or provider_error_text.',
    );
  }
  if (rest.length > 0) throw new UsageError(`unexpected: ${rest.join(' ')}`);
  return { purpose, model: values.model ?? null, corpus: values.corpus ?? null };
}

// Where a purpose's corpus lives, beside the tests that pin its questions.
export function corpusPath(purpose: DecidePurposeName): string {
  const scripts = path.dirname(fileURLToPath(import.meta.url));
  return path.join(scripts, '..', 'test', 'fixtures', 'decide', purpose, 'corpus.jsonl');
}

// One call per case and order, to `entry` through the decision model port, bounded by `timeoutMs`;
// the state scrubbed as `decide()` scrubs it.
export function modelAsk(entry: ModelEntryRecord, timeoutMs: number): EvalAsk {
  return async (state, questions) => {
    const started = Date.now();
    const scrubbed = Object.fromEntries(
      Object.entries(state).map(([key, value]) => [key, scrubSecretsInString(value)]),
    );
    try {
      const reply = await getDecisionModel().decide({
        model: entry,
        state: scrubbed,
        questions,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const durationMs = Date.now() - started;
      if (!reply.ok) return { ok: false, reason: `${reply.reason}: ${reply.detail}`, durationMs };
      return { ok: true, answers: reply.answers, durationMs, costUsd: reply.costUsd };
    } catch (error) {
      const reason = errorMessage(error);
      return { ok: false, reason, durationMs: Date.now() - started };
    }
  };
}

// The corpus read, checked against the purpose, run and printed. True when every call answered.
export async function evaluate(
  purpose: DecidePurposeName,
  corpusText: string,
  ask: EvalAsk,
  print: (line: string) => void,
): Promise<boolean> {
  const declared = decidePurpose(purpose);
  const corpus = parseCorpus(corpusText);
  if (corpus.purpose !== purpose) {
    throw new UsageError(`the corpus is ${corpus.purpose}'s, not ${purpose}'s.`);
  }
  if (corpus.questionVersion !== declared.questionVersion) {
    throw new UsageError(
      `the corpus is for questions v${String(corpus.questionVersion)}; ${purpose} asks v${String(declared.questionVersion)} — relabel it for the questions asked now.`,
    );
  }
  const runs = await runEval(corpus, ask);
  const summary = summariseEval(corpus, runs, declared.bands);
  for (const line of formatEval(summary, declared.bands)) print(line);
  return summary.failedCalls === 0;
}

async function entryOf(args: DecideEvalArgs): Promise<ModelEntryRecord | null> {
  if (args.model !== null) return await getProviderRegistry().entry(args.model);
  const use = await getModelUses().get(decideUseId(args.purpose));
  return use.entry;
}

// The run, once the ports are wired: the model, its route here, the corpus. Exit code.
async function main(args: DecideEvalArgs, timeoutMs: number): Promise<number> {
  const entry = await entryOf(args);
  if (entry === null) {
    console.log(`decide:eval ${args.purpose} — no model set: no_route`);
    return 1;
  }
  const routed = await getDecisionModel().hasRoute(entry);
  if (!routed) {
    console.log(
      `decide:eval ${args.purpose} — ${entry.providerId}/${entry.servedName} has no route on this box: no_route`,
    );
    return 1;
  }
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the operator's own corpus file, or the purpose's fixture
  const text = await readFile(args.corpus ?? corpusPath(args.purpose), 'utf8');
  const ok = await evaluate(args.purpose, text, modelAsk(entry, timeoutMs), (line) => {
    console.log(line);
  });
  return ok ? 0 : 1;
}

const invokedDirectly = process.argv[1]?.endsWith('decide-eval.ts') === true;

if (invokedDirectly) {
  let args: DecideEvalArgs;
  try {
    args = parseDecideEvalArgs(process.argv.slice(2));
  } catch (error) {
    console.error(errorMessage(error));
    process.exit(2);
  }
  const { DECIDE_TIMEOUT_MS } = await import('../src/platform/core/domain/settings/decide.js');
  const { wireSharedPorts } = await import('../src/infrastructure/wiring.js');
  const handles = await wireSharedPorts();
  try {
    // As the api and worker read it at boot: a global override wins over env (settings-registry 6.2).
    process.exitCode = await main(args, handles.boot.get(DECIDE_TIMEOUT_MS));
  } catch (error) {
    console.error(errorMessage(error));
    process.exitCode = error instanceof UsageError ? 2 : 1;
  } finally {
    await handles.stopEventDelivery();
    await handles.database.close();
    handles.redisClient.disconnect();
    await handles.temporalConnection.close();
    await handles.sessionToolHost.close();
  }
}
