// The code an intake's analyst reads (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e): every repository of the work item, each at a commit pinned when
// the intake started, checked out read-only side by side under one root that
// is the session's working directory and holds nothing else.
//
// Checkouts live only while the session does: released when it parks or
// closes, prepared again at the same commits when it opens again. What is
// open is the service's to say; `sweep` removes what any other intake left.

export interface RepositoryPin {
  repositoryId: string;
  sha: string;
}

export interface IntakeCheckoutDir {
  repositoryId: string;
  // The folder's name under the root: the repository's name, made safe for a
  // path and unique among the intake's repositories.
  name: string;
  path: string;
}

// A file the analyst reads beside the code: `name` is a plain file name (`<id8>-<safe name>`).
export interface IntakeFile {
  name: string;
  content: Buffer | readonly { readonly path: string; readonly content: Buffer }[];
}

// The folder under the root the files go in.
export const INTAKE_FILES_DIR = '_attachments';

export interface PreparedCheckouts {
  // The session's working directory.
  root: string;
  // In the order the pins were given.
  dirs: IntakeCheckoutDir[];
  // Each file's path, in the order given.
  files: string[];
}

export interface BaseMovement {
  repositoryId: string;
  // Commits on the default branch since the pinned one.
  commits: number;
}

export interface IntakeCheckouts {
  // Each repository's default branch head as origin has it now: fetched first.
  pin(repositories: readonly { repositoryId: string }[]): Promise<RepositoryPin[]>;
  // A detached checkout per pin at its commit, none of it writable, and
  // nothing else under the root: a checkout at another commit is made again,
  // one of a repository not given is removed. Idempotent. Refuses an intake
  // id or a repository name that would put a folder outside the root.
  // `files` — the work item's attached files (_plans/target-chat-and-attachments.md, 2.5) — are
  // written under `<root>/_attachments/` while the root is writable, read-only like the rest,
  // and made again whenever they are given (`[]`: no such folder). Not given — the submit gate's
  // and a conversion's prepare — the folder stays as it is.
  prepare(
    intakeId: string,
    pins: readonly RepositoryPin[],
    files?: readonly IntakeFile[],
  ): Promise<PreparedCheckouts>;
  // Removes the root and every checkout under it. Nothing prepared is no-op.
  release(intakeId: string): Promise<void>;
  // How far each default branch has moved since its pin, as origin has it
  // now: fetched first.
  behind(pins: readonly RepositoryPin[]): Promise<BaseMovement[]>;
  // Releases every intake with checkouts that is not in `openIntakeIds`;
  // returns the ids it released.
  sweep(openIntakeIds: readonly string[]): Promise<string[]>;
}

let _impl: IntakeCheckouts | undefined;

export function registerIntakeCheckouts(impl: IntakeCheckouts): void {
  _impl = impl;
}

export function getIntakeCheckouts(): IntakeCheckouts {
  if (!_impl) {
    throw new Error('IntakeCheckouts not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetIntakeCheckouts(): void {
  _impl = undefined;
}
