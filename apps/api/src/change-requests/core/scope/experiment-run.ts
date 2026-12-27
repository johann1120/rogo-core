import { getLogger } from '../../../logger.js';
import type { VerificationLimits } from '../domain/verification-limits.js';
import { readRunCheckSettings } from '../domain/verification-settings.js';
import {
  type ExperimentPin,
  type ExperimentPlace,
  getExperimentCheckouts,
} from '../ports/ExperimentCheckouts.port.js';
import { getVerificationRunner } from '../ports/VerificationRunner.port.js';
import { workspaceFileReader } from '../structured-contract/worktree-read.js';
import { type CheckEnvironment, checkEnvironmentOf } from '../verification/check-environment.js';
import type { CheckRequestSources } from '../verification/check-requests.js';
import {
  createRunChecks,
  findRunChecks,
  type RunCheckFacts,
  type RunChecks,
  runCheckLedger,
} from '../verification/check-runs.js';
import type { ExperimentLog } from '../verification/experiment-log.js';
import {
  type Experiments,
  ExperimentWorkspace,
  type Screens,
} from '../verification/experiment-workspace.js';
import { pathKindIn } from './path-kind.js';

const WORKSPACE_NOTE =
  "These checks run in your experiment workspace: a checkout of the pinned commit with what write_experiment put there, never the change request's own tree. Rogo installs and prepares it before the first check.";

export interface ExperimentRunInput {
  readonly runId: string;
  readonly changeRequestId?: string;
  readonly repositoryId?: string;
  readonly place: ExperimentPlace;
  readonly pin: () => Promise<ExperimentPin>;
  readonly settings: () => Promise<Record<string, unknown>>;
  readonly specPatterns: () => Promise<readonly string[]>;
  readonly gateStages: () => Promise<ReadonlyMap<string, string> | null>;
  readonly limits: VerificationLimits;
  readonly log: ExperimentLog;
  readonly baseChecks: RunCheckFacts['baseChecks'];
  readonly prefix?: string;
}

export interface ExperimentRun {
  readonly checks: RunCheckFacts;
  readonly workspace: Experiments;
}

/**
 * The screens a repository can show; null when its settings name no command for it, or cannot be
 * read — a run goes on without its pictures.
 */
export async function screensOf(
  settings: () => Promise<Record<string, unknown>>,
  checks: Pick<RunCheckFacts, 'run'>,
): Promise<Screens | null> {
  try {
    if (readRunCheckSettings(await settings()).screenCommand === undefined) return null;
  } catch (error) {
    getLogger().warn({ err: error }, 'experiments.screens_unread');
    return null;
  }
  return {
    view: async (screen, waitMs) => await checks.run({ check: 'screen', screen }, waitMs),
  };
}

/** A run's experiments and the checks that run in their workspace, made at the first use. */
export function experimentRunOf(input: ExperimentRunInput): ExperimentRun {
  let made: MadeRun | undefined;
  const run = (): MadeRun => {
    made ??= makeRun(input);
    return made;
  };
  return {
    workspace: {
      write: async (path, content) => await run().workspace.write(path, content),
      reset: async (path) => await run().workspace.reset(path),
    },
    checks: {
      run: async (request, waitMs) => await run().checks.run(request, waitMs),
      status: async (id, waitMs) => await run().checks.status(id, waitMs),
      results: (id) => run().checks.results(id),
      format: async (files, waitMs) => await run().checks.format(files, waitMs),
      heldBy: () => heldByOf(input.runId),
      environment: async (callWaitMs) => await environmentOf(run(), callWaitMs),
      baseChecks: input.baseChecks,
    },
  };
}

interface MadeRun {
  readonly root: string;
  readonly sources: CheckRequestSources;
  readonly workspace: ExperimentWorkspace;
  readonly checks: RunChecks;
}

function heldByOf(runId: string): string | null {
  return findRunChecks(runId)?.heldBy() ?? null;
}

function makeRun(input: ExperimentRunInput): MadeRun {
  const root = getExperimentCheckouts().pathOf(input.place);
  const sources: CheckRequestSources = {
    settings: input.settings,
    readWorking: async (file) => await workspaceFileReader(root)(file),
    pathKind: async (file) => await pathKindIn(root, file),
    specPatterns: input.specPatterns,
    gateStages: input.gateStages,
    limits: input.limits,
  };
  const workspace = new ExperimentWorkspace({
    checkouts: getExperimentCheckouts(),
    place: input.place,
    pin: input.pin,
    sources,
    log: input.log,
    heldBy: () => heldByOf(input.runId),
    ...(input.prefix !== undefined && { prefix: input.prefix }),
  });
  const checks = createRunChecks({
    ledger: runCheckLedger(input.runId),
    runner: getVerificationRunner(),
    sources,
    worktreePath: root,
    ...(input.changeRequestId !== undefined && { changeRequestId: input.changeRequestId }),
    ...(input.repositoryId !== undefined && { repositoryId: input.repositoryId }),
    workspace,
    undoWrites: true,
    fingerprint: () => Promise.resolve(null),
    kept: () => Promise.resolve(null),
    keep: () => Promise.resolve(false),
  });
  return { root, sources, workspace, checks };
}

async function environmentOf(run: MadeRun, callWaitMs: number): Promise<CheckEnvironment> {
  await run.workspace.open();
  const runner = getVerificationRunner();
  const answer = await checkEnvironmentOf({
    report:
      runner.environment === undefined
        ? undefined
        : () => runner.environment?.(run.root) ?? Promise.reject(new Error('none')),
    sources: run.sources,
    callWaitMs,
  });
  const notes = answer.notes.filter((note) => !note.startsWith('node_modules is missing'));
  return { ...answer, notes: [WORKSPACE_NOTE, ...notes] };
}
