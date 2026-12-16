// The repo's skill pair, kept equal (_plans/mvp-rework/14-skills-for-my-sessions.md, 2.3). Claude
// Code reads `.claude/skills/`, Codex reads `.agents/skills/`; the first is the source and
// `pnpm skills:sync` copies it to the second. This lint, inside `pnpm lint`, fails on:
//
//   - any difference between the two trees (a file in one only, or bytes that differ);
//   - a skill folder whose `SKILL.md` frontmatter `name` is not the folder's name, or has no
//     `description` (Codex loads a skill by both). `_`-prefixed folders (`_rogo/`, a policy
//     only) skip this check; byte equality still covers them;
//   - an `answer_*` tool a `SKILL.md` names that the editor bridge's answer table lacks;
//   - once the editor bridge exists: `.mcp.json` without `rogo-local`, `rogo-develop` and
//     `rogo-prod`, each with its `--env` and `--client claude_code`.
//
//   pnpm lint:skills
//
// Exit 1 on any finding, each naming its file.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the repo root */

import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

import { harnessIdSchema } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';

import { ANSWER_TOOL_NAMES } from '../src/change-requests/core/agent-interface/answers/compose.js';

export const SOURCE_DIR = '.claude/skills';
export const COPY_DIR = '.agents/skills';

// The editor clients a harness config names (`x-rogo-client`); this repo's `.mcp.json` is Claude
// Code's, so its servers pass `claude_code`.
const EDITOR_CLIENTS = harnessIdSchema.extract(['claude_code', 'codex']);
const MCP_CLIENT = EDITOR_CLIENTS.enum.claude_code;
export const EDITOR_ENVIRONMENTS = ['local', 'develop', 'prod'] as const;

// Where the editor bridge lives; its servers are required in `.mcp.json` once it does.
export const EDITOR_BRIDGE = 'apps/api/src/platform/features/mcp/editor/cli.ts';

export interface SkillsLintOptions {
  // The repository root.
  root: string;
  // The editor bridge's answer table: every `answer_*` tool it serves.
  answerTools: ReadonlySet<string>;
  // Require the three `rogo-*` servers in `.mcp.json`.
  editorServers: boolean;
}

export interface SkillsFinding {
  // Relative to the root.
  file: string;
  message: string;
}

// Every file under `dir`, relative to it, sorted; none when it does not exist.
export async function filesUnder(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .toSorted((a, b) => a.localeCompare(b));
}

async function treeDrift(root: string): Promise<SkillsFinding[]> {
  const source = path.join(root, SOURCE_DIR);
  const copy = path.join(root, COPY_DIR);
  const [sourceFiles, copyFiles] = await Promise.all([filesUnder(source), filesUnder(copy)]);
  const inCopy = new Set(copyFiles);
  const inSource = new Set(sourceFiles);
  const findings: SkillsFinding[] = [];
  for (const file of sourceFiles) {
    if (!inCopy.has(file)) {
      findings.push({
        file: `${COPY_DIR}/${file}`,
        message: `missing: ${SOURCE_DIR}/${file} has no copy — run \`pnpm skills:sync\``,
      });
      continue;
    }
    const [a, b] = await Promise.all([
      readFile(path.join(source, file)),
      readFile(path.join(copy, file)),
    ]);
    if (!a.equals(b)) {
      findings.push({
        file: `${COPY_DIR}/${file}`,
        message: `differs from ${SOURCE_DIR}/${file} — edit the source, then run \`pnpm skills:sync\``,
      });
    }
  }
  for (const file of copyFiles) {
    if (!inSource.has(file)) {
      findings.push({
        file: `${COPY_DIR}/${file}`,
        message: `not in ${SOURCE_DIR} — add it there, or run \`pnpm skills:sync\` to remove it`,
      });
    }
  }
  return findings;
}

// The frontmatter's top-level `key: value` lines; null when the file has none.
export function frontmatterOf(text: string): Map<string, string> | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (match === null) return null;
  const fields = new Map<string, string>();
  for (const line of (match[1] ?? '').split(/\r?\n/)) {
    const colon = line.indexOf(':');
    const key = colon === -1 ? '' : line.slice(0, colon);
    if (!/^[A-Za-z_][\w-]*$/.test(key)) continue;
    const raw = line.slice(colon + 1).trim();
    const quote = raw.slice(0, 1);
    const quoted = raw.length >= 2 && (quote === '"' || quote === "'") && raw.endsWith(quote);
    fields.set(key, quoted ? raw.slice(1, -1) : raw);
  }
  return fields;
}

async function skillNames(root: string): Promise<SkillsFinding[]> {
  const source = path.join(root, SOURCE_DIR);
  // None here: the skills live in the person's own `~/.claude/skills` (claude-config).
  if (!existsSync(source)) return [];
  const findings: SkillsFinding[] = [];
  const entries = await readdir(source, { withFileTypes: true });
  const folders = entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_'))
    .map((entry) => entry.name)
    .toSorted((a, b) => a.localeCompare(b));
  for (const folder of folders) {
    const file = `${SOURCE_DIR}/${folder}/SKILL.md`;
    const full = path.join(root, file);
    if (!existsSync(full)) {
      findings.push({ file, message: 'missing: every skill folder holds a SKILL.md' });
      continue;
    }
    const fields = frontmatterOf(await readFile(full, 'utf8'));
    if (fields === null) {
      findings.push({ file, message: 'no frontmatter: `name` and `description` are required' });
      continue;
    }
    const name = fields.get('name');
    if (name === undefined || name === '') {
      findings.push({ file, message: `no \`name\`: it must be \`${folder}\`, the folder's name` });
    } else if (name !== folder) {
      findings.push({
        file,
        message: `\`name: ${name}\` is not the folder's name \`${folder}\``,
      });
    }
    if ((fields.get('description') ?? '') === '') {
      findings.push({ file, message: 'no `description`' });
    }
  }
  return findings;
}

async function answerTools(root: string, known: ReadonlySet<string>): Promise<SkillsFinding[]> {
  const findings: SkillsFinding[] = [];
  for (const file of await filesUnder(path.join(root, SOURCE_DIR))) {
    if (path.basename(file) !== 'SKILL.md') continue;
    const text = await readFile(path.join(root, SOURCE_DIR, file), 'utf8');
    // A tool name, not a `key:<value>` (cr:test's `answer_used:<questionId>` assert).
    const named = new Set(text.match(/\banswer_[a-z][a-z_]*\b(?!:)/g));
    for (const tool of [...named].toSorted((a, b) => a.localeCompare(b))) {
      if (known.has(tool)) continue;
      findings.push({
        file: `${SOURCE_DIR}/${file}`,
        message: `names \`${tool}\`, which the editor bridge's answer table does not serve`,
      });
    }
  }
  return findings;
}

interface McpServer {
  command?: unknown;
  args?: unknown;
}

// The value after `flag` in `args`, or null.
function argAfter(args: readonly unknown[], flag: string): string | null {
  const at = args.indexOf(flag);
  const value = at === -1 ? undefined : args[at + 1];
  return typeof value === 'string' ? value : null;
}

async function mcpServers(root: string): Promise<SkillsFinding[]> {
  const file = '.mcp.json';
  const full = path.join(root, file);
  if (!existsSync(full))
    return [{ file, message: 'missing: the editor servers are configured here' }];
  let servers: Map<string, McpServer>;
  try {
    const parsed = JSON.parse(await readFile(full, 'utf8')) as { mcpServers?: unknown };
    servers = new Map(Object.entries((parsed.mcpServers ?? {}) as Record<string, McpServer>));
  } catch (error) {
    return [{ file, message: `not JSON: ${errorMessage(error)}` }];
  }
  const findings: SkillsFinding[] = [];
  for (const environment of EDITOR_ENVIRONMENTS) {
    const name = `rogo-${environment}`;
    const server = servers.get(name);
    if (server === undefined) {
      findings.push({ file, message: `no \`${name}\` server` });
      continue;
    }
    const args = Array.isArray(server.args) ? (server.args as unknown[]) : [];
    const env = argAfter(args, '--env');
    if (env !== environment) {
      findings.push({
        file,
        message: `\`${name}\` passes \`--env ${env ?? '(none)'}\`, not \`--env ${environment}\``,
      });
    }
    const client = argAfter(args, '--client');
    if (client !== MCP_CLIENT) {
      findings.push({
        file,
        message: `\`${name}\` passes \`--client ${client ?? '(none)'}\`, not \`--client ${MCP_CLIENT}\``,
      });
    }
  }
  return findings;
}

export async function lintSkills(options: SkillsLintOptions): Promise<SkillsFinding[]> {
  const findings = [
    ...(await treeDrift(options.root)),
    ...(await skillNames(options.root)),
    ...(await answerTools(options.root, options.answerTools)),
    ...(options.editorServers ? await mcpServers(options.root) : []),
  ];
  return findings;
}

// The repository root, from this file's place in it.
export const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');

async function main(): Promise<void> {
  const findings = await lintSkills({
    root: REPO_ROOT,
    // The editor bridge's answer table (14, 3.5): a skill may name only the `answer_*` tools it
    // serves.
    answerTools: ANSWER_TOOL_NAMES,
    editorServers: existsSync(path.join(REPO_ROOT, EDITOR_BRIDGE)),
  });
  if (findings.length === 0) {
    console.log(`lint:skills: ${SOURCE_DIR} and ${COPY_DIR} agree`);
    return;
  }
  for (const finding of findings) console.error(`${finding.file}: ${finding.message}`);
  console.error(`lint:skills: ${String(findings.length)} finding(s)`);
  process.exitCode = 1;
}

// Imported by its spec; run by the entrypoint.
if (process.argv[1]?.endsWith('skills-lint.ts') === true) {
  await main();
}
