// Document-catalog compiler: `_rogo/**/*.md` → one DocumentIndex. Broken
// files become warnings, never throws — a bad document must not take an
// activity down.

/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures */

import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { liveActivityTypes } from '../../../src/change-requests/core/activities/activity-types.js';
import {
  compileDocumentIndex,
  documentDigest,
} from '../../../src/governance/core/document-driven-governance/compile.js';
import {
  buildDocumentProfile,
  parseDocumentsProfile,
  profileForActivity,
  renderDocumentsProfile,
} from '../../../src/governance/core/document-driven-governance/profile.js';

async function repo(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'documents-'));
  await mkdir(path.join(root, '_rogo'), { recursive: true });
  return root;
}

async function docFile(root: string, relPath: string, contents: string): Promise<void> {
  const abs = path.join(root, relPath);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, contents, 'utf8');
}

interface DocFields {
  id: string;
  kind?: string;
  title?: string;
  severity?: string;
  extra?: string[];
  body?: string;
}

function docMarkdown(fields: DocFields): string {
  const {
    id,
    kind = 'rule',
    title = 'Runtime output goes through the logger',
    severity = 'blocking',
    extra = ['modality: must'],
    body = ['## Statement', 'All output goes through the logger.', '', '## Why', 'Capture.'].join(
      '\n',
    ),
  } = fields;
  return [
    '---',
    `id: ${id}`,
    `title: ${title}`,
    'description: A test document.',
    `kind: ${kind}`,
    'status: active',
    'concerns: [logging]',
    'activities:',
    '  coder: Use the logger.',
    `severity: ${severity}`,
    ...extra,
    '---',
    '',
    body,
    '',
  ].join('\n');
}

describe('compileDocumentIndex', () => {
  it('no _rogo at all → empty index, no warnings', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'documents-'));
    expect(await compileDocumentIndex(root)).toEqual({ documents: [], warnings: [] });
  });

  it('compiles frontmatter defaults, sections, statement and digest', async () => {
    const root = await repo();
    await docFile(root, '_rogo/rules/rule.logger-only.md', docMarkdown({ id: 'rule.logger-only' }));

    const index = await compileDocumentIndex(root);
    expect(index.warnings).toEqual([]);
    expect(index.documents).toHaveLength(1);
    const doc = index.documents[0];
    if (!doc) throw new Error('document missing');
    expect(doc.id).toBe('rule.logger-only');
    expect(doc.sourceFile).toBe('_rogo/rules/rule.logger-only.md');
    // Defaults applied, not authored.
    expect(doc.evidence).toBe('cite_file');
    expect(doc.delivery).toBe('inline');
    expect(doc.excludeActivities).toEqual([]);
    expect(doc.supersededBy).toBeNull();
    // Sections in authored order, read by heading.
    expect(doc.bodySections.map((s) => s.heading)).toEqual(['Statement', 'Why']);
    expect(doc.statement).toBe('All output goes through the logger.');
    expect(doc.digest).toBe(
      documentDigest('rule.logger-only', 'All output goes through the logger.', 'blocking', 'must'),
    );
  });

  it('binding statement follows the kind (architecture = Summary + Constraints)', async () => {
    const root = await repo();
    await docFile(
      root,
      '_rogo/arch.layering.md',
      docMarkdown({
        id: 'arch.layering',
        kind: 'architecture',
        extra: [],
        body: ['## Summary', 'Three layers.', '', '## Constraints', '- core imports nothing.'].join(
          '\n',
        ),
      }),
    );

    const index = await compileDocumentIndex(root);
    expect(index.documents[0]?.statement).toBe('Three layers.\n\n- core imports nothing.');
  });

  it('digest is stable and moves with the statement', () => {
    const a = documentDigest('doc.x', 'statement', 'blocking', 'must');
    expect(documentDigest('doc.x', 'statement', 'blocking', 'must')).toBe(a);
    expect(documentDigest('doc.x', 'other statement', 'blocking', 'must')).not.toBe(a);
    expect(documentDigest('doc.x', 'statement', 'advisory', 'must')).not.toBe(a);
    expect(a).toHaveLength(8);
  });

  it('bad YAML, missing frontmatter and schema violations are warnings, not throws', async () => {
    const root = await repo();
    await docFile(root, '_rogo/broken.md', '---\nid: [broken\n---\n## Notes\nx\n');
    await docFile(root, '_rogo/prose.md', '## Notes\njust prose\n');
    await docFile(root, '_rogo/bad-id.md', docMarkdown({ id: 'Not A Valid Id' }));
    await docFile(root, '_rogo/good.md', docMarkdown({ id: 'rule.good' }));

    const index = await compileDocumentIndex(root);
    expect(index.documents.map((d) => d.id)).toEqual(['rule.good']);
    const all = index.warnings.join('\n');
    expect(all).toContain('invalid YAML');
    expect(all).toContain('no `---` YAML frontmatter');
    expect(all).toContain('schema invalid');
  });

  it('a duplicate id is a warning and the first file (sorted) wins', async () => {
    const root = await repo();
    await docFile(root, '_rogo/a-first.md', docMarkdown({ id: 'rule.dup', title: 'First' }));
    await docFile(root, '_rogo/b-second.md', docMarkdown({ id: 'rule.dup', title: 'Second' }));

    const index = await compileDocumentIndex(root);
    expect(index.documents.map((d) => d.title)).toEqual(['First']);
    expect(index.warnings.join('\n')).toContain('duplicate document id "rule.dup"');
    expect(index.warnings.join('\n')).toContain('a-first.md');
  });

  it('skips the reserved decisions/ and change-requests/ subtrees', async () => {
    const root = await repo();
    await docFile(root, '_rogo/decisions/dm-1-not-a-doc.md', docMarkdown({ id: 'rule.decision' }));
    await docFile(
      root,
      '_rogo/change-requests/CR-1-x/requirements.md',
      docMarkdown({ id: 'rule.cr' }),
    );
    await docFile(root, '_rogo/nested/deep/rule.real.md', docMarkdown({ id: 'rule.real' }));

    const index = await compileDocumentIndex(root);
    expect(index.documents.map((d) => d.id)).toEqual(['rule.real']);
    expect(index.warnings).toEqual([]);
  });

  it('the malformed fixture document compiles the rest of the catalog (end-to-end)', async () => {
    // Byte-for-byte what make-fixture-repo.sh writes as the malformed file.
    const root = await repo();
    await docFile(
      root,
      '_rogo/docs/broken-document.md',
      ['---', 'id: [broken', 'title: This never parses', '---', '', '## Notes', '', 'x', ''].join(
        '\n',
      ),
    );
    await docFile(root, '_rogo/rules/rule.logger-only.md', docMarkdown({ id: 'rule.logger-only' }));

    const index = await compileDocumentIndex(root);
    expect(index.documents.map((d) => d.id)).toEqual(['rule.logger-only']);
    expect(index.warnings).toHaveLength(1);
    expect(index.warnings[0]).toContain('_rogo/docs/broken-document.md');
  });
});

// The base-set fields (architecture-base-documents 1.1): parsed, carried through compile and the
// profile, and absent from a catalog written before them — never dropped silently.
describe('the base-set fields', () => {
  const SUPERSET = { areas: null, changedPaths: null, requestKind: null, rigor: null };

  it('carries base and explainedIn through compile, the profile and its file', async () => {
    const root = await repo();
    await docFile(
      root,
      '_rogo/rules/rule.logger-only.md',
      docMarkdown({
        id: 'rule.logger-only',
        extra: [
          'modality: must',
          'base: crosscutting/errors-and-logging',
          'explainedIn: _docs/architecture/crosscutting.md',
        ],
      }),
    );
    const index = await compileDocumentIndex(root);
    expect(index.warnings).toEqual([]);
    expect(index.documents[0]).toMatchObject({
      base: 'crosscutting/errors-and-logging',
      explainedIn: '_docs/architecture/crosscutting.md',
    });

    const superset = buildDocumentProfile(index, liveActivityTypes(), SUPERSET);
    const reread = parseDocumentsProfile(renderDocumentsProfile(superset));
    expect(reread.entries[0]).toMatchObject({
      base: 'crosscutting/errors-and-logging',
      explainedIn: '_docs/architecture/crosscutting.md',
    });
    const developer = liveActivityTypes().find((type) => type.type === 'developer');
    if (developer === undefined) throw new Error('no developer');
    const slice = profileForActivity(reread, developer, SUPERSET);
    expect(slice.entries[0]?.base).toBe('crosscutting/errors-and-logging');
  });

  it('a catalog without the fields compiles as before', async () => {
    const root = await repo();
    await docFile(root, '_rogo/rules/rule.logger-only.md', docMarkdown({ id: 'rule.logger-only' }));
    const [doc] = (await compileDocumentIndex(root)).documents;
    expect(doc?.base).toBeUndefined();
    expect(doc?.explainedIn).toBeUndefined();
    expect(doc?.digest).toBe(
      documentDigest('rule.logger-only', 'All output goes through the logger.', 'blocking', 'must'),
    );
  });

  it('an unknown or bare base value is a schema violation, never a silent drop', async () => {
    const root = await repo();
    await docFile(
      root,
      '_rogo/rules/a.md',
      docMarkdown({ id: 'rule.a', extra: ['modality: must', 'base: crosscutting'] }),
    );
    await docFile(
      root,
      '_rogo/rules/b.md',
      docMarkdown({ id: 'rule.b', extra: ['modality: must', 'base: overview'] }),
    );
    const index = await compileDocumentIndex(root);
    expect(index.documents).toEqual([]);
    expect(index.warnings).toEqual([
      expect.stringMatching(/^_rogo\/rules\/a\.md: schema invalid — .*base must be one of/),
      expect.stringMatching(/^_rogo\/rules\/b\.md: schema invalid — .*base must be one of/),
    ]);
  });
});
