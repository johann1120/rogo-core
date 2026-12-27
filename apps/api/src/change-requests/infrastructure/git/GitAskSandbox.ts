/* eslint-disable security/detect-non-literal-fs-filename -- The git service issues every root and relative edits use the shared confined writer. */
import { constants } from 'node:fs';
import { cp, lstat, mkdir, readdir, readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import { isRecord } from '@rogo/api-schemas/primitives';
import { isInsideRoot } from '../../../shared/core/domain/fs-paths.js';
import { scrubSecrets } from '../../../shared/core/domain/secret-scrub.js';
import { specPathProblem } from '../../../shared/core/domain/spec-path.js';
import type { IGitService } from '../../../shared/core/ports/GitService.port.js';
import { masked } from '../../core/domain/repo-env.js';
import type {
  AskFormatRequest,
  AskFormatResult,
  AskSandboxLease,
  AskSandboxProcessResult,
  AskSandboxRequest,
  AskSandboxResult,
  IAskFormatter,
  IAskSandbox,
  IAskSandboxRuntime,
} from '../../core/ports/AskWorkspace.port.js';
import { contentsOfEdits } from '../../core/scope/exact-edits.js';
import { readAskWorkspaceFile, writeAskWorkspaceFile } from './ask-workspace-files.js';
import { prepareRepoEnv, type RepoEnvResolver } from './repo-env.js';

export interface GitAskSandboxDeps {
  readonly git: Pick<
    IGitService,
    'openLookOnlyCopy' | 'removeLookOnlyCopy' | 'lookOnlyCopyChanges' | 'resolveWorktreePath'
  >;
  readonly runtime: IAskSandboxRuntime;
  readonly supervisorScript: string;
  readonly environment: RepoEnvResolver;
  readonly packageManagerCache?: string | null;
  readonly objectsDirectory: (repositoryId: string) => Promise<string>;
  readonly lease: (key: string, signal?: AbortSignal) => Promise<AskSandboxLease>;
}

async function prepareDestination(preparedRoot: string, prepared: string) {
  await mkdir(path.dirname(prepared), { recursive: true });
  const parent = await realpath(path.dirname(prepared));
  if (!isInsideRoot(await realpath(preparedRoot), parent, { rootCounts: true }))
    throw new Error('Dependencies escape the experiment copy.');
  if (
    await lstat(prepared).then(
      () => true,
      (error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw error;
      },
    )
  )
    throw new Error('Dependency destination already exists.');
}

async function dependencyMounts(
  root: string,
  preparedRoot: string,
): Promise<{ source: string; target: string }[]> {
  const mounts: { source: string; target: string }[] = [];
  const canonical = await realpath(root);
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.isSymbolicLink()) continue;
      const child = path.join(directory, entry.name);
      if (!entry.isDirectory()) continue;
      if (entry.name === 'node_modules') {
        const source = await realpath(child);
        if (!isInsideRoot(canonical, source, { rootCounts: false }))
          throw new Error('Dependencies escape the CR worktree.');
        const relative = path.relative(canonical, child);
        const prepared = path.join(preparedRoot, relative);
        await prepareDestination(preparedRoot, prepared);
        // A private copy prevents a Unix socket/FIFO or concurrent mutation in live dependencies
        // from becoming a channel out of the sandbox. Reflinks are copies, never shared writes.
        await cp(source, prepared, {
          recursive: true,
          dereference: false,
          verbatimSymlinks: true,
          mode: constants.COPYFILE_FICLONE,
          filter: async (entry) => {
            const info = await lstat(entry);
            if (!info.isDirectory() && !info.isFile() && !info.isSymbolicLink())
              throw new Error('Dependencies contain a special filesystem object.');
            return true;
          },
        });
        mounts.push({ source: prepared, target: `/work/${relative.split(path.sep).join('/')}` });
      } else {
        await walk(child);
      }
    }
  };
  await walk(canonical);
  return mounts;
}

function specCommand(
  pkg: Record<string, unknown>,
  request: AskSandboxRequest,
  argv: readonly string[],
) {
  if (
    !request.runPretest ||
    !isRecord(pkg['scripts']) ||
    typeof pkg['scripts']['pretest'] !== 'string'
  )
    return argv;
  return ['/bin/sh', '-ec', 'npm run pretest && exec "$@"', '--', ...argv];
}

async function packageCommand(
  copyPath: string,
  request: AskSandboxRequest,
): Promise<readonly string[]> {
  const pkg: unknown = JSON.parse(await readFile(path.join(copyPath, 'package.json'), 'utf8'));
  if (!isRecord(pkg)) throw new Error('The repository has no package manifest.');
  if (request.script !== undefined) {
    if (!isRecord(pkg['scripts']) || typeof pkg['scripts'][request.script] !== 'string')
      throw new Error(`The repository has no script ${request.script}.`);
    return ['npm', 'run', request.script];
  }
  const spec = request.specPath ?? '';
  if (specPathProblem(spec, null) !== null)
    throw new Error('Name one normalized repository spec path.');
  const resolved = await realpath(path.join(copyPath, spec));
  if (!isInsideRoot(await realpath(copyPath), resolved, { rootCounts: false }))
    throw new Error('The spec points outside its copy.');
  const vitest = path.join(copyPath, 'node_modules', '.bin', 'vitest');
  const playwright = path.join(copyPath, 'node_modules', '.bin', 'playwright');
  // Paths are resolved inside the container after the read-only dependency mounts are attached.
  // The package's declared devDependency decides the runner; never pass a path as a shell command.
  const dependencies = {
    ...(isRecord(pkg['dependencies']) ? pkg['dependencies'] : {}),
    ...(isRecord(pkg['devDependencies']) ? pkg['devDependencies'] : {}),
  };
  if (dependencies['vitest'] !== undefined)
    return specCommand(pkg, request, [vitest.replace(copyPath, '/work'), 'run', spec]);
  if (dependencies['@playwright/test'] !== undefined)
    return specCommand(pkg, request, [playwright.replace(copyPath, '/work'), 'test', spec]);
  throw new Error(
    'A spec needs a repository-declared Vitest or Playwright runner; use its script otherwise.',
  );
}

// One sandbox run's copy and container setup, shared by a check (`run`) and a format (`format`).
interface CopyRun {
  readonly copyPath: string;
  readonly copyMs: number;
  readonly secrets: readonly string[];
  // One container in the copy, the run's lease held; its name is the run's, suffixed.
  exec(
    suffix: string,
    command: readonly string[],
    timeoutMs: number,
  ): Promise<AskSandboxProcessResult>;
}

async function screenshotIn(copyPath: string) {
  const file = path.join(copyPath, 'review.png');
  const stat = await lstat(file).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  });
  if (!stat) return {};
  if (!stat.isFile() || stat.size > 1024 * 1024)
    throw new Error('Expected review.png to be a regular PNG up to 1 MiB.');
  const data = await readFile(file, { flag: constants.O_RDONLY | constants.O_NOFOLLOW });
  if (!data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
    throw new Error('Invalid review.png');
  return { screenshotPng: data.toString('base64') };
}

export class GitAskSandbox implements IAskSandbox, IAskFormatter {
  constructor(private readonly deps: GitAskSandboxDeps) {}

  async run(request: AskSandboxRequest, signal?: AbortSignal): Promise<AskSandboxResult> {
    return await this.inCopy(request, signal, async (run, copy) => {
      const { head, tree } = copy.start;
      // Whole contents, or exact replacements planned on the copy (7.1), all or none.
      const contents = await contentsOfEdits(request.edits, (rel) =>
        readAskWorkspaceFile(run.copyPath, rel),
      );
      for (const edit of contents)
        await writeAskWorkspaceFile(run.copyPath, edit.path, edit.content);
      const command = await packageCommand(run.copyPath, request);
      const result = await run.exec('', command, request.timeoutMs);
      const changes = await this.deps.git.lookOnlyCopyChanges(copy);
      return {
        ...result,
        output: scrubSecrets(masked(result.output, run.secrets)),
        snapshot: { head, tree },
        copyMs: run.copyMs,
        changes: changes.paths,
        ...(request.screenshot && (await screenshotIn(run.copyPath))),
      };
    });
  }

  /**
   * The repository's fix commands on a hotfix's files (7.2): the files written into a disposable
   * copy, each command run there on them in turn (stopping at the first that fails), and the files
   * read back as the commands left them. Nothing touches the hotfix branch.
   */
  async format(request: AskFormatRequest, signal?: AbortSignal): Promise<AskFormatResult> {
    return await this.inCopy(request, signal, async (run) => {
      for (const file of request.files)
        await writeAskWorkspaceFile(run.copyPath, file.path, file.content);
      const paths = request.files.map((file) => file.path);
      let failed: AskFormatResult['failed'] = null;
      for (const [index, command] of request.commands.entries()) {
        const argv = command.split(/\s+/u).filter((part) => part !== '');
        if (argv.length === 0) continue;
        const result = await run.exec(
          `-fmt${String(index + 1)}`,
          [...argv, ...paths],
          request.timeoutMs,
        );
        if (result.exitCode !== 0 || result.timedOut) {
          failed = {
            command,
            exitCode: result.exitCode,
            timedOut: result.timedOut,
            output: scrubSecrets(masked(result.output, run.secrets)),
          };
          break;
        }
      }
      const files: { path: string; content: string }[] = [];
      for (const file of request.files)
        files.push({
          path: file.path,
          content: (await readAskWorkspaceFile(run.copyPath, file.path)) ?? file.content,
        });
      return { files, failed };
    });
  }

  private async inCopy<T>(
    scope: Pick<AskSandboxRequest, 'repositoryId' | 'changeRequestId' | 'conversationId' | 'jobId'>,
    signal: AbortSignal | undefined,
    work: (run: CopyRun, copy: Awaited<ReturnType<IGitService['openLookOnlyCopy']>>) => Promise<T>,
  ): Promise<T> {
    signal?.throwIfAborted();
    const lease = await this.deps.lease(`ask-sandbox:${scope.changeRequestId}`, signal);
    const name = `rogo-ask-${scope.jobId}`;
    const label = `${scope.conversationId}:${scope.jobId}`;
    let copy: Awaited<ReturnType<IGitService['openLookOnlyCopy']>> | undefined;
    const created: string[] = [];
    let outcome: { ok: true; result: T } | { ok: false; error: unknown };
    try {
      await lease.assertHeld();
      const image = await this.deps.runtime.image();
      const started = performance.now();
      copy = await this.deps.git.openLookOnlyCopy(
        scope.repositoryId,
        scope.changeRequestId,
        scope.jobId,
      );
      const opened = copy;
      const copyMs = Math.round(performance.now() - started);
      const live = await this.deps.git.resolveWorktreePath(
        scope.repositoryId,
        scope.changeRequestId,
      );
      const dependencies = await dependencyMounts(
        live,
        this.deps.runtime.inlineDependencies
          ? opened.path
          : path.join(opened.path, '.git', 'rogo-ask-dependencies'),
      );
      const source = await this.deps.environment(scope.changeRequestId);
      const prepared = await prepareRepoEnv(opened.path, source, {
        PATH: '/usr/local/bin:/usr/bin:/bin',
        HOME: '/tmp',
        TMPDIR: '/tmp',
        LANG: 'C.UTF-8',
      });
      const environment = Object.fromEntries(
        Object.entries(prepared.env).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      );
      // Scripts commonly call pnpm. Copy only Corepack's public package-manager cache, never a
      // home directory or its credentials. Disabled network keeps an uncached manager fail-closed.
      const managerCache =
        this.deps.packageManagerCache === undefined
          ? (process.env['COREPACK_HOME'] ?? path.join(homedir(), '.cache', 'node', 'corepack'))
          : this.deps.packageManagerCache;
      const tools = path.join(opened.path, '.git', 'rogo-ask-tools', 'corepack');
      try {
        const cached = managerCache === null ? null : await lstat(managerCache);
        if (managerCache !== null && cached?.isDirectory()) {
          await mkdir(path.dirname(tools), { recursive: true });
          await cp(managerCache, tools, { recursive: true, dereference: false });
          environment['COREPACK_HOME'] = '/work/.git/rogo-ask-tools/corepack';
        }
      } catch (error) {
        // silent-catch-ok: no Corepack cache means npm-only scripts still run; no dependency installation is attempted outside the sandbox
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      environment['COREPACK_ENABLE_NETWORK'] = '0';
      environment['CI'] = 'true';
      const objects = await realpath(await this.deps.objectsDirectory(scope.repositoryId));
      const run: CopyRun = {
        copyPath: opened.path,
        copyMs,
        secrets: prepared.secrets,
        exec: async (suffix, command, timeoutMs) => {
          await lease.assertHeld();
          created.push(`${name}${suffix}`);
          return await this.deps.runtime.execute(
            {
              image,
              name: `${name}${suffix}`,
              label,
              copyPath: opened.path,
              readOnlyMounts: [...dependencies, { source: objects, target: objects }],
              environment,
              command,
              supervisorScript: this.deps.supervisorScript,
              timeoutMs,
            },
            lease,
            signal,
          );
        },
      };
      outcome = { ok: true, result: await work(run, opened) };
    } catch (error) {
      outcome = { ok: false, error };
    }
    // Cleanup runs before either result is delivered. It can supersede a failed run only when
    // we cannot prove the child dead; the copy stays and the unclean lease expires in that case.
    await this.cleanup(created, label, copy, lease);
    if (!outcome.ok) throw outcome.error;
    return outcome.result;
  }

  private async cleanup(
    created: readonly string[],
    label: string,
    copy: Awaited<ReturnType<IGitService['openLookOnlyCopy']>> | undefined,
    lease: AskSandboxLease,
  ): Promise<void> {
    try {
      for (const container of created) await this.deps.runtime.cleanup(container, label);
      if (copy !== undefined) await this.deps.git.removeLookOnlyCopy(copy);
      await lease.release();
    } catch (error) {
      await lease.expireNow();
      throw error;
    }
  }
}
