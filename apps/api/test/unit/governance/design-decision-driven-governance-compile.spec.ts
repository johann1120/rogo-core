// Decision-memory read side: `_rogo/decisions/*.md` → one DecisionIndex, and
// the mechanical relevance ranking on top of it. Broken files become
// warnings, never throws — a bad decision file must not take a design down.

/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures */

import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
import { compileDecisionIndex } from '../../../src/governance/core/design-decision-driven-governance/compile.js';
import { WorktreeDecisionMemory } from '../../../src/governance/infrastructure/git/worktree-docs/WorktreeDecisionMemory.js';
import type { ChangeRequest } from '../../../src/shared/core/domain/types/change-request.js';
import { FakeCrStore } from '../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

// The store-backed memory (one-cr-store 9.6) over a tmp repository: the change request is named by
// the folder, its branch's base IS the folder, and the files there are what the base holds — so
// the first read imports them, and the memory answers from the store.
function diskBasedMemory(): WorktreeDecisionMemory {
  const store = new FakeCrStore(createInMemoryStore());
  return new WorktreeDecisionMemory({
    decisions: () => store.decisions,
    changeRequests: () => ({
      findById: (id: string) =>
        Promise.resolve({
          id,
          repositoryId: 'repo',
          featureBranchName: id,
          targetBranch: 'main',
        } as ChangeRequest),
    }),
    git: () => ({
      mergeBase: (_repo, _target, branch) => Promise.resolve(branch),
      headSha: () => Promise.resolve(null),
      listFilesAtSha: async (_repo, root, prefix) =>
        (await readdir(path.join(root, prefix)).catch(() => [])).map((name) => `${prefix}/${name}`),
      readFileAtSha: (_repo, root, file) => readFile(path.join(root, file), 'utf8'),
    }),
  });
}

const scopeOf = (root: string) => ({ changeRequestId: root, worktreePath: root });

async function repo(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'decision-memory-'));
  await mkdir(path.join(root, '_rogo/decisions'), { recursive: true });
  return root;
}

async function decisionFile(root: string, name: string, contents: string): Promise<void> {
  await writeFile(path.join(root, '_rogo/decisions', name), contents, 'utf8');
}

interface DecisionFields {
  id: string;
  crNumber?: number;
  title?: string;
  status?: string;
  supersedes?: string[];
  areas?: string[];
  tags?: string[];
  decision?: string;
}

function decisionMarkdown(fields: DecisionFields): string {
  const {
    id,
    crNumber = 12,
    title = 'Queue consumer over cron sweep',
    status = 'accepted',
    supersedes = [],
    areas = ['ingest'],
    tags = ['scheduling', 'redis'],
    decision = 'Consume from a Redis stream.',
  } = fields;
  return [
    '---',
    `id: ${id}`,
    `crNumber: ${crNumber}`,
    `title: ${title}`,
    `status: ${status}`,
    'reversibility: one_way',
    `supersedes: [${supersedes.join(', ')}]`,
    'supersededBy: null',
    `areas: [${areas.join(', ')}]`,
    `tags: [${tags.join(', ')}]`,
    'date: 2026-08-23',
    '---',
    '## Context',
    'Cron lost on missed-window recovery.',
    '',
    '## Decision',
    decision,
    '',
    '## Consequences',
    'Redis becomes a hard dependency.',
    '',
  ].join('\n');
}

describe('compileDecisionIndex', () => {
  it('no decision store → empty index, no warnings', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'decision-memory-'));
    expect(await compileDecisionIndex(root)).toEqual({ decisions: [], warnings: [] });
  });

  it('compiles frontmatter plus body sections, with a repo-relative sourceFile', async () => {
    const root = await repo();
    await decisionFile(
      root,
      'dm-12-queue-over-cron.md',
      decisionMarkdown({ id: 'dm-12-queue-over-cron' }),
    );

    const index = await compileDecisionIndex(root);
    expect(index.warnings).toEqual([]);
    expect(index.decisions).toHaveLength(1);
    expect(index.decisions[0]).toEqual({
      id: 'dm-12-queue-over-cron',
      crNumber: 12,
      title: 'Queue consumer over cron sweep',
      status: 'accepted',
      reversibility: 'one_way',
      supersedes: [],
      supersededBy: null,
      areas: ['ingest'],
      tags: ['scheduling', 'redis'],
      date: '2026-08-23',
      context: 'Cron lost on missed-window recovery.',
      decision: 'Consume from a Redis stream.',
      consequences: 'Redis becomes a hard dependency.',
      sourceFile: '_rogo/decisions/dm-12-queue-over-cron.md',
    });
  });

  it('bad YAML is a warning, not a throw', async () => {
    const root = await repo();
    await decisionFile(root, 'dm-1-broken.md', '---\nid: [broken\n---\n## Context\nx\n');
    await decisionFile(root, 'dm-2-good.md', decisionMarkdown({ id: 'dm-2-good' }));

    const index = await compileDecisionIndex(root);
    expect(index.decisions.map((d) => d.id)).toEqual(['dm-2-good']);
    expect(index.warnings.join('\n')).toContain('invalid YAML');
  });

  it('a schema violation is a warning and the file is skipped', async () => {
    const root = await repo();
    await decisionFile(root, 'dm-bad-id.md', decisionMarkdown({ id: 'not-a-decision-id' }));
    await decisionFile(root, 'no-frontmatter.md', '## Context\njust prose\n');

    const index = await compileDecisionIndex(root);
    expect(index.decisions).toEqual([]);
    expect(index.warnings.join('\n')).toContain('schema invalid');
    expect(index.warnings.join('\n')).toContain('no `---` YAML frontmatter');
  });

  it('a duplicate id is a warning and the later file loses', async () => {
    const root = await repo();
    await decisionFile(root, 'a-dm-3-dup.md', decisionMarkdown({ id: 'dm-3-dup', title: 'First' }));
    await decisionFile(
      root,
      'b-dm-3-dup.md',
      decisionMarkdown({ id: 'dm-3-dup', title: 'Second' }),
    );

    const index = await compileDecisionIndex(root);
    expect(index.decisions.map((d) => d.title)).toEqual(['First']);
    expect(index.warnings.join('\n')).toContain('duplicate decision id "dm-3-dup"');
    expect(index.warnings.join('\n')).toContain('a-dm-3-dup.md');
  });

  it('a dangling supersedes target is a warning', async () => {
    const root = await repo();
    await decisionFile(
      root,
      'dm-9-successor.md',
      decisionMarkdown({ id: 'dm-9-successor', supersedes: ['dm-4-gone'] }),
    );

    const index = await compileDecisionIndex(root);
    expect(index.decisions.map((d) => d.id)).toEqual(['dm-9-successor']);
    expect(index.warnings).toEqual([
      '_rogo/decisions/dm-9-successor.md: supersedes "dm-4-gone", which is not a decision in the store',
    ]);
  });

  it('a resolvable supersedes target produces no warning', async () => {
    const root = await repo();
    await decisionFile(
      root,
      'dm-4-old.md',
      decisionMarkdown({ id: 'dm-4-old', status: 'superseded' }),
    );
    await decisionFile(
      root,
      'dm-9-new.md',
      decisionMarkdown({ id: 'dm-9-new', supersedes: ['dm-4-old'] }),
    );

    expect((await compileDecisionIndex(root)).warnings).toEqual([]);
  });
});

// Areas score ×3, tags ×2, title/decision keywords ×1; ties go to the
// newest CR.
async function scoringRepo(): Promise<string> {
  const root = await repo();
  await decisionFile(
    root,
    'dm-10-area-hit.md',
    decisionMarkdown({
      id: 'dm-10-area-hit',
      crNumber: 10,
      title: 'Area match only',
      areas: ['ingest'],
      tags: [],
      decision: 'Nothing notable.',
    }),
  );
  await decisionFile(
    root,
    'dm-11-tag-hit.md',
    decisionMarkdown({
      id: 'dm-11-tag-hit',
      crNumber: 11,
      title: 'Tag match only',
      areas: ['billing'],
      tags: ['redis'],
      decision: 'Nothing notable.',
    }),
  );
  await decisionFile(
    root,
    'dm-12-keyword-hit.md',
    decisionMarkdown({
      id: 'dm-12-keyword-hit',
      crNumber: 12,
      title: 'Keyword match only',
      areas: ['billing'],
      tags: [],
      decision: 'We use redis for it.',
    }),
  );
  await decisionFile(
    root,
    'dm-13-no-hit.md',
    decisionMarkdown({
      id: 'dm-13-no-hit',
      crNumber: 13,
      title: 'Unrelated',
      areas: ['billing'],
      tags: [],
      decision: 'Nothing notable.',
    }),
  );
  return root;
}

describe('WorktreeDecisionMemory', () => {
  it('ranks area hits over tag hits over keyword hits, and drops zero scores', async () => {
    const memory = diskBasedMemory();
    const hits = await memory.relevant(scopeOf(await scoringRepo()), {
      areas: ['ingest'],
      keywords: ['redis'],
    });
    expect(hits.map((d) => d.id)).toEqual(['dm-10-area-hit', 'dm-11-tag-hit', 'dm-12-keyword-hit']);
  });

  it('breaks score ties newest-CR-first', async () => {
    const root = await repo();
    await decisionFile(
      root,
      'dm-5-older.md',
      decisionMarkdown({ id: 'dm-5-older', crNumber: 5, title: 'Older', tags: ['redis'] }),
    );
    await decisionFile(
      root,
      'dm-6-newer.md',
      decisionMarkdown({ id: 'dm-6-newer', crNumber: 6, title: 'Newer', tags: ['redis'] }),
    );

    const hits = await diskBasedMemory().relevant(scopeOf(root), { keywords: ['redis'] });
    expect(hits.map((d) => d.id)).toEqual(['dm-6-newer', 'dm-5-older']);
  });

  it('honours the limit', async () => {
    const hits = await diskBasedMemory().relevant(scopeOf(await scoringRepo()), {
      areas: ['ingest'],
      keywords: ['redis'],
      limit: 1,
    });
    expect(hits.map((d) => d.id)).toEqual(['dm-10-area-hit']);
  });

  it('allIds defaults to accepted and honours an explicit status filter', async () => {
    const root = await repo();
    await decisionFile(root, 'dm-1-accepted.md', decisionMarkdown({ id: 'dm-1-accepted' }));
    await decisionFile(
      root,
      'dm-2-proposed.md',
      decisionMarkdown({ id: 'dm-2-proposed', status: 'proposed' }),
    );
    await decisionFile(
      root,
      'dm-3-superseded.md',
      decisionMarkdown({ id: 'dm-3-superseded', status: 'superseded' }),
    );

    const memory = diskBasedMemory();
    expect(await memory.allIds(scopeOf(root))).toEqual(['dm-1-accepted']);
    expect(await memory.allIds(scopeOf(root), ['proposed', 'superseded'])).toEqual([
      'dm-2-proposed',
      'dm-3-superseded',
    ]);
  });

  it('relevant defaults to accepted decisions only', async () => {
    const root = await repo();
    await decisionFile(
      root,
      'dm-2-proposed.md',
      decisionMarkdown({ id: 'dm-2-proposed', status: 'proposed' }),
    );

    const memory = diskBasedMemory();
    expect(await memory.relevant(scopeOf(root), { areas: ['ingest'] })).toEqual([]);
    expect(
      (await memory.relevant(scopeOf(root), { areas: ['ingest'], status: ['proposed'] })).map(
        (d) => d.id,
      ),
    ).toEqual(['dm-2-proposed']);
  });

  it('byId finds a decision whatever its status, and null when absent', async () => {
    const root = await repo();
    await decisionFile(
      root,
      'dm-3-superseded.md',
      decisionMarkdown({ id: 'dm-3-superseded', status: 'superseded' }),
    );

    const memory = diskBasedMemory();
    expect((await memory.byId(scopeOf(root), 'dm-3-superseded'))?.status).toBe('superseded');
    expect(await memory.byId(scopeOf(root), 'dm-99-nope')).toBeNull();
  });
});

describe('FakeDecisionMemory', () => {
  // The fake shares the production scoring, so it must not be able to answer
  // a query differently from the real store (conventions L).
  it('answers identically to WorktreeDecisionMemory for the same records', async () => {
    const root = await repo();
    await decisionFile(
      root,
      'dm-5-older.md',
      decisionMarkdown({ id: 'dm-5-older', crNumber: 5, tags: ['redis'] }),
    );
    await decisionFile(
      root,
      'dm-6-newer.md',
      decisionMarkdown({ id: 'dm-6-newer', crNumber: 6, tags: [] }),
    );
    const query = { areas: ['ingest'], keywords: ['redis'] };

    const { decisions } = await compileDecisionIndex(root);
    const fake = new FakeDecisionMemory();
    fake.set('/seeded', decisions);

    expect(await fake.relevant(scopeOf('/seeded'), query)).toEqual(
      await diskBasedMemory().relevant(scopeOf(root), query),
    );
    expect(await fake.allIds(scopeOf('/seeded'))).toEqual(['dm-5-older', 'dm-6-newer']);
    expect(await fake.byId(scopeOf('/seeded'), 'dm-6-newer')).not.toBeNull();
    fake.clear();
    expect(await fake.allIds(scopeOf('/seeded'))).toEqual([]);
  });
});
