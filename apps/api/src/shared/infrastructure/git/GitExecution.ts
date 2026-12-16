import { type SimpleGit, type SimpleGitOptions, simpleGit } from 'simple-git';
import { processRuntimeOperations } from '../../../platform/core/runtime-diagnostics/operations.js';
import { GitAdmission, type GitAdmissionLimits, type GitOperationControl } from './GitAdmission.js';
import { type GitProcessReply, runGitProcess } from './GitProcess.js';
import { gitRepositoryLocation, gitRepositoryOf } from './GitRepository.js';

export { gitRepositoryOf } from './GitRepository.js';

import {
  type GitClientConfiguration,
  type GitClientInvocation,
  scheduledGitClient,
} from './ScheduledGitClient.js';

export { GitExecutionAbortedError, GitQueueFullError } from './GitAdmission.js';
export { GitCommandError, GitOutputLimitError } from './GitProcess.js';

export interface GitExecutionOptions extends GitOperationControl {
  readonly repository?: string;
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly maxBuffer?: number;
}
export interface GitExecutionRequest extends GitExecutionOptions {
  readonly args: readonly string[];
  readonly input?: Buffer;
}
export interface GitExecutionClient {
  client(
    baseDir?: string,
    options?: Partial<SimpleGitOptions>,
    context?: GitExecutionOptions,
  ): SimpleGit;
  execute(request: GitExecutionRequest): Promise<GitProcessReply>;
  execFile(
    args: readonly string[],
    options?: GitExecutionOptions,
  ): Promise<{ stdout: string; stderr: string }>;
}

type ClientFactory = (dir: string, options: Partial<SimpleGitOptions>) => SimpleGit;
type ProcessRunner = typeof runGitProcess;
interface GitExecutionDependencies {
  admission?: GitAdmission;
  clientFactory?: ClientFactory;
  processRunner?: ProcessRunner;
  repositoryOf?: (cwd: string) => Promise<string>;
}

export class GitExecution implements GitExecutionClient {
  readonly admission: GitAdmission;
  private readonly factory: ClientFactory;
  private readonly runner: ProcessRunner;
  private readonly repositoryOf: (cwd: string) => Promise<string>;

  constructor(
    limits: Partial<GitAdmissionLimits> = {},
    dependencies: GitExecutionDependencies = {},
  ) {
    this.admission = dependencies.admission ?? new GitAdmission(limits, processRuntimeOperations);
    this.factory = dependencies.clientFactory ?? ((dir, options) => simpleGit(dir, options));
    this.runner = dependencies.processRunner ?? runGitProcess;
    this.repositoryOf = dependencies.repositoryOf ?? gitRepositoryOf;
  }

  client(
    baseDir = process.cwd(),
    options: Partial<SimpleGitOptions> = {},
    context: GitExecutionOptions = {},
  ): SimpleGit {
    return scheduledGitClient((configuration, invocation) =>
      this.invoke(baseDir, options, context, configuration, invocation),
    );
  }

  async execute(request: GitExecutionRequest): Promise<GitProcessReply> {
    const started = performance.now();
    const cwd = request.cwd ?? process.cwd();
    const repository =
      request.repository ??
      (await this.repositoryOf(
        gitRepositoryLocation(cwd, request.args, request.env ?? process.env),
      ));
    return this.admission.run(
      repository,
      (signal, observation) => this.runner(request, signal, observation),
      this.remainingControl(request, started),
    );
  }

  async execFile(
    args: readonly string[],
    options: GitExecutionOptions = {},
  ): Promise<{ stdout: string; stderr: string }> {
    const result = await this.execute({ ...options, args });
    return { stdout: result.stdout.toString('utf8'), stderr: result.stderr.toString('utf8') };
  }

  private async invoke(
    baseDir: string,
    options: Partial<SimpleGitOptions>,
    context: GitExecutionOptions,
    configuration: GitClientConfiguration,
    invocation: GitClientInvocation,
  ): Promise<unknown> {
    const started = performance.now();
    const environment = configuration.env ?? context.env;
    const rawArgs =
      invocation.method === 'raw' && Array.isArray(invocation.args[0])
        ? invocation.args[0].filter((value): value is string => typeof value === 'string')
        : [];
    const repository =
      context.repository ??
      (await this.repositoryOf(
        gitRepositoryLocation(baseDir, rawArgs, environment ?? process.env),
      ));
    const signals = [context.signal, options.abort].filter(
      (signal): signal is AbortSignal => signal !== undefined,
    );
    const originalSignal = signals.length === 0 ? undefined : AbortSignal.any(signals);
    return this.admission.run(
      repository,
      async (signal, observation) => {
        signal.throwIfAborted();
        const git = this.factory(baseDir, {
          ...options,
          maxConcurrentProcesses: 1,
          abort: signal,
          completion: { onClose: true, onExit: false },
        });
        if (environment !== undefined) git.env(environment);
        git.outputHandler((command, stdout, stderr, args) => {
          observation.spawned(null);
          configuration.outputHandler?.(command, stdout, stderr, args);
        });
        const method: unknown = Reflect.get(git, invocation.method);
        if (typeof method !== 'function') throw new Error('Unsupported Git client method');
        return Reflect.apply(method, git, invocation.args) as Promise<unknown>;
      },
      {
        ...this.remainingControl(context, started),
        ...(originalSignal === undefined ? {} : { signal: originalSignal }),
        operation: context.operation ?? invocation.method,
      },
    );
  }

  private remainingControl(control: GitOperationControl, started: number): GitOperationControl {
    return {
      ...control,
      timeoutMs:
        Math.min(
          control.timeoutMs ?? this.admission.limits.timeoutMs,
          this.admission.limits.timeoutMs,
        ) -
        (performance.now() - started),
    };
  }
}

// Fallback for standalone scripts and legacy constructors. Composition passes
// this same instance explicitly. Creating another client never creates a pool.
export const processGitExecution = new GitExecution();
