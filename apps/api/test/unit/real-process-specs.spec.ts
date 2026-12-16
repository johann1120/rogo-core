// The guard of the gate's fake-only rule (_plans/fake-only-build-gate.md, Phase 4):
// `test/_helpers/real-process-specs.ts` names only files that exist, each with its reason, and
// `test/_helpers/no-child-process.ts` is wired into both gate projects and refuses a child process
// here, in the gate. A path that no longer exists would silently drop out of every project; a
// guard that is unwired would let real git back into `pnpm check` unseen.

/* eslint-disable security/detect-non-literal-fs-filename -- repo paths under apps/api */
import { execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

import { describe, expect, it } from 'vitest';

import { REAL_PROCESS_SPEC_REASONS, REAL_PROCESS_SPECS } from '../_helpers/real-process-specs.js';

const API = path.resolve(import.meta.dirname, '../..');

interface GuardState {
  attempts: string[];
}

function guardState(): GuardState {
  const state = (globalThis as unknown as Record<symbol, GuardState | undefined>)[
    Symbol.for('rogo.test.no-child-process')
  ];
  if (state === undefined) throw new Error('no-child-process is not installed in this project');
  return state;
}

describe('real-process specs', () => {
  it('lists only files that exist', () => {
    expect(REAL_PROCESS_SPECS.filter((file) => !existsSync(path.join(API, file)))).toEqual([]);
  });

  it('gives each one the reason the real process is its subject', () => {
    expect(
      Object.entries(REAL_PROCESS_SPEC_REASONS)
        .filter(([, reason]) => reason.trim().length < 10)
        .map(([file]) => file),
    ).toEqual([]);
  });
});

describe('the gate refuses a child process', () => {
  it('is a setup file of both gate projects and of no other', () => {
    const config = readFileSync(path.join(API, 'vitest.config.ts'), 'utf8');
    expect(config).toContain("const NO_CHILD_PROCESS = './test/_helpers/no-child-process.ts';");
    for (const project of ['default', 'isolated']) {
      const block = config.slice(config.indexOf(`name: '${project}',`));
      // Beside the run tool table every process registers (model-step-tools 1.1).
      expect(block.slice(0, block.indexOf('},'))).toContain(
        'setupFiles: [NO_CHILD_PROCESS, RUN_TOOLS],',
      );
    }
  });

  it('throws on every launcher and records it, so a swallowed error still fails the file', async () => {
    if (process.env['ROGO_SPAWN_TRACE'] !== undefined) return;
    const state = guardState();
    try {
      expect(() => execFileSync('git', ['--version'])).toThrow(/no-child-process: execFileSync/);
      expect(() => spawn('true')).toThrow(/no-child-process: spawn/);
      await expect(promisify(execFile)('true')).rejects.toThrow(/no-child-process: execFile/);
      expect(state.attempts).toEqual([
        'execFileSync(git --version)',
        'spawn(true)',
        'execFile(true)',
      ]);
    } finally {
      // These were this spec's own; the file's afterAll fails on any left.
      state.attempts.length = 0;
    }
  });
});
