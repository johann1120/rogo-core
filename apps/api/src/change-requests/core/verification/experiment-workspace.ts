import { normalizeRepoPath } from '@rogo/api-schemas/primitives';

import { ToolCallRefusedError } from '../../../agent-execution/core/ports/session-tools.js';
import { isSpecPath } from '../../../shared/core/domain/spec-patterns.js';
import type {
  ExperimentCheckouts,
  ExperimentPin,
  ExperimentPlace,
} from '../ports/ExperimentCheckouts.port.js';
import type { VerificationResult, VerifyOptions } from '../ports/VerificationRunner.port.js';
import { checkResultsOf, outputOf } from './check-failures.js';
import { type CheckRequestSources, preparationOf } from './check-requests.js';
import type { CheckAnswer, CheckRunState, CheckWorkspace } from './check-runs.js';
import type { ExperimentLog } from './experiment-log.js';

export const MAX_EXPERIMENT_CHARS = 200_000;

export interface WrittenExperiment {
  readonly path: string;
  readonly written: 'new file' | 'trial change';
  readonly note: string;
}

export interface ResetExperiment {
  readonly reset: string;
}

export interface Experiments {
  write(path: string, content: string): Promise<WrittenExperiment>;
  reset(path?: string): Promise<ResetExperiment>;
}

/** Pictures of the repository's screens, taken in the run's workspace. */
export interface Screens {
  view(screen: string, waitMs: number, repository?: string): Promise<CheckAnswer>;
}

export interface ExperimentWorkspaceDeps {
  readonly checkouts: ExperimentCheckouts;
  readonly place: ExperimentPlace;
  readonly pin: () => Promise<ExperimentPin>;
  readonly sources: Pick<CheckRequestSources, 'settings' | 'readWorking' | 'specPatterns'>;
  readonly log: ExperimentLog;
  readonly heldBy: () => string | null;
  readonly prefix?: string;
}

const NOTE = 'Only this workspace has it. Run it with run_check; reset_experiment puts it back.';

export class ExperimentWorkspace implements Experiments, CheckWorkspace {
  readonly path: string;
  private opened: Promise<void> | null = null;
  private prepared = false;
  private preparing = false;

  constructor(private readonly deps: ExperimentWorkspaceDeps) {
    this.path = deps.checkouts.pathOf(deps.place);
  }

  get prefix(): string {
    return this.deps.prefix ?? '';
  }

  async open(): Promise<void> {
    this.opened ??= this.make();
    try {
      await this.opened;
    } catch (error) {
      this.opened = null;
      throw error;
    }
  }

  async write(raw: string, content: string): Promise<WrittenExperiment> {
    const file = experimentPath(raw);
    if (content.length > MAX_EXPERIMENT_CHARS)
      throw new ToolCallRefusedError(
        `An experiment is at most ${String(MAX_EXPERIMENT_CHARS)} characters.`,
      );
    this.assertFree();
    await this.open();
    const spec = isSpecPath(file, await this.deps.sources.specPatterns());
    this.assertFree();
    if (!spec) this.prepared = false;
    const written = await this.deps.checkouts.write(this.deps.place, file, content);
    await this.deps.log.written({ path: this.prefix + file, content, diff: written.diff, spec });
    return {
      path: this.prefix + file,
      written: written.replaced ? 'trial change' : 'new file',
      note: NOTE,
    };
  }

  async reset(raw?: string): Promise<ResetExperiment> {
    const file = raw === undefined ? undefined : experimentPath(raw);
    this.assertFree();
    await this.open();
    this.assertFree();
    this.prepared = false;
    await this.deps.checkouts.reset(this.deps.place, file);
    if (file === undefined) {
      this.deps.log.leaveUnder(this.prefix);
      return { reset: this.prefix === '' ? 'the whole workspace' : this.prefix };
    }
    this.deps.log.leave(this.prefix + file);
    return { reset: this.prefix + file };
  }

  async pictures(since: number): Promise<readonly string[]> {
    return await this.deps.checkouts.pictures(this.deps.place, since);
  }

  async prepare(options: VerifyOptions): Promise<VerifyOptions> {
    if (this.prepared) return options;
    const named = options.invocations;
    this.preparing = named !== undefined;
    if (named === undefined || named.some((entry) => entry.name.startsWith('prepare')))
      return { ...options, install: true };
    const preparation = await preparationOf(this.deps.sources);
    return { ...options, install: true, invocations: [...preparation, ...named] };
  }

  async ended(
    check: { label: string; files: readonly string[] },
    end: { state: Exclude<CheckRunState, 'running'>; result: VerificationResult },
  ): Promise<void> {
    this.ready(end.result);
    const output = outputOf(end.result);
    await this.deps.log.checked(
      {
        check: check.label,
        state: end.state,
        output: output === '' ? null : output,
        files: check.files.map((file) => this.prefix + (normalizeRepoPath(file) ?? file)),
      },
      this.prefix,
    );
  }

  private ready(result: VerificationResult): void {
    const { failing, timedOut, notRun, environment } = checkResultsOf(result);
    const unready = [...failing, ...timedOut, ...notRun, ...environment].some(
      (name) => name === 'install' || name === 'browser-install' || name.startsWith('prepare'),
    );
    this.prepared ||= this.preparing && !unready;
  }

  private async make(): Promise<void> {
    this.prepared = false;
    await this.deps.checkouts.open(this.deps.place, await this.deps.pin());
  }

  private assertFree(): void {
    const held = this.deps.heldBy();
    if (held !== null)
      throw new ToolCallRefusedError(
        `A check (${held}) is running in this workspace: wait for it with check_status first.`,
      );
  }
}

export function experimentPath(raw: string): string {
  const file = normalizeRepoPath(raw);
  if (
    file === null ||
    file === '' ||
    file.split('/').some((part) => ['..', '.git', 'node_modules'].includes(part))
  )
    throw new ToolCallRefusedError(
      `"${raw}" is not a file of the repository: name it relative to its root, outside .git and node_modules.`,
    );
  return file;
}
