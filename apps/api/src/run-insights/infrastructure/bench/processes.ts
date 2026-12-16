// What the bench runner sees of the processes beside the api (post-deploy-bench 3.1, 3.4): the
// command lines of the container's processes, read from `/proc` (the api, a `docker exec`'d
// `cr-test` and the bench's own children share one PID namespace), and a signal to a process group.
// Where there is no `/proc` (a mac running the specs) nothing is seen, and nothing is busy.

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { BenchAdmissionProbe } from '../../core/bench/runs/bench-runs.js';

export interface BenchProcesses {
  /** Every process's command line (its arguments joined by spaces), by pid. */
  list(): Promise<Map<number, string>>;
  /** One process's command line; null when it is gone or cannot be read. */
  commandOf(pid: number): Promise<string | null>;
  /** Signals a process group (the bench child is its leader); false when it is gone. */
  signalGroup(pgid: number, signal: NodeJS.Signals): boolean;
}

export class ProcBenchProcesses implements BenchProcesses {
  constructor(private readonly proc = '/proc') {}

  async list(): Promise<Map<number, string>> {
    const out = new Map<number, string>();
    let names: string[];
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      names = await readdir(this.proc);
    } catch {
      // silent-catch-ok: no /proc (not Linux): no process is seen.
      return out;
    }
    for (const name of names) {
      if (!/^\d+$/.test(name)) continue;
      const pid = Number(name);
      const command = await this.commandOf(pid);
      if (command !== null) out.set(pid, command);
    }
    return out;
  }

  async commandOf(pid: number): Promise<string | null> {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      const raw = await readFile(path.join(this.proc, String(pid), 'cmdline'), 'utf8');
      const command = raw.split('\0').filter(Boolean).join(' ');
      return command === '' ? null : command;
    } catch {
      // silent-catch-ok: the process ended between the listing and the read.
      return null;
    }
  }

  signalGroup(pgid: number, signal: NodeJS.Signals): boolean {
    try {
      process.kill(-pgid, signal);
      return true;
    } catch {
      // silent-catch-ok: ESRCH — the group is gone, which is what a stop wants.
      return false;
    }
  }
}

// A harness run on the stack: `cr-test` or `cr-drive` started by a person (a bench's own children
// carry `--bench-run`), or a design bench this api did not start.
const HARNESS = /scripts\/cr-(?:test|drive)\.ts\b/;
const BENCH = /scripts\/design-bench\.ts\b/;

/** Why the stack is busy for a bench, from its processes' command lines; null when it is not. */
export function busyReasonOf(
  commands: ReadonlyMap<number, string>,
  own: ReadonlySet<number>,
): string | null {
  for (const [pid, command] of commands) {
    if (own.has(pid)) continue;
    if (HARNESS.test(command) && !command.includes('--bench-run')) {
      return `a ${command.includes('cr-drive') ? 'cr:drive' : 'cr:test'} run is going (pid ${String(pid)})`;
    }
    if (BENCH.test(command) && !command.includes('--compare') && command.includes('--run-id')) {
      return `a design bench this api did not start is going (pid ${String(pid)})`;
    }
  }
  return null;
}

/** The admission probe over `/proc`; `own` answers the pids of the runner's own children. */
export class ProcAdmissionProbe implements BenchAdmissionProbe {
  constructor(
    private readonly processes: BenchProcesses,
    private readonly own: () => ReadonlySet<number>,
  ) {}

  async busy(): Promise<string | null> {
    return busyReasonOf(await this.processes.list(), this.own());
  }
}
