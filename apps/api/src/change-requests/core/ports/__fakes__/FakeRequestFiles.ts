import type {
  ChangeRequestFolder,
  FilesRefreshed,
  RequestFiles,
  RunningWithoutFiles,
} from '../RequestFiles.port.js';

export class FakeRequestFiles implements RequestFiles {
  readonly placed: string[] = [];
  readonly released: string[] = [];
  running: RunningWithoutFiles[] = [];

  recordAtStart(): Promise<void> {
    return Promise.resolve();
  }

  refresh(): Promise<FilesRefreshed> {
    return Promise.resolve({ files: [], added: [], removed: [] });
  }

  place(cr: ChangeRequestFolder): Promise<void> {
    this.placed.push(cr.id);
    return Promise.resolve();
  }

  release(changeRequestId: string): Promise<void> {
    this.released.push(changeRequestId);
    return Promise.resolve();
  }

  lacking(): Promise<RunningWithoutFiles[]> {
    return Promise.resolve(this.running);
  }
}
