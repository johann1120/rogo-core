// The Run Recorder's harness transcripts through the CR store (_plans/one-cr-store.md 7.3): the files
// the store copied when the attempt's run ended (`ICrStore.transcripts`, `change_requests.cr_transcripts`),
// never the harness's own files. An attempt with no copy of the session asked for — a worker killed
// before its copy and not swept yet, a run from before the store kept them — is copied first
// (`copy`), then read; the harness's files are read only by that copy.

import path from 'node:path';

import type { ICrStore } from '../../../../../change-requests/core/ports/CrStore.port.js';
import type {
  HarnessTranscripts,
  TranscriptFile,
  TranscriptRead,
  TranscriptSource,
} from '../../../../core/run-record/ports/HarnessTranscripts.port.js';

export interface CrStoreHarnessTranscriptsDeps {
  readonly store: () => ICrStore;
  // Copies the attempt's ended sessions not copied yet.
  readonly copy: (changeRequestId: string, activityRecordId: string) => Promise<unknown>;
}

export class CrStoreHarnessTranscripts implements HarnessTranscripts {
  constructor(private readonly deps: CrStoreHarnessTranscriptsDeps) {}

  private async rowsOf(source: TranscriptSource) {
    return await this.deps
      .store()
      .transcripts.list(source.changeRequestId, { agentSessionId: source.agentSessionId });
  }

  async read(source: TranscriptSource): Promise<TranscriptRead> {
    let rows = await this.rowsOf(source);
    if (rows.length === 0) {
      await this.deps.copy(source.changeRequestId, source.activityRecordId);
      rows = await this.rowsOf(source);
    }
    // In the order the harness's folder listed them.
    const ofPath = rows
      .filter((row) => row.sourcePath === source.path)
      .toSorted((a, b) => a.relativePath.localeCompare(b.relativePath));
    if (ofPath.every((row) => row.state === 'missing')) return { found: false };
    const files: TranscriptFile[] = [];
    const tooLarge: string[] = [];
    const fullOf = (relative: string): string =>
      relative === path.basename(source.path) ? source.path : path.join(source.path, relative);
    for (const row of ofPath) {
      if (row.state === 'too_large') {
        tooLarge.push(fullOf(row.relativePath));
        continue;
      }
      if (row.state !== 'copied' || row.digest === null) continue;
      const content = await this.deps
        .store()
        .transcripts.content(source.changeRequestId, row.digest);
      // A copied row whose bytes are gone is no absence: the record says it could not read it.
      if (content === null) {
        throw new Error(`transcript ${row.id} has no stored bytes (${row.digest})`);
      }
      files.push({ path: fullOf(row.relativePath), relative: row.relativePath, content });
    }
    return { found: true, files, tooLarge };
  }
}
