// A fake harness for the leash specs (_plans/mvp-rework/01-session-resume.md, step 5): plain
// JavaScript run with `process.execPath -e`, told what to be by its environment. Every process it
// starts appends `<role>:<pid>` to the pid file, so a spec can watch each one die.
//
//   FAKE_HARNESS_PIDS        the pid file (required)
//   FAKE_HARNESS_IGNORE_TERM 1: the harness ignores SIGTERM (only SIGKILL stops it)
//   FAKE_HARNESS_DESCENDANT  'stay' | 'ignore_term' | 'detached': start one descendant — in the
//                            harness's group (`stay`, `ignore_term`), or one that LEAVES it
//                            (`detached`, its own session) and appends to FAKE_HARNESS_APPEND
//   FAKE_HARNESS_APPEND      a file the detached descendant appends a line to every 50 ms
//   FAKE_HARNESS_STDERR_BYTES write this many bytes to stderr, then exit 0
//   FAKE_HARNESS_EXIT_AFTER  exit after this many ms, with FAKE_HARNESS_EXIT_CODE
//   FAKE_HARNESS_LEADER_EXIT exit at once after starting the descendant (leaving it behind)

import { readFileSync } from 'node:fs';

export const FAKE_HARNESS_SCRIPT = String.raw`'use strict';
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const env = process.env;
const pids = env.FAKE_HARNESS_PIDS;
function note(role, pid) { fs.appendFileSync(pids, role + ':' + pid + '\n'); }
note('harness', process.pid);
if (env.FAKE_HARNESS_IGNORE_TERM === '1') process.on('SIGTERM', () => {});
const descendant = env.FAKE_HARNESS_DESCENDANT;
if (descendant) {
  const body = [
    "const fs = require('node:fs');",
    descendant === 'ignore_term' ? "process.on('SIGTERM', () => {});" : '',
    "fs.appendFileSync(process.env.FAKE_HARNESS_PIDS, 'descendant:' + process.pid + '\\n');",
    descendant === 'detached'
      ? "setInterval(() => fs.appendFileSync(process.env.FAKE_HARNESS_APPEND, 'x\\n'), 50);"
      : 'setInterval(() => {}, 1000);',
  ].join('\n');
  const child = spawn(process.execPath, ['-e', body], {
    stdio: 'ignore',
    detached: descendant === 'detached',
    env,
  });
  child.unref();
}
if (env.FAKE_HARNESS_LEADER_EXIT === '1') {
  setTimeout(() => process.exit(0), 300);
} else if (env.FAKE_HARNESS_STDERR_BYTES) {
  const bytes = Number(env.FAKE_HARNESS_STDERR_BYTES);
  const chunk = 'e'.repeat(1023) + '\n';
  let written = 0;
  const pump = () => {
    while (written < bytes) {
      written += chunk.length;
      if (!process.stderr.write(chunk)) { process.stderr.once('drain', pump); return; }
    }
    // Exit once the last write has left this process: an exit with bytes still queued drops them.
    process.stderr.write('', () => process.exit(0));
  };
  pump();
} else if (env.FAKE_HARNESS_EXIT_AFTER) {
  setTimeout(() => process.exit(Number(env.FAKE_HARNESS_EXIT_CODE || 0)), Number(env.FAKE_HARNESS_EXIT_AFTER));
} else {
  setInterval(() => {}, 1000);
}
`;

export interface NotedPids {
  readonly harness: number[];
  readonly descendant: number[];
}

export function notedPids(file: string): NotedPids {
  let text = '';
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a spec's own temp file.
    text = readFileSync(file, 'utf8');
  } catch {
    text = '';
  }
  const harness: number[] = [];
  const descendant: number[] = [];
  for (const line of text.split('\n')) {
    const [role, pid] = line.split(':');
    if (role === 'harness') harness.push(Number(pid));
    if (role === 'descendant') descendant.push(Number(pid));
  }
  return { harness, descendant };
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Polls until `pred` holds, every 20 ms, for at most `withinMs`; throws naming `what` otherwise.
export async function within(withinMs: number, what: string, pred: () => boolean): Promise<number> {
  const started = Date.now();
  while (!pred()) {
    if (Date.now() - started > withinMs)
      throw new Error(`${what}: not within ${String(withinMs)} ms`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return Date.now() - started;
}

// Kills whatever a spec left alive.
export function killAll(pids: readonly number[]): void {
  for (const pid of pids) {
    if (isAlive(pid)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* gone */
      }
    }
  }
}
