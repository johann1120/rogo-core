// The gate stays fake-only (_plans/fake-only-build-gate.md, Phase 4): a `setupFiles` entry of the
// `default` and `isolated` projects. Every `node:child_process` launcher is replaced, once per
// worker, by one that refuses — so a spec that reaches real git or a real process through an
// adapter built from `src` (no marker in its own text) fails too, not only one that imports
// `child_process` itself. The refusal is also recorded and the file fails in its `afterAll`, so a
// caller that swallows the error ("git missing skips the suite") cannot hide it.
//
// A spec whose subject is the real process belongs in `test/_helpers/real-process-specs.ts` (the
// `real` project, which has no such setup). `ROGO_SPAWN_TRACE=<file>` lets every call through and
// appends one JSON line per call (`{ file, test, fn, command }`) instead — the inventory of Phase 2.
/* eslint-disable security/detect-non-literal-fs-filename -- a trace file the operator names */
/* eslint-disable security/detect-child-process, security/detect-object-injection -- the guard replaces child_process's launchers by name, from a fixed list */
import { appendFileSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { promisify } from 'node:util';

import { afterAll, beforeAll, expect } from 'vitest';

const LAUNCHERS = [
  'spawn',
  'spawnSync',
  'exec',
  'execSync',
  'execFile',
  'execFileSync',
  'fork',
] as const;

type Launcher = (...args: unknown[]) => unknown;

interface GuardState {
  attempts: string[];
}

const STATE = Symbol.for('rogo.test.no-child-process');
const holder = globalThis as unknown as Record<symbol, GuardState | undefined>;
const trace = process.env['ROGO_SPAWN_TRACE'];

function testFile(): string {
  return expect.getState().testPath ?? '<unknown file>';
}

function commandOf(args: unknown[]): string {
  const [command, rest] = args;
  const tail = Array.isArray(rest) ? rest.map(String) : [];
  return [String(command), ...tail].join(' ').slice(0, 200);
}

function install(): GuardState {
  const state: GuardState = { attempts: [] };
  const require = createRequire(import.meta.url);
  const childProcess = require('node:child_process') as Record<string, unknown>;
  const custom = promisify.custom as symbol;
  for (const name of LAUNCHERS) {
    const original = childProcess[name] as Launcher & Record<symbol, Launcher | undefined>;
    const guard =
      (call: Launcher, promised = false): Launcher =>
      (...args: unknown[]) => {
        const command = commandOf(args);
        if (trace !== undefined) {
          const test = expect.getState().currentTestName ?? '<hook>';
          appendFileSync(
            trace,
            `${JSON.stringify({ file: testFile(), test, fn: name, command })}\n`,
          );
          return call(...args);
        }
        const line = `${name}(${command})`;
        state.attempts.push(line);
        const refusal = new Error(
          `no-child-process: ${line} in a gate spec. A spec whose subject is the real process ` +
            'goes in test/_helpers/real-process-specs.ts; anything else uses the port’s fake.',
        );
        if (promised) return Promise.reject(refusal);
        throw refusal;
      };
    const replaced = guard(original) as Launcher & Record<symbol, Launcher>;
    // `promisify(execFile)` / `promisify(exec)` resolve `{ stdout, stderr }` through this symbol.
    const promised = original[custom];
    if (promised !== undefined) replaced[custom] = guard(promised, true);
    childProcess[name] = replaced;
  }
  syncBuiltinESMExports();
  return state;
}

const installed = holder[STATE] ?? install();
holder[STATE] = installed;
const state = installed;

beforeAll(() => {
  state.attempts = [];
});

afterAll(() => {
  if (state.attempts.length === 0) return;
  const attempts = state.attempts;
  state.attempts = [];
  throw new Error(
    `no-child-process: this gate spec started ${attempts.length} child process(es): ${attempts.join('; ')}`,
  );
});
