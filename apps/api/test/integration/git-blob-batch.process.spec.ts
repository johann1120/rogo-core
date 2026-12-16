import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type GitBlobReference,
  readGitBlobBatch,
} from '../../src/shared/infrastructure/git/GitBlobBatch.js';
import { GitExecution } from '../../src/shared/infrastructure/git/GitExecution.js';
import { parsePathBlobChangesZ } from '../../src/shared/infrastructure/git/git-raw-diff.js';
import {
  type GitBlobFixture,
  gitBlobFixture,
  legacyShow,
  legacyTreeEvidence,
  mixedBlobHistory,
} from '../_helpers/git-blob-fixture.js';

function reference(revision: string, name: string, object: string | null): GitBlobReference {
  const show = `${revision}:${name}`;
  return { object: object ?? show, show };
}

describe('batched Git blob reads preserve Git show semantics', () => {
  let fixture: GitBlobFixture;
  beforeEach(async () => {
    fixture = await gitBlobFixture();
  });
  afterEach(async () => {
    await fixture.close();
  });

  it('reads all raw-diff sides in one batch and retains non-blob display at file/directory changes', async () => {
    const { from, to } = await mixedBlobHistory(fixture);
    const raw = await fixture.git(
      ['diff', '--raw', '--no-abbrev', '--no-renames', '-z', from, to, '--'],
      fixture.bare,
    );
    const changes = parsePathBlobChangesZ(raw);
    const execution = new GitExecution();
    const batch = vi.spyOn(execution, 'execute');
    const requests = changes.flatMap((entry) => [
      reference(from, entry.path, entry.before),
      reference(to, entry.path, entry.after),
    ]);
    const result = await readGitBlobBatch(execution, fixture.bare, requests);
    const actual = changes.map((entry, index) => ({
      path: entry.path,
      before: result.at(index * 2) ?? null,
      after: result.at(index * 2 + 1) ?? null,
    }));
    expect(actual).toEqual((await legacyTreeEvidence(fixture, from, to)).changes);
    expect(batch.mock.calls.filter(([request]) => request.args.includes('cat-file'))).toHaveLength(
      1,
    );
    expect(batch.mock.calls[0]?.[0].args).toContain('cat-file');
  });

  it('uses the same reader for planned source files, missing paths, directory displays and duplicate inputs', async () => {
    const { to } = await mixedBlobHistory(fixture);
    const names = [
      'modify.txt',
      'space 雪\n"quote".txt',
      'empty.txt',
      'missing\n雪.txt',
      'file-dir',
      'link',
      'binary.bin',
      'modify.txt',
    ];
    const expected = [];
    for (const name of names) expected.push(await legacyShow(fixture, to, name));
    const execution = new GitExecution();
    const batch = vi.spyOn(execution, 'execute');
    expect(
      await readGitBlobBatch(
        execution,
        fixture.bare,
        names.map((name) => reference(to, name, null)),
      ),
    ).toEqual(expected);
    expect(batch.mock.calls.filter(([request]) => request.args.includes('cat-file'))).toHaveLength(
      1,
    );
  });

  it('reads a cold many-file corpus under unchanged production queue limits without per-file launches', async () => {
    await fixture.file('start.txt', 'initial\n');
    const from = await fixture.commit();
    const names = Array.from(
      { length: 150 },
      (_, index) => `many/file-${String(index).padStart(3, '0')}.txt`,
    );
    for (const name of names) await fixture.file(name, `whole ${name}\n`);
    const to = await fixture.commit();
    await fixture.refresh();
    const execution = new GitExecution();
    const batch = vi.spyOn(execution, 'execute');
    const compatibility = vi.spyOn(execution, 'client');
    const requests = names.flatMap((name) => [
      reference(from, name, null),
      reference(to, name, null),
    ]);
    const expected = names.flatMap((name) => [null, `whole ${name}\n`]);
    expect(await readGitBlobBatch(execution, fixture.bare, requests)).toEqual(expected);
    expect(batch.mock.calls.filter(([request]) => request.args.includes('cat-file'))).toHaveLength(
      1,
    );
    expect(compatibility).not.toHaveBeenCalled();
    expect(execution.admission.snapshot()).toEqual({ active: 0, queued: 0, repositories: 0 });
  });
});
