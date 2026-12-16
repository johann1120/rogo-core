// Governance's log lines (_plans/run-logging/run-logging-and-error-handling.md, Area 16): which
// documents a step got and why, a compile warning as a named line naming the file, and every
// unreadable file or directory logged — while each compiler keeps the result it had (16.2 is
// logging only: skipped, empty, null, the Biome finding).

/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures */

import { chmod, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { compileAreaIndex } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import { pointFolder } from '../../../src/governance/core/code-map-driven-governance/promote-map.js';
import { toolingFindings } from '../../../src/governance/core/code-map-driven-governance/tooling-exclusion.js';
import { compileDecisionIndex } from '../../../src/governance/core/design-decision-driven-governance/compile.js';
import { compileDocumentIndex } from '../../../src/governance/core/document-driven-governance/compile.js';
import {
  diskRepoSource,
  resolveCrDocumentProfile,
  resolveDocumentsForActivity,
} from '../../../src/governance/core/document-driven-governance/resolve.js';
import { loadConcernVocabulary } from '../../../src/governance/core/document-driven-governance/vocabulary.js';
import {
  registerDocumentCatalog,
  resetDocumentCatalog,
} from '../../../src/governance/core/ports/DocumentCatalog.port.js';
import {
  registerGovernanceLog,
  resetGovernanceLog,
} from '../../../src/governance/core/ports/GovernanceLog.port.js';

interface Line {
  level: 'debug' | 'info' | 'warn';
  msg: string;
  fields: Record<string, unknown>;
}

let lines: Line[] = [];

beforeEach(() => {
  lines = [];
  registerGovernanceLog({
    debug: (fields, msg) => lines.push({ level: 'debug', msg, fields }),
    info: (fields, msg) => lines.push({ level: 'info', msg, fields }),
    warn: (fields, msg) => lines.push({ level: 'warn', msg, fields }),
  });
  registerDocumentCatalog({ compile: compileDocumentIndex });
});

afterEach(() => {
  resetGovernanceLog();
  resetDocumentCatalog();
});

function named(msg: string): Line[] {
  return lines.filter((line) => line.msg === msg);
}

async function repo(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'governance-logging-'));
  await mkdir(path.join(root, '_rogo'), { recursive: true });
  return root;
}

async function put(root: string, relPath: string, contents: string): Promise<void> {
  const abs = path.join(root, relPath);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, contents, 'utf8');
}

function documentMd(id: string, activity = 'developer'): string {
  return [
    '---',
    `id: ${id}`,
    'title: Runtime output goes through the logger',
    'description: A test document.',
    'kind: rule',
    'status: active',
    'concerns: [logging]',
    'activities:',
    `  ${activity}: Use the logger.`,
    'severity: blocking',
    'modality: must',
    '---',
    '',
    '## Statement',
    'All output goes through the logger.',
    '',
  ].join('\n');
}

// Whether this process can be refused a read by mode bits (root reads anything).
const canBeRefused = typeof process.getuid !== 'function' || process.getuid() !== 0;

describe('documents.resolved and compile warnings (16.1)', () => {
  it('a _rogo document with bad YAML: left out, and a named warning naming the file', async () => {
    const root = await repo();
    await put(root, '_rogo/rules/good.md', documentMd('rule.good'));
    await put(root, '_rogo/rules/broken.md', '---\nid: [unclosed\n---\n\nbody\n');

    const profile = await resolveCrDocumentProfile({
      source: await diskRepoSource(root),
      worktreePath: root,
      mode: 'resolve',
      areas: null,
    });

    expect(profile.entries.map((entry) => entry.id)).toEqual(['rule.good']);
    expect(named('documents.compile.warning')).toEqual([
      {
        level: 'warn',
        msg: 'documents.compile.warning',
        fields: {
          sourceFile: '_rogo/rules/broken.md',
          problem: expect.stringContaining('invalid YAML') as unknown,
        },
      },
    ]);
  });

  it('documents.resolved names each document delivered, why, and the mode', async () => {
    const root = await repo();
    await put(root, '_rogo/rules/good.md', documentMd('rule.good'));

    const profile = await resolveDocumentsForActivity({
      source: await diskRepoSource(root),
      worktreePath: root,
      activityType: 'developer',
      mode: 'resolve',
      areas: null,
    });

    expect(profile?.entries.map((entry) => entry.id)).toEqual(['rule.good']);
    expect(named('documents.resolved')).toEqual([
      {
        level: 'info',
        msg: 'documents.resolved',
        fields: expect.objectContaining({
          activityType: 'developer',
          mode: 'fresh',
          documents: [{ id: 'rule.good', reason: 'unscoped' }],
          byReason: { unscoped: 1 },
          compileWarnings: 0,
        }) as unknown,
      },
    ]);
  });

  it('an unknown activity is a named warning, and still no profile', async () => {
    const root = await repo();
    const profile = await resolveDocumentsForActivity({
      source: await diskRepoSource(root),
      worktreePath: root,
      activityType: 'no_such_activity',
      mode: 'resolve',
      areas: null,
    });
    expect(profile).toBeNull();
    expect(named('documents.activity.unknown')).toEqual([
      {
        level: 'warn',
        msg: 'documents.activity.unknown',
        fields: { activityType: 'no_such_activity' },
      },
    ]);
  });
});

describe('unreadable files and directories, logged with the result kept (16.2)', () => {
  it.runIf(canBeRefused)(
    'an unreadable document is skipped, as today, and logged at warn with err and the path',
    async () => {
      const root = await repo();
      await put(root, '_rogo/rules/good.md', documentMd('rule.good'));
      await put(root, '_rogo/rules/locked.md', documentMd('rule.locked'));
      await chmod(path.join(root, '_rogo/rules/locked.md'), 0o000);

      const index = await compileDocumentIndex(root);

      expect(index.documents.map((doc) => doc.id)).toEqual(['rule.good']);
      expect(index.warnings).toEqual([]);
      const [line] = named('documents.source.unreadable');
      expect(line?.level).toBe('warn');
      expect(line?.fields['path']).toBe('_rogo/rules/locked.md');
      expect((line?.fields['err'] as NodeJS.ErrnoException).code).toBe('EACCES');
    },
  );

  it('no _rogo at all: an empty catalog, as today, and the absence at debug', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'governance-logging-'));
    expect(await compileDocumentIndex(root)).toEqual({ documents: [], warnings: [] });
    expect(named('documents.dir.unreadable')).toEqual([
      {
        level: 'debug',
        msg: 'documents.dir.unreadable',
        fields: { path: path.join(root, '_rogo'), code: 'ENOENT' },
      },
    ]);
    expect(lines.filter((line) => line.level === 'warn')).toEqual([]);
  });

  it.runIf(canBeRefused)(
    'an unreadable decision is skipped and logged; no store is debug',
    async () => {
      const root = await repo();
      expect(await compileDecisionIndex(root)).toEqual({ decisions: [], warnings: [] });
      expect(named('decisions.dir.unreadable')[0]?.level).toBe('debug');

      await put(root, '_rogo/decisions/0001-locked.md', '---\nid: x\n---\n');
      await chmod(path.join(root, '_rogo/decisions/0001-locked.md'), 0o000);
      expect(await compileDecisionIndex(root)).toEqual({ decisions: [], warnings: [] });
      const [line] = named('decisions.source.unreadable');
      expect(line?.level).toBe('warn');
      expect(line?.fields['path']).toBe('_rogo/decisions/0001-locked.md');
    },
  );

  it.runIf(canBeRefused)(
    'an unreadable policy file is "could not be read" in the warnings, as today, and logged',
    async () => {
      const root = await repo();
      await put(root, '_rogo/policy.yaml', 'functionalAreas: [api]\n');
      await chmod(path.join(root, '_rogo/policy.yaml'), 0o000);

      const index = await compileAreaIndex(root);

      expect(index.warnings).toContain('_rogo/policy.yaml: could not be read — ignored');
      const [line] = named('code_map.policy.unreadable');
      expect(line?.level).toBe('warn');
      expect(line?.fields['path']).toBe('_rogo/policy.yaml');
    },
  );

  it.runIf(canBeRefused)(
    'an unreadable rogo.yaml leaves the baseline vocabulary, and is logged',
    async () => {
      const root = await repo();
      const baseline = await loadConcernVocabulary(root);
      expect(named('documents.vocabulary.unreadable')[0]?.level).toBe('debug');

      await put(root, '_rogo/rogo.yaml', 'concerns: [billing]\n');
      await chmod(path.join(root, '_rogo/rogo.yaml'), 0o000);
      const vocabulary = await loadConcernVocabulary(root);
      expect([...vocabulary.concerns]).toEqual([...baseline.concerns]);
      expect(vocabulary.warnings).toEqual([]);
      expect(named('documents.vocabulary.unreadable')[1]?.level).toBe('warn');
    },
  );
});

describe('parse detail kept (16.2)', () => {
  it('a malformed biome.jsonc still yields its finding, with the SyntaxError as detail', () => {
    const findings = toolingFindings({
      biome: { file: 'biome.jsonc', text: '{ "files": { "includes": ["**" }' },
      prettierConfigured: false,
      prettierIgnore: null,
      eslint: null,
      eslintIgnore: null,
    });

    expect(findings).toEqual([
      {
        tool: 'biome',
        message: 'biome.jsonc does not parse, so whether it covers _rogo/ cannot be read',
        detail: expect.any(String) as unknown,
      },
    ]);
    const [line] = named('code_map.tooling.config_unparsable');
    expect(line?.level).toBe('debug');
    expect(line?.fields).toEqual({ path: 'biome.jsonc', problem: findings[0]?.detail });
  });

  it('a policy file a promotion cannot parse is still skipped, saying why', () => {
    const result = pointFolder('src/api', 'functionalAreas: [unclosed\n', 'api', {}, 7);

    expect(result).toEqual({
      skipped: expect.stringMatching(
        /^src\/api\/_rogo\/policy\.yaml does not parse \(invalid YAML: .+\)$/,
      ) as unknown,
    });
    expect(named('code_map.promotion.unparsable')[0]?.level).toBe('warn');
  });
});
