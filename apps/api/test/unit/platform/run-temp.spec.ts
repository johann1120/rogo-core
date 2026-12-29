/* eslint-disable security/detect-non-literal-fs-filename -- test-owned folder. */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  openRunTemp,
  removeAbandonedRunTemps,
} from '../../../src/shared/infrastructure/process/run-temp.js';

const ENDED_PID = 4_000_001;
const RUNNING_PID = 4_000_002;
let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'run-temp-spec-'));
  vi.spyOn(process, 'kill').mockImplementation((pid) => {
    if (pid === RUNNING_PID) return true;
    throw Object.assign(new Error('gone'), { code: 'ESRCH' });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe('run temp folders', () => {
  it('goes with everything in it on release, and leaves another run alone', async () => {
    const mine = openRunTemp(root);
    const other = openRunTemp(root);
    mkdirSync(path.join(mine.dir, 'gemma-head-abc'));
    writeFileSync(path.join(mine.dir, 'gemma-head-abc', 'file'), 'x');

    await mine.release();
    await mine.release();

    expect(existsSync(mine.dir)).toBe(false);
    expect(existsSync(other.dir)).toBe(true);
  });

  it('removes at start only the folders of processes that have ended', async () => {
    const earlier = openRunTemp(root).dir;
    const ended = path.join(root, `rogo-run-${String(ENDED_PID)}-aaaaaa`);
    const running = path.join(root, `rogo-run-${String(RUNNING_PID)}-bbbbbb`);
    const foreign = path.join(root, 'someone-elses');
    for (const dir of [ended, running, foreign]) mkdirSync(dir);

    expect(await removeAbandonedRunTemps(root)).toBe(2);

    expect([earlier, ended, running, foreign].map((dir) => existsSync(dir))).toEqual([
      false,
      false,
      true,
      true,
    ]);
  });
});
