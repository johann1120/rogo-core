// A projection of one CR folder. Durable facts remain in CrState and retained documents.
export interface WorkspaceDescriptor {
  worktreePath: string;
  // Absolute, or repository relative; always exactly one CR folder.
  crDocsDir: string;
}
export interface WorkspaceFile {
  readonly path: string;
  readonly content: Buffer;
}
export interface ICrWorkspace {
  read(path: string): Promise<string | null>;
  write(path: string, content: string): Promise<void>;
  // One file removed from the worktree's CR folder; absent is fine.
  remove(path: string): Promise<void>;
  replaceFolder(path: string, files: readonly WorkspaceFile[]): Promise<void>;
  // The whole CR folder removed from the worktree, before it is written again from the store
  // (`ICrFolderExport.materialize`).
  clear(): Promise<void>;
}
export interface IWorkspace {
  open(cr: WorkspaceDescriptor): ICrWorkspace;
}
let implementation: IWorkspace | undefined;
export function registerWorkspace(value: IWorkspace): void {
  implementation = value;
}
export function getWorkspace(): IWorkspace {
  if (implementation === undefined) throw new Error('IWorkspace not wired');
  return implementation;
}
export function resetWorkspace(): void {
  implementation = undefined;
}
