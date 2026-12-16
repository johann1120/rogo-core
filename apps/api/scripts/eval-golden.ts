// G4 — the golden-trace LLM-judge CI lane. Replays every golden fixture
// deterministically (no model) for the shape/metric gate, THEN scores each
// fixture's output with an LLM-as-judge against its rubric and fails the build
// if any score falls below the threshold.
//
// This lane REQUIRES a credential: the grader runs Claude Code on the
// operator's subscription (llm-provider-design D13), never an Anthropic API
// key. Per the explicit-no-fallback rule it does NOT silently skip when the
// subscription's token is unset — it errors loudly (exit 1). That is why it is
// its OWN lane, not part of the credential-free `pnpm check` gate (which stays
// hermetic). Run where the token is set:
//   CLAUDE_CODE_OAUTH_TOKEN=… pnpm --filter @rogo/api eval:golden
//
// The SDK is reached through `src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.ts` — the
// one file that names the package — so this script shares the adapters' types.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { runGoldenFixture } from '../src/agent-execution/infrastructure/agents/eval/golden-eval.js';
import type { SdkModule } from '../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js';
import {
  buildSubprocessEnv,
  loadSdk,
  subagentCaps,
} from '../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js';
import { GOLDEN_FIXTURES } from '../test/fixtures/golden-traces/fixtures.js';

const SCORE_THRESHOLD = Number.parseInt(process.env['EVAL_SCORE_THRESHOLD'] ?? '70', 10);
const MODEL = process.env['EVAL_JUDGE_MODEL'] ?? 'haiku';

const RUBRIC_PREAMBLE = `You are grading an AI agent's output against a rubric. Reply with ONLY a JSON
object: {"score": <0-100 integer>, "reason": "<one sentence>"}. Be strict.

RUBRIC:
`;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function judge(
  sdk: SdkModule,
  rubric: string,
  output: string,
): Promise<{ score: number; reason: string }> {
  const stream = sdk.query({
    prompt: `${RUBRIC_PREAMBLE}${rubric}\n\nAGENT OUTPUT:\n${output}`,
    options: {
      model: MODEL,
      permissionMode: 'bypassPermissions',
      disallowedTools: ['Bash', 'Edit', 'Write', 'Read', 'WebFetch', 'WebSearch'],
      // Only the subscription's token reaches the subprocess; every other
      // credential is stripped.
      env: buildSubprocessEnv(await subagentCaps()),
    },
  });
  let text = '';
  for await (const message of stream) {
    if (message.type === 'assistant') {
      const t = (message.message?.content ?? [])
        .filter((c) => c.type === 'text')
        .map((c) => c.text ?? '')
        .join('\n');
      if (t) text = t;
    } else if (message.type === 'result' && message.result) {
      text = message.result;
    }
  }
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return { score: 0, reason: 'judge returned no JSON' };
  const parsed = JSON.parse(text.slice(start, end + 1)) as { score?: unknown; reason?: unknown };
  return {
    score: typeof parsed.score === 'number' ? parsed.score : 0,
    reason: typeof parsed.reason === 'string' ? parsed.reason : '',
  };
}

async function main(): Promise<void> {
  // Deterministic gate first — a shape/metric regression fails before we spend
  // a single judge token.
  const deterministicFailures = GOLDEN_FIXTURES.flatMap((fx) => {
    const r = runGoldenFixture(fx);
    return r.passed ? [] : [`${fx.name}: ${r.failures.join('; ')}`];
  });
  if (deterministicFailures.length > 0) {
    fail(`Golden deterministic checks failed:\n  ${deterministicFailures.join('\n  ')}`);
  }

  const token = process.env['CLAUDE_CODE_OAUTH_TOKEN'];
  if (!token || token.length === 0) {
    fail(
      'eval:golden runs its LLM judge on the Claude subscription and requires CLAUDE_CODE_OAUTH_TOKEN (`claude setup-token`).',
    );
  }

  const sdk = await loadSdk();

  const failures: string[] = [];
  for (const fx of GOLDEN_FIXTURES) {
    if (fx.rubric === undefined) continue;
    const output = runGoldenFixture(fx).finalText;
    const { score, reason } = await judge(sdk, fx.rubric, output);
    console.log(`${fx.name}: score ${String(score)} — ${reason}`);
    if (score < SCORE_THRESHOLD) {
      failures.push(`${fx.name}: ${String(score)} < ${String(SCORE_THRESHOLD)} (${reason})`);
    }
  }

  if (failures.length > 0) {
    fail(`Golden LLM-judge below threshold:\n  ${failures.join('\n  ')}`);
  }
  console.log(
    `✓ ${String(GOLDEN_FIXTURES.length)} golden fixtures passed (threshold ${String(SCORE_THRESHOLD)}).`,
  );
}

try {
  await main();
} catch (error) {
  fail(errorMessage(error));
}
