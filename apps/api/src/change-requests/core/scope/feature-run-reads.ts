import { normalizeRepoPath } from '@rogo/api-schemas/primitives';

import { ToolCallRefusedError } from '../../../agent-execution/core/ports/session-tools.js';
import { getRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import { readSpecPatterns } from '../../../shared/core/domain/spec-patterns.js';
import { getGitService } from '../../../shared/core/ports/GitService.port.js';
import type { RunGitReads, ScopeRange } from '../../../shared/core/ports/run-git.js';
import { verificationLimitsOf } from '../domain/verification-policy.js';
import type { FeatureRepository } from '../ports/FeatureExperiments.port.js';
import type { CrRunFacts } from '../run-tools/run-facts.js';
import type { CheckEnvironment } from '../verification/check-environment.js';
import { type CheckRequest, gateStagesOf } from '../verification/check-requests.js';
import { findRunChecks, type RunCheckFacts } from '../verification/check-runs.js';
import type { ExperimentLog } from '../verification/experiment-log.js';
import type { Experiments, Screens } from '../verification/experiment-workspace.js';
import { type ExperimentRun, experimentRunOf, screensOf } from './experiment-run.js';
import { GATE_STAGES_FILE } from './gate-stages-file.js';

// The commit each repository was checked out at, as a ref a git tool may name.
export const PINNED = 'pinned';

export interface FeatureRunInput {
  readonly runId: string;
  readonly owner: string;
  readonly repositories: readonly FeatureRepository[];
  readonly log: ExperimentLog;
}

type FeatureRunFacts = Required<
  Pick<CrRunFacts, 'git' | 'resolveScope' | 'specPatterns' | 'checks' | 'experiments'>
>;

/** The screens of the repositories that can show one; null when none can. */
export async function featureScreensOf(
  repositories: readonly FeatureRepository[],
  checks: Pick<RunCheckFacts, 'run'>,
): Promise<Screens | null> {
  const each = await Promise.all(
    repositories.map(async (repository) => ({
      repository,
      shows: (await screensOf(() => settingsOf(repository.repositoryId), checks)) !== null,
    })),
  );
  const able = each.filter(({ shows }) => shows).map(({ repository }) => repository);
  if (able.length === 0) return null;
  return {
    view: async (screen, waitMs, repository) => {
      const only = able.length === 1 ? able[0]?.name : undefined;
      const named = repository ?? only;
      if (named === undefined) throw new ToolCallRefusedError(nameOne(able));
      return await checks.run({ check: 'screen', screen, package: named }, waitMs);
    },
  };
}

/** What a run with no change request reads and runs, over the repositories it was given. */
export function featureRunReadsOf(input: FeatureRunInput): FeatureRunFacts {
  const { checks, experiments } = featureRunChecksOf(input);
  return {
    git: featureGitReads(input.repositories),
    resolveScope: () => Promise.resolve<ScopeRange>({ from: PINNED, to: PINNED }),
    specPatterns: async () => {
      const each = await Promise.all(
        input.repositories.map(async ({ repositoryId, name }) => {
          const patterns = readSpecPatterns(await settingsOf(repositoryId));
          return patterns.map((pattern) => `${name}/${pattern}`);
        }),
      );
      return each.flat();
    },
    checks,
    experiments,
  };
}

/** Its checks and its experiments: one workspace per repository, one check at a time. */
export function featureRunChecksOf(input: FeatureRunInput): {
  checks: RunCheckFacts;
  experiments: Experiments;
} {
  const runs = new Map(
    input.repositories.map((repository) => [repository.name, repositoryRunOf(input, repository)]),
  );
  const written = new Set<string>();
  const runAt = (name: string): ExperimentRun => {
    const found = runs.get(name);
    if (found === undefined) throw new ToolCallRefusedError(nameOne(input.repositories));
    return found;
  };
  const first = (): ExperimentRun => runAt(input.repositories[0]?.name ?? '');
  return {
    experiments: {
      write: async (path, content) => {
        const at = placeOf(input.repositories, path);
        written.add(at.name);
        return await runAt(at.name).workspace.write(at.rest, content);
      },
      reset: async (path) => {
        if (path !== undefined) {
          const at = placeOf(input.repositories, path);
          return await runAt(at.name).workspace.reset(at.rest === '' ? undefined : at.rest);
        }
        for (const name of written) await runAt(name).workspace.reset();
        return { reset: 'the whole workspace' };
      },
    },
    checks: {
      run: async (request, waitMs) => {
        const { name, ...own } = requestIn(input.repositories, request);
        return await runAt(name).checks.run(own, waitMs);
      },
      status: async (id, waitMs) => await first().checks.status(id, waitMs),
      results: (id) => first().checks.results(id),
      format: () =>
        Promise.reject(new ToolCallRefusedError('This run formats no files: it delivers no code.')),
      heldBy: () => findRunChecks(input.runId)?.heldBy() ?? null,
      environment: async (callWaitMs) => {
        const repositories: Record<string, CheckEnvironment> = {};
        for (const [name, run] of runs)
          Object.assign(repositories, { [name]: await run.checks.environment(callWaitMs) });
        return { repositories };
      },
      baseChecks: () =>
        Promise.reject(
          new ToolCallRefusedError('There is no change request yet, so no base was checked.'),
        ),
    },
  };
}

function repositoryRunOf(input: FeatureRunInput, repository: FeatureRepository): ExperimentRun {
  const { repositoryId, name, sha } = repository;
  return experimentRunOf({
    runId: input.runId,
    repositoryId,
    place: { owner: input.owner, seat: 'main', folder: name },
    pin: () => Promise.resolve({ repositoryId, sha }),
    settings: () => settingsOf(repositoryId),
    specPatterns: async () => readSpecPatterns(await settingsOf(repositoryId)),
    gateStages: async () =>
      gateStagesOf(await getGitService().readFileAtSha(repositoryId, sha, GATE_STAGES_FILE)),
    limits: verificationLimitsOf(),
    log: input.log,
    baseChecks: () => Promise.reject(new ToolCallRefusedError('No base was checked.')),
    prefix: `${name}/`,
  });
}

async function settingsOf(repositoryId: string): Promise<Record<string, unknown>> {
  const repository = await getRepositoryService().findById(repositoryId);
  return repository?.settings ?? {};
}

function nameOne(repositories: readonly FeatureRepository[]): string {
  const names = repositories.map(({ name }) => `${name}/`);
  return `Start the path with the repository's folder: ${names.join(', ')}.`;
}

function placeOf(
  repositories: readonly FeatureRepository[],
  raw: string,
): { name: string; rest: string } {
  const [name = '', ...rest] = (normalizeRepoPath(raw) ?? '').split('/');
  if (!repositories.some((repository) => repository.name === name))
    throw new ToolCallRefusedError(`"${raw}" is in no repository. ${nameOne(repositories)}`);
  return { name, rest: rest.join('/') };
}

// A check runs in one repository: the one its files and its package are in.
function requestIn(
  repositories: readonly FeatureRepository[],
  request: CheckRequest,
): CheckRequest & { name: string } {
  const files = request.files?.map((file) => placeOf(repositories, file));
  const inside = request.package === undefined ? null : placeOf(repositories, request.package);
  const names = new Set([
    ...(files ?? []).map((file) => file.name),
    ...(inside === null ? [] : [inside.name]),
  ]);
  if (names.size > 1)
    throw new ToolCallRefusedError('A check runs in one repository: ask for each on its own.');
  const only = repositories.length === 1 ? repositories[0]?.name : undefined;
  const name = [...names][0] ?? only;
  if (name === undefined)
    throw new ToolCallRefusedError(
      `Say which repository, as \`package\`. ${nameOne(repositories)}`,
    );
  return {
    name,
    check: request.check,
    ...(files !== undefined && { files: files.map((file) => file.rest) }),
    ...(inside !== null && inside.rest !== '' && { package: inside.rest }),
    ...(request.stage !== undefined && { stage: request.stage }),
    ...(request.screen !== undefined && { screen: request.screen }),
  };
}

function featureGitReads(repositories: readonly FeatureRepository[]): RunGitReads {
  const homes = new Map<string, FeatureRepository>();
  const at = (repository: FeatureRepository, ref: string): string =>
    ref === PINNED || ref === 'HEAD' ? repository.sha : ref;
  const here = (path: string): { repository: FeatureRepository; rest: string } => {
    const { name, rest } = placeOf(repositories, path);
    const repository = repositories.find((entry) => entry.name === name);
    if (repository === undefined) throw new ToolCallRefusedError(nameOne(repositories));
    return { repository, rest };
  };
  const parentOf = async (sha: string): Promise<string | null> => {
    for (const repository of repositories) {
      const parent = await getGitService().commitParent(
        repository.repositoryId,
        at(repository, sha),
      );
      if (parent === null) continue;
      homes.set(sha, repository);
      return parent;
    }
    return null;
  };
  const homeOf = async (sha: string): Promise<FeatureRepository> => {
    if (!homes.has(sha)) await parentOf(sha);
    const home = homes.get(sha);
    if (home === undefined)
      throw new ToolCallRefusedError(`"${sha}" is a commit of none of these repositories.`);
    return home;
  };
  return {
    parentOf,
    changedFiles: async (from, to) => {
      const home = await homeOf(to ?? PINNED);
      const files = await getGitService().changedFiles(
        home.repositoryId,
        null,
        at(home, from),
        at(home, to ?? PINNED),
      );
      return files.map((file) => ({ ...file, path: `${home.name}/${file.path}` }));
    },
    fileDiff: async (from, to, path) => {
      const { repository, rest } = here(path);
      return await getGitService().fileDiff(
        repository.repositoryId,
        null,
        at(repository, from),
        at(repository, to ?? PINNED),
        rest,
      );
    },
    fileAt: async (ref, path) => {
      const { repository, rest } = here(path);
      return await getGitService().readFileAtSha(
        repository.repositoryId,
        at(repository, ref),
        rest,
      );
    },
    history: async (from, to, limit) => {
      if (from !== PINNED) {
        const home = await homeOf(from);
        return await getGitService().logRange(
          home.repositoryId,
          at(home, from),
          at(home, to),
          limit,
        );
      }
      const each = await Promise.all(
        repositories.map(async (repository) => {
          const { count, commits } = await getGitService().logRange(
            repository.repositoryId,
            null,
            at(repository, to),
            Math.ceil(limit / repositories.length),
          );
          return {
            count,
            commits: commits.map(({ sha, subject }) => ({
              sha,
              subject: `${repository.name}: ${subject}`,
            })),
          };
        }),
      );
      return {
        count: each.reduce((sum, { count }) => sum + count, 0),
        commits: each.flatMap(({ commits }) => commits),
      };
    },
    readWorking: async (path) => {
      const { repository, rest } = here(path);
      return await getGitService().readFileAtSha(repository.repositoryId, repository.sha, rest);
    },
  };
}
