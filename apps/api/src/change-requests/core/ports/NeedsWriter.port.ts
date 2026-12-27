export interface NeedsWriterScope {
  readonly intakeId: string;
  readonly repositoryId?: string;
}

export type NeedsWriterUnavailable = 'no_agent' | 'not_logged_in' | 'busy' | 'unavailable';

export class NeedsWriterUnavailableError extends Error {
  constructor(
    readonly reason: NeedsWriterUnavailable,
    readonly detail: string,
  ) {
    super(detail);
    this.name = 'NeedsWriterUnavailableError';
  }
}

export interface NeedsWriter {
  write(prompt: string, scope: NeedsWriterScope): Promise<string>;
}

let _impl: NeedsWriter | undefined;

export function registerNeedsWriter(impl: NeedsWriter): void {
  _impl = impl;
}

export function getNeedsWriter(): NeedsWriter {
  if (!_impl) {
    throw new Error('NeedsWriter not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetNeedsWriter(): void {
  _impl = undefined;
}
