// Scripted stand-ins for the subscription harnesses' own runners, for the e2e
// failover spec (_plans/subscription-fallback/design.md, D13). The e2e stack
// runs no real model, blanks Claude's token and shares local's data dir, so
// neither a real run nor a real login can decide which link runs: these do.
//
// `SUBSCRIPTION_STUB` (JSON) — refused in production, like
// `PORT_FAULT_INJECTION`; staged on the worker the way `test/e2e/_faults.ts`
// stages faults:
//
//   { "login":  ["claude_code", "codex", "grok"],
//     "script": { "claude_code": [ { "write": { "path": "x.txt", "content": "half" },
//                                    "fail": "exhausted" },
//                                  { "fail": "bad_request" } ],
//                 "codex":       [ { "submit": true } ] } }
//
// Each run on a harness takes that harness's next step, the last one again
// once the list is spent: `write` puts a file in the run's worktree, `fail`
// throws a `HeadlessRunError` of that class, `submit` calls the run's submit
// tool with its contract's canned (`full`) payload and ends the turn,
// `scripted` plays the change request's own script for the activity, turn by
// turn through the host's turn ends (`ScriptedHeadlessRunner.ts`), and `reply`
// ends the run with that text as its final answer — what a run with no tools and
// no change request reads, the obligation judge's on Codex. The gate in front
// of them is the real one — the stubs replace only the harness.

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { harnessIdSchema, type PlanFile } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import type { HarnessId } from '../../../../agent-execution/core/domain/execution-profile.js';
import {
  HeadlessRunError,
  type IHeadlessAgentRunner,
  type RunParams,
  type RunResult,
} from '../../../../agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type {
  SessionToolContext,
  SessionToolDefinition,
} from '../../../../agent-execution/core/ports/session-tools.js';
import { noRun } from '../../../../agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import {
  CHANGE_REQUESTS_DIR,
  PLAN_FILE_YAML,
} from '../../../../change-requests/core/deliverables/layout.js';
import { parsePlanFile } from '../../../../change-requests/core/deliverables/plan-file-store.js';
import { listStructuredContracts } from '../../../../change-requests/core/structured-contract/index.js';
import { absentOn, errorCodeOf } from '../../../../shared/core/domain/absent-on.js';
import { isInsideRoot } from '../../../../shared/core/domain/fs-paths.js';
import { DEFAULT_SPEC_PATTERNS, isSpecPath } from '../../../../shared/core/domain/spec-patterns.js';
import type { ErrorClass } from '../../../core/domain/providers/errors.js';
import type { ISubscriptionLogin } from '../../../core/ports/SubscriptionLogin.port.js';

import { ScriptedHeadlessRunner } from './ScriptedHeadlessRunner.js';

const errorClassSchema = z.enum([
  'exhausted',
  'rate_limited',
  'unreachable',
  'server_error',
  'timeout',
  'bad_request',
  'auth',
  'unknown',
]);

const stepSchema = z
  .object({
    write: z.object({ path: z.string().min(1), content: z.string() }).optional(),
    fail: errorClassSchema.optional(),
    submit: z.boolean().optional(),
    scripted: z.boolean().optional(),
    reply: z.string().optional(),
  })
  .refine(
    (step) => step.scripted !== true || (step.fail === undefined && step.submit === undefined),
    'A scripted step plays its script: it neither fails nor submits on its own.',
  )
  .refine(
    (step) =>
      step.reply === undefined ||
      (step.fail === undefined && step.submit === undefined && step.scripted !== true),
    'A reply step answers with its text: it neither fails, submits nor plays a script.',
  );
type StubStep = z.infer<typeof stepSchema>;

const stubSchema = z.object({
  login: z.array(harnessIdSchema).default([]),
  script: z.partialRecord(harnessIdSchema, z.array(stepSchema)).default({}),
});
export type SubscriptionStub = z.infer<typeof stubSchema>;

export function parseSubscriptionStub(
  raw: string | undefined,
  isProduction: boolean,
): SubscriptionStub | null {
  if (raw === undefined || raw.trim() === '') return null;
  if (isProduction) {
    throw new Error('SUBSCRIPTION_STUB is set in production — refusing to stub the subscriptions');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`SUBSCRIPTION_STUB is not valid JSON: ${String(error)}`);
  }
  return stubSchema.parse(parsed);
}

export function stubLogin(stub: SubscriptionStub, harness: HarnessId): ISubscriptionLogin {
  return { hasLogin: () => Promise.resolve(stub.login.includes(harness)) };
}

// Where a `scripted` step reads its scripts: the box's data dir.
export interface StubRunnerOptions {
  readonly dataDir: string;
}

export function stubRunner(
  stub: SubscriptionStub,
  harness: HarnessId,
  options?: StubRunnerOptions,
): IHeadlessAgentRunner {
  const steps: readonly StubStep[] =
    new Map<string, StubStep[]>(Object.entries(stub.script)).get(harness) ?? [];
  const scripted = options === undefined ? null : new ScriptedHeadlessRunner(options);
  let next = 0;
  return {
    async run(params: RunParams): Promise<RunResult> {
      const step: StubStep = steps[Math.min(next, steps.length - 1)] ?? {};
      next += 1;
      const ran: RunResult = {
        ...noRun(),
        sessionId: `stub-${harness}-${String(next)}`,
        model: params.model,
      };
      if (step.write !== undefined) {
        const file = path.join(params.cwd, step.write.path);
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- the run's own worktree.
        await mkdir(path.dirname(file), { recursive: true });
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- the run's own worktree.
        await writeFile(file, step.write.content, 'utf8');
      }
      if (step.fail !== undefined) {
        const errorClass: ErrorClass = step.fail;
        throw new HeadlessRunError(new Error(`stub ${harness}: ${errorClass}`), ran, {
          errorClass,
          ...(errorClass === 'exhausted' && { resetsAt: new Date(Date.now() + 3_600_000) }),
        });
      }
      if (step.scripted === true) {
        if (scripted === null) throw new Error(`stub ${harness}: a scripted step needs a data dir`);
        return await scripted.run(params);
      }
      if (step.reply !== undefined) return { ...ran, finalText: step.reply };
      if (step.submit === true) await submitCanned(params);
      return { ...ran, finalText: 'Submitted.' };
    },
  };
}

// The run's submit tool, called with its contract's canned payload — the same
// one the Null agent delivers, through the same gate. A refusal for steps not
// yet reported is answered the way a model answers it: the steps it names,
// each `done`, and the call again.
async function submitCanned(params: RunParams): Promise<void> {
  const submitTool = params.submitTool;
  const tool = params.sessionTools?.tools.find((t) => t.name === submitTool);
  const contract = listStructuredContracts().find((c) => c.submitTool === submitTool);
  if (tool === undefined || contract === undefined) {
    throw new Error(`stub: the run has no submit tool '${String(submitTool)}' to call`);
  }
  // A contract whose canned run writes in the worktree (`nullPrepare`: the coder's) writes the
  // specs the plan names first, as the Null agent's does — its canned review is held to them.
  if ('nullPrepare' in contract) await writePlannedSpecs(params.cwd);
  const payload = contract.nullPayload('full', {}) as Record<string, unknown>;
  const first = await callTool(tool.handler, payload);
  if (first === null) return;
  const unreported = UNREPORTED.exec(first)?.[1]?.split(', ');
  const again =
    unreported === undefined
      ? first
      : await callTool(tool.handler, {
          ...payload,
          steps: unreported.map((step) => ({ step, status: 'done' })),
        });
  if (again !== null) throw new Error(`stub: the submit was refused: ${again}`);
}

// Every spec file a change request's plan in the worktree names (its phases' and steps' files) that
// the tree does not have, written with one comment line. The stub has no gate context to read the
// run's own change request or phase from, so it reads every plan under `_rogo/change-requests/` and
// writes them all: the code review of a plan's last phase is held to every spec its design names
// (design-levels-adoption 7.2). It reads the worktree's `plan.yaml` as an agent does: the export of
// the store (one-cr-store 9.2).
async function writePlannedSpecs(worktree: string): Promise<void> {
  const root = path.join(worktree, CHANGE_REQUESTS_DIR);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the run's own worktree.
  const folders = await readdir(root).catch((error: unknown) => {
    absentOn(error, ['ENOENT']);
  });
  for (const folder of folders ?? []) {
    const file = path.join(root, folder, PLAN_FILE_YAML);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the run's own worktree.
    const raw = await readFile(file, 'utf8').catch((error: unknown) => {
      absentOn(error, ['ENOENT', 'ENOTDIR']);
    });
    const plan = raw === undefined ? null : parsePlanFile(raw, file);
    for (const spec of plannedSpecs(plan)) await writeAbsent(worktree, spec);
  }
}

// One planned spec, written with a comment line unless the tree has it (or it climbs out).
async function writeAbsent(worktree: string, spec: string): Promise<void> {
  const file = path.resolve(worktree, spec);
  if (!isInsideRoot(worktree, file, { rootCounts: false })) return;
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- checked inside the worktree above.
  await mkdir(path.dirname(file), { recursive: true });
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- checked inside the worktree above.
  await writeFile(file, '// Written by the subscription stub.\n', { flag: 'wx' }).catch(
    (error: unknown) => {
      if (errorCodeOf(error) !== 'EEXIST') throw error;
    },
  );
}

function plannedSpecs(plan: PlanFile | null): string[] {
  return (plan?.phases ?? [])
    .flatMap((phase) => [...phase.files, ...phase.steps.flatMap((step) => step.files)])
    .filter((file) => isSpecPath(file, DEFAULT_SPEC_PATTERNS));
}

// A headless tool call's context: no viewer for its events, no owner to ask.
const TOOL_CONTEXT: SessionToolContext = {
  callId: 'stub-submit',
  emitEvent: () => {
    // no viewer: a headless run's events go nowhere
  },
  awaitOwnerAnswer: () => Promise.reject(new Error('stub: a headless run has no owner to ask')),
};

const UNREPORTED = /Step\(s\) (.+?) of this phase have not been reported/;

// Null when the call was accepted; otherwise what it said.
async function callTool(
  handler: SessionToolDefinition['handler'],
  input: Record<string, unknown>,
): Promise<string | null> {
  try {
    const result = (await handler(input, TOOL_CONTEXT)) as { isError?: boolean; content?: unknown };
    return result.isError === true ? JSON.stringify(result.content) : null;
  } catch (error) {
    return errorMessage(error);
  }
}
