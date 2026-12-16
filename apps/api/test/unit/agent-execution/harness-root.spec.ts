// code-harness-architecture A2 — the harness root is found by walking up for
// the `harness-runtimes/` marker, so `src/…` in a checkout and `dist/src/…`
// in the image (one level deeper) resolve to the same directory.

import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { findHarnessRoot } from '../../../src/agent-execution/infrastructure/agents/harness-root.js';

let repo: string;

/* eslint-disable security/detect-non-literal-fs-filename -- every path is under a directory this spec just mkdtemp'd. */
beforeAll(async () => {
  repo = await mkdtemp(path.join(tmpdir(), 'harness-root-'));
  await mkdir(path.join(repo, 'harness-runtimes', 'dsh'), { recursive: true });
  await mkdir(
    path.join(repo, 'apps', 'api', 'src', 'agent-execution', 'infrastructure', 'agents'),
    {
      recursive: true,
    },
  );
  await mkdir(
    path.join(repo, 'apps', 'api', 'dist', 'src', 'agent-execution', 'infrastructure', 'agents'),
    {
      recursive: true,
    },
  );
});

afterAll(async () => {
  await rm(repo, { recursive: true, force: true });
});

describe('findHarnessRoot', () => {
  it('resolves the same root from src/ and from dist/src/ (one level deeper)', () => {
    const fromSrc = path.join(
      repo,
      'apps/api/src/agent-execution/infrastructure/agents/harness-root.ts',
    );
    const fromDist = path.join(
      repo,
      'apps/api/dist/src/agent-execution/infrastructure/agents/harness-root.js',
    );
    expect(findHarnessRoot(fromSrc)).toBe(repo);
    expect(findHarnessRoot(fromDist)).toBe(repo);
  });

  it('accepts a file URL, which is what import.meta.url is', () => {
    const fromSrc = path.join(
      repo,
      'apps/api/src/agent-execution/infrastructure/agents/harness-root.ts',
    );
    expect(findHarnessRoot(pathToFileURL(fromSrc).href)).toBe(repo);
  });

  it('names every directory it tried when no marker exists above the file', async () => {
    const bare = await mkdtemp(path.join(tmpdir(), 'harness-root-bare-'));
    try {
      const file = path.join(bare, 'a', 'b', 'c.ts');
      expect(() => findHarnessRoot(file)).toThrow(/harness-runtimes/);
      expect(() => findHarnessRoot(file)).toThrow(path.join(bare, 'a', 'b'));
      expect(() => findHarnessRoot(file)).toThrow(/tried: /);
    } finally {
      await rm(bare, { recursive: true, force: true });
    }
  });
});
