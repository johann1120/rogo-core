// `pnpm documents:lint` on a repo (architecture-base-documents 1.3, 1.4): the base-set settings
// read from `_rogo/rogo.yaml`, the empty-catalog exit below the base-set check, a custom docs
// root, a missing `_docs` file — through the module the CLI prints, on temporary repositories.

/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { BASIC_PRINCIPLE_TITLES } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { lintRepoDocuments, lintReport } from '../../../scripts/documents-lint-repo.js';

const DOCS_FILES = [
  'overview.md',
  'structure.md',
  'quality-goals.md',
  'principles.md',
  'crosscutting.md',
  'glossary.md',
];

async function file(root: string, relPath: string, contents: string): Promise<void> {
  const abs = path.join(root, relPath);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, contents, 'utf8');
}

async function repo(rogoYaml: string | null): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'documents-lint-'));
  await mkdir(path.join(root, '_rogo'), { recursive: true });
  if (rogoYaml !== null) await file(root, '_rogo/rogo.yaml', rogoYaml);
  return root;
}

function architecture(id: string, base: string, explainedIn: string | null): string {
  return [
    '---',
    `id: ${id}`,
    `title: ${id}`,
    'description: A base document.',
    'kind: architecture',
    'status: active',
    'concerns: [architecture]',
    'activities:',
    '  designer: Hold the design to it.',
    'severity: advisory',
    `base: ${base}`,
    ...(explainedIn === null ? [] : [`explainedIn: ${explainedIn}`]),
    '---',
    '',
    '## Summary',
    '',
    'The base.',
    '',
    '## Constraints',
    '',
    '1. **It holds.** The base holds.',
    // The design principles carry the basic principles (rogo-documents step 2, items 11-16).
    ...(base === 'design-principles'
      ? BASIC_PRINCIPLE_TITLES.map((title, i) => `${String(i + 2)}. **${title}** It holds.`)
      : []),
    '',
  ].join('\n');
}

// A repo with the whole base set: every slot claimed, every `_docs` file under `docsRoot`.
async function completeRepo(rogoYaml: string, docsRoot: string): Promise<string> {
  const root = await repo(rogoYaml);
  for (const name of DOCS_FILES) await file(root, `${docsRoot}/${name}`, `# ${name}\n`);
  const explained = `${docsRoot}/structure.md`;
  const slots = [
    'structure',
    'quality-goals',
    'design-principles',
    'crosscutting/data',
    'crosscutting/errors-and-logging',
    'crosscutting/security',
  ];
  for (const slot of slots) {
    const id = `arch.${slot.replace('/', '-')}`;
    await file(root, `_rogo/architecture/${id}.md`, architecture(id, slot, explained));
  }
  await file(
    root,
    '_rogo/architecture/constraints.md',
    architecture('arch.constraints', 'constraints', null),
  );
  return root;
}

async function report(root: string) {
  return lintReport(root, await lintRepoDocuments(root));
}

describe('documents:lint and the base set', () => {
  it('an empty catalog that requires the set fails, naming every slot and file', async () => {
    const root = await repo('schemaVersion: 1\ndocuments:\n  baseSet: required\n');
    const result = await report(root);
    expect(result.exitCode).toBe(1);
    expect(result.err.join('\n')).toContain('no document fills "structure"');
    expect(result.err.join('\n')).toContain(
      '"_docs/architecture/glossary.md" (the glossary explanation) does not exist',
    );
  });

  it('an empty catalog under warn passes and says what is missing', async () => {
    const root = await repo('schemaVersion: 1\n');
    const result = await report(root);
    expect(result.exitCode).toBe(0);
    expect(result.out[0]).toBe(`No _rogo documents found under ${root} — nothing to lint.`);
    expect(result.err.join('\n')).toContain('no document fills "constraints"');
  });

  it('with no rogo.yaml at all the level is warn', async () => {
    const result = await report(await repo(null));
    expect(result.exitCode).toBe(0);
  });

  it('reads a custom docs root from rogo.yaml', async () => {
    const root = await completeRepo(
      'schemaVersion: 1\ndocuments:\n  docsRoot: docs/arch\n  baseSet: required\n',
      'docs/arch',
    );
    const result = await report(root);
    expect(result.err).toEqual([]);
    expect(result.exitCode).toBe(0);
    expect(result.out.at(-1)).toBe('\nCatalog is clean.');
  });

  it('a missing _docs file fails under required', async () => {
    const root = await completeRepo(
      'schemaVersion: 1\ndocuments:\n  baseSet: required\n',
      '_docs/architecture',
    );
    await rm(path.join(root, '_docs/architecture/quality-goals.md'));
    const result = await report(root);
    expect(result.exitCode).toBe(1);
    expect(result.err).toContain(
      '  ✗ base set: "_docs/architecture/quality-goals.md" (the quality-goals explanation) does not exist',
    );
  });

  it('an unknown baseSet level is a rogo.yaml warning, and the default stands', async () => {
    const root = await repo('schemaVersion: 1\ndocuments:\n  baseSet: strict\n');
    const result = await report(root);
    expect(result.exitCode).toBe(0);
    expect(result.err.join('\n')).toContain('_rogo/rogo.yaml: schema invalid');
  });
});
