// 01-session-resume, Decision 7 and its by-hand run (step 2): `docker compose restart worker`
// must deliver SIGTERM to the node process running worker.ts, so its graceful shutdown parks the
// running step as interrupted and releases the session lease. Through
// `pnpm --filter @rogo/api worker`, pnpm was PID 1: it exited on the signal, its `sh -c` died, and
// the PID namespace went with it before node could run its handler.
//
// What the files must say, read statically (no daemon):
// - the base `api` and `worker` run under Docker's init (tini), which forwards the signal to the
//   process the entrypoint execs and reaps orphaned harness children; `extends` (develop) and the
//   overlays (e2e, prod) inherit it;
// - no package manager sits between PID 1 and node: the base worker execs node itself, the dev
//   image's CMD execs tsx itself, and develop and prod run the built `node …/worker.js`;
// - the 30 s `stop_grace_period` stays on both;
// - the dev image carries procps (`ps`, `pkill`) for the process tree read by hand.

/* eslint-disable security/detect-non-literal-fs-filename -- fixed repo paths */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));

interface ComposeService {
  command?: string[] | string;
  init?: boolean;
  stop_grace_period?: string;
}
interface ComposeFile {
  services: Record<string, ComposeService>;
}

function compose(file: string): ComposeFile {
  return parse(readFileSync(path.join(REPO_ROOT, file), 'utf8'), {
    merge: true,
    // Compose's own merge tags: taken as the plain value they wrap.
    customTags: ['!override', '!reset'].flatMap((tag) => [
      { tag, collection: 'seq' as const },
      { tag, collection: 'map' as const },
      { tag, resolve: (v: string) => v },
    ]),
  }) as ComposeFile;
}

/** The program the container's main process ends up as, once every `exec` in the command ran. */
function finalProgram(command: string[] | string | undefined): string {
  const argv = typeof command === 'string' ? command.split(/\s+/) : (command ?? []);
  if ((argv[0] === 'sh' || argv[0] === '/bin/sh') && argv[1] === '-c') {
    const script = argv[2] ?? '';
    const execd = /(?:^|&&|;)\s*exec\s+(\S+)/.exec(script);
    return execd?.[1] ?? 'sh';
  }
  return argv[0] ?? '';
}

function dockerfileCmd(file: string): string[] {
  const text = readFileSync(path.join(REPO_ROOT, file), 'utf8');
  const line = text.split('\n').find((l) => l.startsWith('CMD '));
  if (!line) throw new Error(`${file} has no CMD`);
  return JSON.parse(line.slice('CMD '.length)) as string[];
}

describe('compose: SIGTERM reaches the api and the worker (01, Decision 7)', () => {
  const base = compose('docker-compose.yml');

  it('runs the base api and worker under Docker init, with the 30 s grace period kept', () => {
    for (const name of ['api', 'worker']) {
      const svc = name === 'api' ? base.services['api'] : base.services['worker'];
      expect(svc?.init, name).toBe(true);
      expect(svc?.stop_grace_period, name).toBe('30s');
    }
  });

  it('execs node for the base worker, with no package manager in front', () => {
    const worker = base.services['worker'];
    expect(finalProgram(worker?.command)).toBe('node');
    expect(JSON.stringify(worker?.command)).not.toMatch(/\bpnpm\b|\bnpm\b/);
    expect(JSON.stringify(worker?.command)).toMatch(/--import tsx src\/worker\.ts/);
  });

  it("execs tsx for the dev api (Dockerfile.dev's CMD), with no package manager in front", () => {
    const cmd = dockerfileCmd('apps/api/Dockerfile.dev');
    expect(finalProgram(cmd)).toMatch(/tsx$/);
    expect(JSON.stringify(cmd)).not.toMatch(/\bpnpm\b|\bnpm\b/);
  });

  it('keeps node as the program for develop and prod workers', () => {
    expect(finalProgram(compose('docker-compose.prod.yml').services['worker']?.command)).toBe(
      'node',
    );
    expect(
      finalProgram(compose('docker-compose.develop.yml').services['worker-develop']?.command),
    ).toBe('node');
    expect(dockerfileCmd('apps/api/Dockerfile')[0]).toBe('node');
  });

  it('ships procps in the dev image', () => {
    const text = readFileSync(path.join(REPO_ROOT, 'apps/api/Dockerfile.dev'), 'utf8');
    const install = text.split('apt-get install')[1]?.split('&&')[0] ?? '';
    expect(install.split(/\s+/)).toContain('procps');
  });
});
