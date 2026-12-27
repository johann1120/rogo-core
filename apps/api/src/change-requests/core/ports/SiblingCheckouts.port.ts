export interface SiblingPin {
  readonly repositoryId: string;
  readonly sha: string;
}

export interface SiblingDir {
  readonly repositoryId: string;
  readonly path: string;
}

export interface SiblingCheckouts {
  prepare(
    changeRequestId: string,
    pins: readonly SiblingPin[],
  ): Promise<{ readonly dirs: readonly SiblingDir[] }>;
  release(changeRequestId: string): Promise<void>;
}

let _impl: SiblingCheckouts | undefined;

export function registerSiblingCheckouts(impl: SiblingCheckouts): void {
  _impl = impl;
}

export function getSiblingCheckouts(): SiblingCheckouts {
  if (!_impl) {
    throw new Error('SiblingCheckouts not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetSiblingCheckouts(): void {
  _impl = undefined;
}
