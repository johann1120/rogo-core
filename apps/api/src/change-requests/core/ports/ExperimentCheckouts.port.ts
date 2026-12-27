export interface ExperimentPlace {
  readonly owner: string;
  readonly seat: string;
  readonly folder: string;
}

export interface ExperimentPin {
  readonly repositoryId: string;
  readonly sha: string;
}

export interface WrittenFile {
  readonly replaced: boolean;
  readonly diff: string | null;
}

export interface ExperimentCheckouts {
  pathOf(place: ExperimentPlace): string;
  open(place: ExperimentPlace, pin: ExperimentPin): Promise<void>;
  write(place: ExperimentPlace, path: string, content: string): Promise<WrittenFile>;
  reset(place: ExperimentPlace, path?: string): Promise<void>;
  // The pictures written in the workspace since `since` (ms), newest first, by absolute path.
  pictures(place: ExperimentPlace, since: number): Promise<string[]>;
  // The folder that holds an owner's workspaces, made when it is not there.
  folderOf(owner: string): Promise<string>;
  remove(owner: string): Promise<void>;
  owners(): Promise<string[]>;
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function assertExperimentName(name: string): string {
  if (!NAME.test(name)) throw new Error(`"${name}" is not a name for an experiment workspace`);
  return name;
}

export function crExperimentsOwner(changeRequestId: string): string {
  return `cr-${changeRequestId}`;
}

export function intakeExperimentsOwner(intakeId: string): string {
  return `intake-${intakeId}`;
}

let _impl: ExperimentCheckouts | undefined;

export function registerExperimentCheckouts(impl: ExperimentCheckouts): void {
  _impl = impl;
}

export function getExperimentCheckouts(): ExperimentCheckouts {
  if (_impl === undefined)
    throw new Error('ExperimentCheckouts not wired. Call wireInfrastructurePorts() first.');
  return _impl;
}

export function findExperimentCheckouts(): ExperimentCheckouts | undefined {
  return _impl;
}

export function resetExperimentCheckouts(): void {
  _impl = undefined;
}
