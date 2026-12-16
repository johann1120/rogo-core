// A Docker container is the confined execution boundary. The existing process leash runs as its
// PID 1, fed only renewed lease grants over stdin; EOF/deadline kills its process group. No host
// socket, host network, capabilities, Rogo environment or writable mount outside the copy.
import { spawn } from 'node:child_process';
import { observeProcessStart } from '../../../platform/core/ports/RuntimeOperations.port.js';
import type {
  AskSandboxContainer,
  AskSandboxLease,
  AskSandboxProcessResult,
} from '../../core/ports/AskWorkspace.port.js';

const OUTPUT_LIMIT = 64_000;

function completedExitCode(raw: number, timedOut: boolean, aborted: boolean): number {
  if (timedOut) return 124;
  if (aborted) return 130;
  return raw;
}

function mountArgument(source: string, target: string, readOnly: boolean): string {
  if (
    [source, target].some(
      (value) => value.includes(',') || value.includes('\n') || value.includes('\0'),
    )
  )
    throw new Error('Unsafe sandbox mount path.');
  return `type=bind,src=${source},dst=${target}${readOnly ? ',readonly' : ''}`;
}

export function askSandboxDockerArgs(
  input: AskSandboxContainer,
  _grantMs: number,
  ladderMs: number,
): string[] {
  return [
    'run',
    '--rm',
    '--interactive',
    '--pull=never',
    '--name',
    input.name,
    '--label',
    `rogo.ask-sandbox=${input.label}`,
    '--network=none',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--pids-limit=128',
    '--memory=2g',
    '--cpus=2',
    '--user=1000:1000',
    '--tmpfs',
    '/tmp:rw,nosuid,nodev,size=536870912,mode=1777',
    '--mount',
    mountArgument(input.copyPath, '/work', false),
    ...input.readOnlyMounts.flatMap(({ source, target }) => [
      '--mount',
      mountArgument(source, target, true),
    ]),
    ...Object.entries(input.environment).flatMap(([key, value]) => ['--env', `${key}=${value}`]),
    '--workdir=/work',
    '--entrypoint=/bin/sh',
    input.image,
    '-c',
    String.raw`script=$1; ladder=$2; shift 2; printf "rogo-ask-ready\n" >&2; IFS= read -r grant || exit 1; exec 3<&0; exec </dev/null; exec node -e "$script" -- "$ladder" "$grant" "$@"`,
    '--',
    input.supervisorScript,
    String(ladderMs),
    ...input.command,
  ];
}

export async function runAskSandboxContainer(
  input: AskSandboxContainer,
  lease: AskSandboxLease,
  signal?: AbortSignal,
): Promise<AskSandboxProcessResult> {
  signal?.throwIfAborted();
  await lease.assertHeld();
  const child = observeProcessStart('ask.sandbox', () =>
    spawn(
      '/usr/local/bin/docker',
      askSandboxDockerArgs(input, lease.currentGrantMs(), lease.timings.ladderMs),
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        // If the Docker client itself stalls, close its grant stream too. The container's own
        // supervisor and label-checked cleanup still prove death before any copy is removed.
        timeout: input.timeoutMs + lease.timings.ladderMs + 5000,
        killSignal: 'SIGKILL',
      },
    ),
  );
  let output = '';
  let truncated = false;
  let timedOut = false;
  const append = (chunk: Buffer): void => {
    const text = chunk.toString('utf8');
    if (output.length + text.length > OUTPUT_LIMIT) truncated = true;
    output = (output + text).slice(0, OUTPUT_LIMIT);
  };
  child.stdout.on('data', append);
  // A broken stdin means the supervisor is gone; exit/error below carries the result.
  child.stdin.on('error', () => {
    /* no grant can revive an exited supervisor */
  });
  const control = (line: string): void => {
    if (!child.stdin.destroyed) child.stdin.write(`${line}\n`);
  };
  let ready = false;
  let stderr = '';
  const unsubscribe = lease.onGrant((ms) => {
    if (ready) control(String(Math.max(0, Math.floor(ms))));
  });
  const stop = (): void => {
    control('kill');
    child.stdin.end();
  };
  child.stderr.on('data', (chunk: Buffer) => {
    append(chunk);
    if (ready) return;
    stderr = (stderr + chunk.toString('utf8')).slice(-1000);
    if (stderr.includes('rogo-ask-ready\n')) {
      // Docker startup can be slow. No repository process starts until the worker proves a
      // current lease AFTER the container is ready, then sends a fresh first grant.
      void lease
        .assertHeld()
        .then(() => {
          if (lease.lost.aborted || signal?.aborted) {
            stop();
            return;
          }
          ready = true;
          control(String(Math.max(0, Math.floor(lease.currentGrantMs()))));
        })
        .catch(() => {
          // silent-catch-ok: a failed lease proof must stop the sandbox; the lease holder records its failure
          stop();
        });
    }
  });
  lease.lost.addEventListener('abort', stop, { once: true });
  signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, input.timeoutMs);
  const exited = new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => {
      resolve(code ?? 1);
    });
  });
  lease.adopt(exited);
  try {
    if (lease.lost.aborted || signal?.aborted) stop();
    const rawExitCode = await exited;
    // A container's PID 1 may exit cleanly after its supervised command was killed. The
    // driver's own interruption decision takes precedence: an aborted check never passes.
    const exitCode = completedExitCode(
      rawExitCode,
      timedOut,
      lease.lost.aborted || signal?.aborted === true,
    );
    return { exitCode, output, truncated, timedOut };
  } finally {
    clearTimeout(timer);
    unsubscribe();
    lease.lost.removeEventListener('abort', stop);
    signal?.removeEventListener('abort', stop);
    child.stdin.end();
  }
}
