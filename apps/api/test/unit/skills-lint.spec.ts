// The repo's skill pair (_plans/mvp-rework/14-skills-for-my-sessions.md, 2.3): `pnpm lint:skills`
// on a temp tree — equal trees pass; a drift, a wrong `name`, an unknown `answer_*` tool and a
// missing `.mcp.json` server each fail naming the file; a `_`-prefixed folder skips the `name`
// check but not byte equality. `pnpm skills:sync` makes a drifted copy equal again.

/* eslint-disable security/detect-non-literal-fs-filename -- paths in a temp tree the spec made */

import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { frontmatterOf, lintSkills, type SkillsLintOptions } from '../../scripts/skills-lint.js';
import { syncSkills } from '../../scripts/skills-sync.js';

const SKILL = (name: string, body = 'Do the thing.\n'): string =>
  `---\nname: ${name}\ndescription: "What ${name} does."\n---\n\n${body}`;

const GOOD_MCP = {
  mcpServers: {
    playwright: { command: 'npx', args: ['-y', '@playwright/mcp@latest'] },
    'rogo-local': {
      command: 'rogo-mcp',
      args: ['serve', '--env', 'local', '--client', 'claude_code'],
    },
    'rogo-develop': {
      command: 'rogo-mcp',
      args: ['serve', '--env', 'develop', '--client', 'claude_code'],
    },
    'rogo-prod': {
      command: 'rogo-mcp',
      args: ['serve', '--env', 'prod', '--client', 'claude_code'],
    },
  },
};

let root: string;

async function put(relative: string, content: string): Promise<void> {
  const file = path.join(root, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
}

// The same file in both trees.
async function both(relative: string, content: string): Promise<void> {
  await put(`.claude/skills/${relative}`, content);
  await put(`.agents/skills/${relative}`, content);
}

const options = (over: Partial<SkillsLintOptions> = {}): SkillsLintOptions => ({
  root,
  answerTools: new Set(['answer_cr_now']),
  editorServers: false,
  ...over,
});

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'skills-lint-'));
  await both('cr-now/SKILL.md', SKILL('cr-now', 'Call `answer_cr_now` on `rogo-<env>`.\n'));
  await both('cr-test/SKILL.md', SKILL('cr-test', '- `answer_used:<questionId>` — an assert.\n'));
  await both('cr-test/references/scenarios.md', '# Scenarios\n');
  await both('_rogo/policy.yaml', 'functionalAreas: [agent-skills]\n');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('lint:skills', () => {
  it('passes equal trees, and reads `answer_used:<id>` as no tool', async () => {
    expect(await lintSkills(options())).toEqual([]);
  });

  it('fails a one-byte drift, naming the file', async () => {
    await put('.agents/skills/cr-test/references/scenarios.md', '# Scenarioz\n');
    expect(await lintSkills(options())).toEqual([
      {
        file: '.agents/skills/cr-test/references/scenarios.md',
        message: expect.stringContaining(
          'differs from .claude/skills/cr-test/references/scenarios.md',
        ),
      },
    ]);
  });

  it('fails a file in one tree only', async () => {
    await put('.claude/skills/cr-now/notes.md', 'source only\n');
    await put('.agents/skills/stale/SKILL.md', SKILL('stale'));
    const findings = await lintSkills(options());
    expect(findings.map((f) => f.file)).toEqual([
      '.agents/skills/cr-now/notes.md',
      '.agents/skills/stale/SKILL.md',
    ]);
    expect(findings[0]?.message).toMatch(/^missing:/);
    expect(findings[1]?.message).toMatch(/not in \.claude\/skills/);
  });

  it("fails a `name` that is not the folder's, and a missing one", async () => {
    await both('cr-now/SKILL.md', SKILL('cr-later', 'Call `answer_cr_now`.\n'));
    await both('logs/SKILL.md', '---\ndescription: "Logs."\n---\n\nRun them.\n');
    expect(await lintSkills(options())).toEqual([
      {
        file: '.claude/skills/cr-now/SKILL.md',
        message: "`name: cr-later` is not the folder's name `cr-now`",
      },
      {
        file: '.claude/skills/logs/SKILL.md',
        message: "no `name`: it must be `logs`, the folder's name",
      },
    ]);
  });

  it('fails a skill with no description', async () => {
    await both('cr-now/SKILL.md', '---\nname: cr-now\n---\n\nCall `answer_cr_now`.\n');
    expect(await lintSkills(options())).toEqual([
      { file: '.claude/skills/cr-now/SKILL.md', message: 'no `description`' },
    ]);
  });

  it('skips the `name` check for a `_`-prefixed folder, but not its byte equality', async () => {
    await both('_rogo/notes.md', 'no frontmatter here\n');
    expect(await lintSkills(options())).toEqual([]);

    await put('.agents/skills/_rogo/policy.yaml', 'functionalAreas: [api-scripts]\n');
    expect(await lintSkills(options())).toEqual([
      {
        file: '.agents/skills/_rogo/policy.yaml',
        message: expect.stringContaining('differs from .claude/skills/_rogo/policy.yaml'),
      },
    ]);
  });

  it("fails an `answer_*` tool the bridge's answer table lacks", async () => {
    await both(
      'cr-now/SKILL.md',
      SKILL('cr-now', 'Call `answer_cr_now`, then `answer_cr_later`.\n'),
    );
    expect(await lintSkills(options())).toEqual([
      {
        file: '.claude/skills/cr-now/SKILL.md',
        message: "names `answer_cr_later`, which the editor bridge's answer table does not serve",
      },
    ]);
    expect(await lintSkills(options({ answerTools: new Set() }))).toHaveLength(2);
  });

  it('checks `.mcp.json` only once the editor bridge exists', async () => {
    expect(await lintSkills(options({ editorServers: false }))).toEqual([]);
    expect(await lintSkills(options({ editorServers: true }))).toEqual([
      { file: '.mcp.json', message: 'missing: the editor servers are configured here' },
    ]);

    await put('.mcp.json', JSON.stringify(GOOD_MCP));
    expect(await lintSkills(options({ editorServers: true }))).toEqual([]);
  });

  it('fails a missing `rogo-*` server, a wrong `--env` and a wrong `--client`, naming `.mcp.json`', async () => {
    await put(
      '.mcp.json',
      JSON.stringify({
        mcpServers: {
          playwright: GOOD_MCP.mcpServers.playwright,
          'rogo-local': GOOD_MCP.mcpServers['rogo-local'],
          'rogo-develop': {
            command: 'rogo-mcp',
            args: ['serve', '--env', 'local', '--client', 'codex'],
          },
        },
      }),
    );
    expect(await lintSkills(options({ editorServers: true }))).toEqual([
      { file: '.mcp.json', message: '`rogo-develop` passes `--env local`, not `--env develop`' },
      {
        file: '.mcp.json',
        message: '`rogo-develop` passes `--client codex`, not `--client claude_code`',
      },
      { file: '.mcp.json', message: 'no `rogo-prod` server' },
    ]);
  });

  it('reads the frontmatter fields, quotes stripped', () => {
    const fields = frontmatterOf('---\nname: logs\ndescription: "Runs it: fast."\n---\nbody\n');
    expect(fields?.get('name')).toBe('logs');
    expect(fields?.get('description')).toBe('Runs it: fast.');
    expect(frontmatterOf('no frontmatter\n')).toBeNull();
  });
});

describe('skills:sync', () => {
  it('rewrites a drifted file, removes what the source lacks, and leaves the trees equal', async () => {
    await put('.agents/skills/cr-now/SKILL.md', SKILL('cr-now', 'an edit on the Codex side\n'));
    await put('.agents/skills/gone/deep/SKILL.md', SKILL('gone'));
    await put('.claude/skills/logs/SKILL.md', SKILL('logs'));

    const result = await syncSkills(root);

    expect(result).toEqual({
      written: ['cr-now/SKILL.md', 'logs/SKILL.md'],
      removed: ['gone/deep/SKILL.md'],
    });
    expect(existsSync(path.join(root, '.agents/skills/gone'))).toBe(false);
    expect(await readFile(path.join(root, '.agents/skills/cr-now/SKILL.md'), 'utf8')).toBe(
      await readFile(path.join(root, '.claude/skills/cr-now/SKILL.md'), 'utf8'),
    );
    expect(await lintSkills(options())).toEqual([]);
    // A second run has nothing to do.
    expect(await syncSkills(root)).toEqual({ written: [], removed: [] });
  });
});
