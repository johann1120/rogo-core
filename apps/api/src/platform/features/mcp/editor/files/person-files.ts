import { type FileHandle, open, rm, stat } from 'node:fs/promises';
import path from 'node:path';

import { BridgeToolError } from '../bridge.js';
import { type LocalFile, localFile } from './local-files.js';

export interface PersonFiles {
  read(named: string): Promise<LocalFile>;
  save(named: string, filename: string, content: Buffer): Promise<string>;
}

async function isFolder(target: string): Promise<boolean> {
  try {
    const stats = await stat(target);
    return stats.isDirectory();
  } catch {
    // silent-catch-ok: nothing there yet is the usual case, and the save says when it cannot write
    return false;
  }
}

async function openNew(target: string): Promise<FileHandle> {
  try {
    return await open(target, 'wx');
  } catch (error) {
    const { code } = error as { code?: string };
    if (code === 'EEXIST')
      throw new BridgeToolError('EXISTS', `${target} is there already. Name another path.`);
    throw new BridgeToolError('NOT_SAVED', `${target} cannot be written (${code ?? 'unknown'}).`);
  }
}

async function saveNew(target: string, content: Buffer): Promise<void> {
  const handle = await openNew(target);
  try {
    await handle.writeFile(content);
  } catch (error) {
    await rm(target, { force: true });
    throw error;
  } finally {
    await handle.close();
  }
}

export const filesHere: PersonFiles = {
  read: localFile,
  save: async (named, filename, content) => {
    if (!path.isAbsolute(named))
      throw new BridgeToolError('VALIDATION_FAILED', '`path` is the full path, from the root.');
    const target = (await isFolder(named)) ? path.join(named, filename) : path.resolve(named);
    await saveNew(target, content);
    return target;
  },
};
