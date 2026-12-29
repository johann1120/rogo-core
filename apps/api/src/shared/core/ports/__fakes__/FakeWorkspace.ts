import {
  containedWorkspacePath,
  workspaceDirectory,
} from '../../../../change-requests/core/deliverables/workspace-paths.js';
import type {
  ICrWorkspace,
  IWorkspace,
  WorkspaceDescriptor,
} from '../../../../change-requests/core/ports/Workspace.port.js';
import type { IGitService } from '../GitService.port.js';

export class FakeWorkspace implements IWorkspace {
  private readonly files = new Map<string, string>();
  constructor(
    private readonly git?: Pick<IGitService, 'writeFile'> & {
      worktreeFile?(worktreePath: string, relPath: string): string | null;
      dropWorktreeFile?(worktreePath: string, relPath: string): void;
    },
  ) {}
  open(cr: WorkspaceDescriptor): ICrWorkspace {
    const directory = workspaceDirectory(cr);
    const key = (relative: string) => {
      containedWorkspacePath(relative);
      return `${cr.worktreePath}/${directory}/${relative}`;
    };
    return {
      // What this workspace wrote, else what git wrote there (a person's file in their worktree).
      read: (relative) =>
        Promise.resolve(
          this.files.get(key(relative)) ??
            this.git?.worktreeFile?.(cr.worktreePath, `${directory}/${relative}`) ??
            null,
        ),
      remove: (relative) => {
        this.files.delete(key(relative));
        this.git?.dropWorktreeFile?.(cr.worktreePath, `${directory}/${relative}`);
        return Promise.resolve();
      },
      clear: () => {
        const prefix = `${cr.worktreePath}/${directory}/`;
        for (const file of this.files.keys()) if (file.startsWith(prefix)) this.files.delete(file);
        return Promise.resolve();
      },
      replaceFolder: async (relative, files) => {
        const folder = `${key(relative)}/`;
        for (const file of files) key(`${relative}/${file.path}`);
        for (const held of this.files.keys())
          if (held.startsWith(folder)) {
            this.files.delete(held);
            this.git?.dropWorktreeFile?.(cr.worktreePath, held.slice(cr.worktreePath.length + 1));
          }
        for (const file of files) {
          const content = file.content.toString('utf8');
          await this.git?.writeFile(
            cr.worktreePath,
            `${directory}/${relative}/${file.path}`,
            content,
          );
          this.files.set(`${folder}${file.path}`, content);
        }
      },
      write: async (relative, content) => {
        const file = key(relative);
        await this.git?.writeFile(cr.worktreePath, `${directory}/${relative}`, content);
        this.files.set(file, content);
      },
    };
  }
}
