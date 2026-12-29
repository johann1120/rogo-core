import { mkdtempSync } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { getLogger } from '../../../logger.js';

const PREFIX = 'rogo-run-';
const NAME = /^rogo-run-(\d+)-/;

export interface RunTemp {
  readonly dir: string;
  readonly release: () => Promise<boolean>;
}

async function remove(dir: string): Promise<boolean> {
  try {
    await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    return true;
  } catch (error) {
    getLogger().warn({ err: error, dir }, 'run_temp.unremoved');
    return false;
  }
}

export function openRunTemp(root: string = tmpdir()): RunTemp {
  const dir = mkdtempSync(path.join(root, `${PREFIX}${String(process.pid)}-`));
  let released: Promise<boolean> | undefined;
  return {
    dir,
    release: () => {
      released ??= remove(dir);
      return released;
    },
  };
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

export async function removeAbandonedRunTemps(root: string = tmpdir()): Promise<number> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the process's own temp folder.
  const names = await readdir(root);
  const abandoned = names.filter((name) => {
    const owner = NAME.exec(name)?.[1];
    if (owner === undefined) return false;
    const pid = Number(owner);
    return pid === process.pid || !isRunning(pid);
  });
  const removed = await Promise.all(abandoned.map((name) => remove(path.join(root, name))));
  const count = removed.filter(Boolean).length;
  if (count > 0) getLogger().info({ count }, 'run_temp.abandoned_removed');
  return count;
}
