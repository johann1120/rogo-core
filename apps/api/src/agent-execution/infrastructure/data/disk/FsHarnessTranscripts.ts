// HarnessTranscriptFiles on the file system: a transcript file, or every file under a session
// folder, as the harness reported them (_plans/cr-retro/run-analysis-service.md, 4.2). A file over
// the cap is named with its size and left out, never truncated. Read only to copy a run's files
// into the CR store (_plans/one-cr-store.md 7.3).

/* eslint-disable security/detect-non-literal-fs-filename -- paths are the harness's own, from the session row */

import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { absentOn } from '../../../../shared/core/domain/absent-on.js';
import type {
  HarnessFile,
  HarnessFilesRead,
  HarnessFileTooLarge,
  HarnessTranscriptFiles,
} from '../../../core/ports/HarnessTranscriptFiles.port.js';

// One transcript of a long Opus session is a few MB; a cap keeps one runaway file from filling
// the database.
export const MAX_TRANSCRIPT_BYTES = 64 * 1024 * 1024;

export class FsHarnessTranscripts implements HarnessTranscriptFiles {
  constructor(private readonly maxBytes = MAX_TRANSCRIPT_BYTES) {}

  async read(target: string): Promise<HarnessFilesRead> {
    // Absent only when it is not there: a permission error throws, and the copy fails for the
    // sweep to try again.
    const info = await stat(target).catch((error: unknown) => {
      absentOn(error, ['ENOENT', 'ENOTDIR']);
      return null;
    });
    if (info === null) return { found: false };
    const files: HarnessFile[] = [];
    const tooLarge: HarnessFileTooLarge[] = [];
    if (info.isFile()) {
      await this.take(target, path.basename(target), info.size, files, tooLarge);
      return { found: true, files, tooLarge };
    }
    for (const relative of await filesUnder(target)) {
      const full = path.join(target, relative);
      const entry = await stat(full);
      await this.take(full, relative, entry.size, files, tooLarge);
    }
    return { found: true, files, tooLarge };
  }

  private async take(
    full: string,
    relative: string,
    size: number,
    files: HarnessFile[],
    tooLarge: HarnessFileTooLarge[],
  ): Promise<void> {
    if (size > this.maxBytes) {
      tooLarge.push({ path: full, relative, bytes: size });
      return;
    }
    files.push({ path: full, relative, content: await readFile(full) });
  }
}

// Every file under a folder, relative to it, in a stable order.
async function filesUnder(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)))
    .toSorted((a, b) => a.localeCompare(b));
}
