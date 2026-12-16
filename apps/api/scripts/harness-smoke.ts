// Operator smoke for a headless harness: ONE real run through the runner the
// worker uses, from wherever this runs — normally the api container
// (`pnpm harness:smoke -- --harness dsh`). It proves the whole chain a
// harness depends on and nothing else: the runtime install, the provider row
// the model names (its URL), the credential the box holds for it, the model
// answering. No CR, no Temporal workflow; the provider rows are read.
//
//   pnpm harness:smoke -- --harness dsh                                   # the default producer's model, authMode none
//   pnpm harness:smoke -- --harness dsh --model openrouter/@preset/rogo-qwen3-8-flash --auth api_key
//
// The runner comes from the registry, the same way the executor gets it, so
// this smokes the wiring too — a harness registered wrong fails here first.
import { parseArgs } from 'node:util';

import { harnessIdSchema } from '@rogo/api-schemas';

import { SEED_AGENTS } from '../prisma/seed-agents.js';
import { CATALOG_AGENT_IDS } from '../src/agent-execution/core/assignments/global-default-policy.js';
import { executionProfile } from '../src/agent-execution/core/domain/profile-catalog.js';
import { wireSharedPorts } from '../src/infrastructure/wiring.js';
import { runPongTurn } from './harness-turn.js';

// pnpm forwards the `--` separator to the script; parseArgs would read every
// flag after it as a positional, so drop it before parsing.
const argv = process.argv.slice(2);
if (argv[0] === '--') argv.shift();
const { values } = parseArgs({
  args: argv,
  options: {
    harness: { type: 'string', default: 'dsh' },
    model: { type: 'string' },
    auth: { type: 'string', default: 'none' },
  },
});
const harness = harnessIdSchema.parse(values.harness);
const authMode = values.auth;
if (authMode !== 'none' && authMode !== 'api_key' && authMode !== 'subscription') {
  throw new Error(`--auth must be "none", "api_key" or "subscription", got "${authMode}"`);
}
// With no --model, dsh runs what the default headless producer runs.
function defaultDshModel(): string | undefined {
  const producer = SEED_AGENTS.find((a) => a.id === CATALOG_AGENT_IDS.headlessProducer);
  return producer === undefined
    ? undefined
    : (executionProfile(producer.profile).model ?? undefined);
}
const model = values.model ?? (harness === 'dsh' ? defaultDshModel() : undefined);
if (model === undefined) {
  throw new Error(`--model is required for harness '${harness}' (it has no default model).`);
}

const handles = await wireSharedPorts();
try {
  const { result, durationMs } = await runPongTurn({
    harness,
    model,
    authMode,
    permissionMode: 'bypassPermissions',
  });

  console.log(
    JSON.stringify(
      {
        harness,
        model: result.model,
        // Present only when a gateway preset's fallback answered instead.
        answeredModel: result.answeredModel ?? null,
        provider: result.provider ?? null,
        sessionId: result.sessionId,
        finalText: result.finalText,
        numTurns: result.numTurns,
        usage: result.usage,
        // A number = the provider billed it and said so; 0 = free (an
        // unauthenticated local endpoint); null = billed, amount not reported.
        totalCostUsd: result.totalCostUsd,
        durationMs,
      },
      null,
      2,
    ),
  );
  if (result.finalText.includes('PONG')) {
    console.log('PASS');
  } else {
    console.error('FAIL — the final text does not contain PONG');
    process.exitCode = 1;
  }
} finally {
  await handles.stopEventDelivery();
  await handles.database.close();
  handles.redisClient.disconnect();
  await handles.temporalConnection.close();
  // The tool host's listener keeps the process alive otherwise.
  await handles.sessionToolHost.close();
}
