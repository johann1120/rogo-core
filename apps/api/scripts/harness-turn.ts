// One real turn through a headless harness: the PONG prompt, in an empty
// directory, with only the settings handed in. `pnpm harness:smoke` runs it on
// what its flags say, and the live spec (`test/live/`) on a seeded agent row's
// own settings, so both prove the same turn. The caller wires the ports first
// (`wireSharedPorts`): the runner comes from the registry, the same way the
// executor gets it.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { HarnessId } from '../src/agent-execution/core/domain/execution-profile.js';
import {
  getHeadlessRunner,
  type IHeadlessAgentRunner,
  type RunParams,
  type RunResult,
} from '../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';

const PONG_PROMPT = 'Reply with exactly the word PONG and nothing else. Do not call any tool.';

export interface PongTurnSettings {
  readonly harness: HarnessId;
  readonly model: string;
  readonly authMode: RunParams['authMode'];
  // Each absent leaves the harness's own default, as a run that names none does.
  readonly permissionMode?: RunParams['permissionMode'];
  readonly effort?: RunParams['effort'];
  readonly contextWindow?: number | null;
  // A runner built by the caller instead of the harness's registered one (the
  // live spec's runner on an in-memory registry, plan 5b.10).
  readonly runner?: IHeadlessAgentRunner;
}

export interface PongTurn {
  readonly result: RunResult;
  readonly durationMs: number;
}

export async function runPongTurn(settings: PongTurnSettings): Promise<PongTurn> {
  const runner = settings.runner ?? getHeadlessRunner(settings.harness);
  const cwd = await mkdtemp(path.join(tmpdir(), 'harness-smoke-'));
  const started = Date.now();
  const result = await runner.run({
    prompt: PONG_PROMPT,
    cwd,
    model: settings.model,
    maxTurns: 3,
    authMode: settings.authMode,
    settingSources: [],
    ...(settings.permissionMode !== undefined && { permissionMode: settings.permissionMode }),
    ...(settings.effort !== undefined && { effort: settings.effort }),
    ...(settings.contextWindow !== undefined && { contextWindow: settings.contextWindow }),
  });
  return { result, durationMs: Date.now() - started };
}
