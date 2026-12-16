import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { IGitService } from '../../src/shared/core/ports/GitService.port.js';
export interface GitFilesHarness {
  reader: Pick<IGitService, 'readFilesAtSha'>;
  repository: string;
  revision: string;
  files: ReadonlyMap<string, string>;
  close(): Promise<void>;
}
export function gitFilesAtRevisionContract(
  name: string,
  create: () => Promise<GitFilesHarness>,
): void {
  describe(`files at revision — ${name}`, () => {
    let h: GitFilesHarness;
    beforeEach(async () => {
      h = await create();
    });
    afterEach(async () => {
      await h.close();
    });
    it('retains whole bytes, input order, duplicates and missing-path nulls', async () => {
      const paths = [...h.files.keys(), 'absent.prisma', ...h.files.keys()];
      expect(await h.reader.readFilesAtSha(h.repository, h.revision, paths)).toEqual(
        paths.map((path) => ({ path, content: h.files.get(path) ?? null })),
      );
    });
    it('returns an empty result for no requested paths', async () => {
      expect(await h.reader.readFilesAtSha(h.repository, h.revision, [])).toEqual([]);
    });
  });
}
export const GIT_FILES_CONTENT = new Map([
  ['schema.prisma', 'model Item {\n id String @id\n}\n'],
  ['space 雪\npath.txt', '\0binary\n雪\n'],
  ['large.sql', 'complete SQL evidence\n'.repeat(20_000)],
  ['empty.txt', ''],
]);
