import { describe, expect, it } from 'vitest';
import type { RepositoryQuestionCheckouts } from '../../src/models/core/ports/RepositoryQuestionCheckouts.port.js';

interface Fixture {
  port: RepositoryQuestionCheckouts;
  revision: string;
  head: (path: string) => Promise<string | null>;
}

export function describeQuestionCheckouts(name: string, fixture: () => Fixture): void {
  describe(`RepositoryQuestionCheckouts ${name}`, () => {
    it('pins independent roots for a question and each checked attempt', async () => {
      const { port, revision, head } = fixture();
      const main = await port.prepare('repository', revision);
      const other = await port.prepare('repository', revision);
      const copy = await main.lookOnlyCopy.open();
      const retry = await main.lookOnlyCopy.open();
      expect(new Set([main.cwd, other.cwd, copy.path, retry.path]).size).toBe(4);
      for (const dir of [main.cwd, other.cwd, copy.path, retry.path])
        expect(await head(dir)).toBe(revision);
      expect(await main.lookOnlyCopy.changes(copy)).toEqual({
        paths: [],
        headMoved: false,
        indexMoved: false,
      });
      await expect(other.lookOnlyCopy.changes(copy)).rejects.toThrow();
      await other.lookOnlyCopy.remove(copy);
      expect(await head(copy.path)).toBe(revision);
      await main.lookOnlyCopy.remove(copy);
      expect(await head(copy.path)).toBeNull();
      expect(await head(retry.path)).toBe(revision);
      await main.release();
      await main.release();
      await expect(main.lookOnlyCopy.open()).rejects.toThrow();
      expect(await head(main.cwd)).toBeNull();
      expect(await head(retry.path)).toBeNull();
      expect(await head(other.cwd)).toBe(revision);
      await other.release();
      expect(await head(other.cwd)).toBeNull();
    });
    it('rejects a mutable revision', async () => {
      await expect(fixture().port.prepare('repository', 'main')).rejects.toThrow();
    });
  });
}
