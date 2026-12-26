import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants, promises as disk } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { tail } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import {
  commandTimeoutMs,
  resolveVerificationCommands,
  verificationLimitsOf,
  verificationSkipReason,
} from '../../src/change-requests/core/domain/verification-policy.js';
import {
  registerVerificationRunner,
  type VerificationCheck,
  type VerificationResult,
  type VerifyOptions,
} from '../../src/change-requests/core/ports/VerificationRunner.port.js';
import {
  failingTestsOf,
  plainOutput,
} from '../../src/change-requests/core/verification/check-failures.js';
import { observeProcessStart } from '../../src/platform/core/ports/RuntimeOperations.port.js';
import { commandKey } from '../../src/shared/core/domain/command-key.js';
import { scrubSecrets } from '../../src/shared/core/domain/secret-scrub.js';

export const checkImage = 'node:24.22.2';
const docker = process.platform === 'darwin' ? '/usr/local/bin/docker' : '/usr/bin/docker';
const excluded = [
  '.git',
  '.env',
  '.env.*',
  '.npmrc',
  '.netrc',
  '.ssh',
  '.aws',
  '.docker',
  '.claude',
  '.codex',
  '*.pem',
  '*.key',
  'node_modules',
  '_rogo/change-requests',
];

function closed(child: ChildProcess) {
  return new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => {
      resolve(code ?? -1);
    });
  });
}

interface SandboxOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export async function runIsolated(
  worktree: string,
  argv: readonly string[],
  options: SandboxOptions = {},
) {
  options.signal?.throwIfAborted();
  const name = `rogo-check-${randomUUID()}`;
  const ms = Math.max(1, Math.min(options.timeoutMs ?? 60_000, 60_000));
  const env = {
    PATH: process.env['PATH'],
    HOME: process.env['HOME'],
    DOCKER_HOST: process.env['DOCKER_HOST'],
  };
  const deadline = AbortSignal.timeout(ms + 10_000);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const container = observeProcessStart('bench', () =>
    spawn(
      docker,
      [
        'run',
        '--rm',
        '-i',
        '--name',
        name,
        '--pull=never',
        '--network=none',
        '--read-only',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges',
        '--user=1000:1000',
        '--pids-limit=128',
        '--memory=768m',
        '--cpus=1',
        '--log-driver=none',
        '--tmpfs=/tmp:rw,nosuid,nodev,size=512m',
        '--env=HOME=/tmp',
        '--env=NPM_CONFIG_OFFLINE=true',
        '--entrypoint=/bin/sh',
        checkImage,
        '-ec',
        'mkdir /tmp/repo; cd /tmp/repo; tar -xf -; exec timeout -k 1 -- "$@" </dev/null',
        'check',
        String(ms / 1000),
        ...argv,
      ],
      { env, signal, stdio: 'pipe' },
    ),
  );
  const source = observeProcessStart('bench', () =>
    spawn('/usr/bin/tar', ['-cf', '-', ...excluded.map((x) => `--exclude=${x}`), '.'], {
      cwd: worktree,
      env: { PATH: env.PATH, COPYFILE_DISABLE: '1' },
      signal,
      stdio: 'pipe',
    }),
  );
  let output = '';
  const append = (chunk: Buffer) => {
    output = tail(output + chunk.toString(), 16_000);
  };
  container.stdout.on('data', append);
  container.stderr.on('data', append);
  source.stderr.resume();
  try {
    const [exitCode, packed] = await Promise.all([
      closed(container),
      closed(source),
      pipeline(source.stdout, container.stdin, { signal }),
    ]);
    if (packed !== 0) throw new Error('Unable to snapshot worktree for isolated check');
    return { exitCode, outputTail: scrubSecrets(plainOutput(output)), timedOut: exitCode === 124 };
  } catch {
    options.signal?.throwIfAborted();
    return {
      exitCode: -1,
      outputTail: deadline.aborted ? 'Replay check timed out' : 'Replay check unavailable',
      timedOut: deadline.aborted,
    };
  } finally {
    source.kill();
    if (container.exitCode === null || signal.aborted) {
      container.kill();
      await Promise.allSettled([
        promisify(execFile)(docker, ['rm', '-f', name], { timeout: 10_000, env }),
      ]);
    }
  }
}

async function scriptsOf(root: string, fs: typeof disk = disk) {
  const file = await fs.open(
    path.join(root, 'package.json'),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('Invalid replay package.json');
    return z
      .object({ scripts: z.record(z.string(), z.string()).default({}) })
      .parse(JSON.parse(await file.readFile('utf8'))).scripts;
  } finally {
    await file.close();
  }
}

async function verify(
  root: string,
  options: VerifyOptions,
  fs: typeof disk = disk,
): Promise<VerificationResult> {
  if (
    options.requiredScripts?.length ||
    options.specManifest?.length ||
    options.invocations?.some((i) => /^format( |$)/.test(i.name))
  )
    throw new Error('Managed checks and formatters are unavailable in replay');
  const files = await fs.readdir(root);
  if (!files.includes('package.json'))
    return { packageManager: null, checks: [], skipped: 'no package.json' };
  let pm: 'pnpm' | 'yarn' | 'npm' = 'npm';
  if (files.includes('pnpm-lock.yaml')) pm = 'pnpm';
  else if (files.includes('yarn.lock')) pm = 'yarn';
  const resolved = resolveVerificationCommands(pm, options, await scriptsOf(root));
  const exclude = options.excludeCommands ?? [];
  const skipped = verificationSkipReason(resolved, [], exclude);
  if (skipped) return { packageManager: pm, checks: [], skipped };
  const blocked = new Set(exclude.map((c) => commandKey(c)));
  const checks: VerificationCheck[] = [];
  for (const cmd of resolved.commands) {
    const argv = [cmd.file, ...cmd.args];
    const command = argv.join(' ');
    if (blocked.has(commandKey(command))) continue;
    const identity = { name: cmd.name, command };
    if (cmd.notRun) {
      checks.push({
        ...identity,
        ok: false,
        exitCode: -1,
        outputTail: cmd.notRun,
        notRun: cmd.notRun,
      });
      continue;
    }
    const result = await runIsolated(root, argv, {
      ...(options.signal && { signal: options.signal }),
      timeoutMs: commandTimeoutMs(cmd, options.limits ?? verificationLimitsOf()),
    });
    checks.push({
      ...identity,
      ...result,
      ok: result.exitCode === 0,
      ...(result.exitCode !== 0 && { failingTests: failingTestsOf(result.outputTail) }),
    });
  }
  return { packageManager: pm, checks };
}

export function installReplayChecks(worktree: string) {
  const runs: (VerificationResult & { image: string })[] = [];
  registerVerificationRunner({
    verify: async (root, options = {}) => {
      if (root !== worktree) throw new Error('Replay verification requires the isolated worktree');
      const result = await verify(root, options);
      runs.push({ ...result, image: checkImage });
      return result;
    },
  });
  return runs;
}
