/* eslint-disable security/detect-non-literal-fs-filename */
import { lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { IGitService } from '../../../../shared/core/ports/GitService.port.js';
import {
  containedWorkspacePath,
  workspaceDirectory,
} from '../../../core/deliverables/workspace-paths.js';
import type {
  ICrWorkspace,
  IWorkspace,
  WorkspaceDescriptor,
} from '../../../core/ports/Workspace.port.js';

export class GitWorkspace implements IWorkspace {
  constructor(private readonly git: Pick<IGitService, 'writeFile'>) {}
  open(cr: WorkspaceDescriptor): ICrWorkspace {
    const directory = workspaceDirectory(cr);
    const target = (relative: string) => {
      containedWorkspacePath(relative);
      return `${directory}/${relative}`;
    };
    const ownFolder = async (relative: string): Promise<string> => {
      let current = await realpath(cr.worktreePath);
      for (const part of target(relative).split('/')) {
        current = path.join(current, part);
        try {
          const entry = await lstat(current);
          if (entry.isSymbolicLink())
            throw new Error('Cannot replace a workspace folder through a symbolic link');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }
      return current;
    };
    return {
      replaceFolder: async (relative, files) => {
        for (const file of files) target(`${relative}/${file.path}`);
        const folder = await ownFolder(relative);
        await rm(folder, { recursive: true, force: true });
        for (const file of files) {
          const full = path.join(folder, file.path);
          await mkdir(path.dirname(full), { recursive: true });
          await writeFile(full, file.content, { flag: 'wx' });
        }
      },
      // Never through a link: the folder must be the worktree's own.
      clear: async () => {
        const root = await realpath(cr.worktreePath);
        const folder = path.join(root, directory);
        try {
          const entry = await lstat(folder);
          if (entry.isSymbolicLink())
            throw new Error('Cannot clear a workspace that is a symbolic link');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
          throw error;
        }
        await rm(folder, { recursive: true, force: true });
      },
      remove: async (relative) => {
        const file = target(relative);
        const root = await realpath(cr.worktreePath);
        let current = root;
        try {
          for (const part of file.split('/')) {
            current = path.join(current, part);
            const entry = await lstat(current);
            if (entry.isSymbolicLink())
              throw new Error('Cannot remove from a workspace through a symbolic link');
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
          throw error;
        }
        await rm(current, { force: true });
      },
      write: async (relative, content) =>
        this.git.writeFile(cr.worktreePath, target(relative), content),
      read: async (relative) => {
        const file = target(relative);
        try {
          const root = await realpath(cr.worktreePath);
          let current = root;
          for (const part of file.split('/')) {
            current = path.join(current, part);
            const entry = await lstat(current);
            if (entry.isSymbolicLink())
              throw new Error('Cannot read workspace through a symbolic link');
          }
          return await readFile(current, 'utf8');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
          throw error;
        }
      },
    };
  }
}
