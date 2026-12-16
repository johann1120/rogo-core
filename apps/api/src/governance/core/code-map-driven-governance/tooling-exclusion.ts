// Does the repo's own tooling leave `_rogo/` alone? (review-gate-robustness 2b)
//
// Rogo commits its step files into the governed repo — `_rogo/change-requests/**`
// (JSON, NDJSON, Markdown), decisions, map proposals. A formatter or linter
// that covers the whole tree judges them against the repo's style: prod CR-1's
// dev gate went red twice on nexus-pipeline's biome (`"**"`, tabs) flagging 24
// of Rogo's own 2-space `result.json` files, and the PR's own CI runs the same
// lint. So the fix belongs in the repo's config, and this is the check that
// says so: biome's `files.includes`, `.prettierignore`, and the eslint config's
// ignores must each exclude `_rogo/` when that tool is configured at all.
//
// Reads the files' TEXT and executes nothing — an eslint config is JavaScript,
// and running a governed repo's code to lint its map is not this lint's job.
// So the eslint answer is textual: the config names `_rogo` in a pattern.

import { errorMessage, isRecord, normalizeRepoPath } from '@rogo/api-schemas/primitives';
import { getGovernanceLog } from '../ports/GovernanceLog.port.js';

export interface ToolingFiles {
  // Root `biome.json` / `biome.jsonc`, as text; null when absent.
  biome: { file: string; text: string } | null;
  // Whether prettier is configured at the root (a `.prettierrc*`,
  // `prettier.config.*`, or a `prettier` key in package.json).
  prettierConfigured: boolean;
  // Root `.prettierignore`, as text; null when absent.
  prettierIgnore: string | null;
  // Root flat config (`eslint.config.*`) or legacy `.eslintrc*`, as text.
  eslint: { file: string; text: string } | null;
  // Root `.eslintignore` (the legacy config's ignore file); null when absent.
  eslintIgnore: string | null;
}

export interface ToolingFinding {
  tool: 'biome' | 'prettier' | 'eslint';
  message: string;
  // Why, when the message alone does not say: a config that does not parse keeps its parse
  // error here (run-logging 16.2). The message is what the gate compares, so it stays as it was.
  detail?: string;
}

// The patterns that name the whole folder. A subfolder does not count: Rogo
// writes beyond `change-requests/` (decisions, map proposals).
const ROGO_FOLDER = new Set(
  ['_rogo', '_rogo/', '_rogo/**', '_rogo/**/*'].flatMap((p) => [p, `/${p}`, `**/${p}`]),
);
// A quoted string in JavaScript source — bounded, so the scan stays linear.
const QUOTED = /['"`]([^'"`\n]{1,200})['"`]/g;

// The root configs the tooling check reads — text only, nothing executed — through `read` (a
// repo-root-relative name → its text, null when absent): a worktree on disk (`pnpm code-map:lint`)
// or a branch at a commit (the phase commit's `map_lint_new_findings`, 15-functional-domain-gates).
export async function readToolingFiles(
  read: (name: string) => Promise<string | null>,
): Promise<ToolingFiles> {
  const firstOf = async (names: string[]) => {
    for (const file of names) {
      const text = await read(file);
      if (text !== null) return { file, text };
    }
    return null;
  };
  const packageJson = await read('package.json');
  const prettierConfig = await firstOf([
    ...['', '.json', '.json5', '.yaml', '.yml', '.toml', '.js', '.cjs', '.mjs', '.ts'].map(
      (ext) => `.prettierrc${ext}`,
    ),
    ...['js', 'cjs', 'mjs', 'ts'].map((ext) => `prettier.config.${ext}`),
  ]);
  return {
    biome: await firstOf(['biome.json', 'biome.jsonc']),
    prettierConfigured:
      prettierConfig !== null || (packageJson !== null && /"prettier"\s*:/.test(packageJson)),
    prettierIgnore: await read('.prettierignore'),
    eslint: await firstOf([
      ...['js', 'mjs', 'cjs', 'ts', 'mts', 'cts'].map((ext) => `eslint.config.${ext}`),
      ...['', '.js', '.cjs', '.json', '.yaml', '.yml'].map((ext) => `.eslintrc${ext}`),
    ]),
    eslintIgnore: await read('.eslintignore'),
  };
}

export function toolingFindings(files: ToolingFiles): ToolingFinding[] {
  return [biomeFinding(files), prettierFinding(files), eslintFinding(files)].filter(
    (finding): finding is ToolingFinding => finding !== null,
  );
}

function biomeFinding(files: ToolingFiles): ToolingFinding | null {
  if (files.biome === null) return null;
  const parsed = parseJsonc(files.biome.text);
  if ('problem' in parsed) {
    getGovernanceLog().debug(
      { path: files.biome.file, problem: parsed.problem },
      'code_map.tooling.config_unparsable',
    );
    return {
      tool: 'biome',
      message: `${files.biome.file} does not parse, so whether it covers _rogo/ cannot be read`,
      detail: parsed.problem,
    };
  }
  const config = parsed.config;
  const filesSection = asRecord(config['files']);
  // Biome 2: `files.includes`, `!pattern` to exclude. Biome 1: `files.ignore`.
  const includes = stringList(filesSection?.['includes']);
  const ignore = stringList(filesSection?.['ignore']);
  if (includes.some((p) => p.startsWith('!') && ROGO_FOLDER.has(p.slice(1)))) return null;
  if (ignore.some((p) => ROGO_FOLDER.has(p))) return null;
  // An `includes` whose every positive pattern is rooted elsewhere never
  // reaches `_rogo/` at all.
  if (includes.length > 0 && !includes.some((p) => !p.startsWith('!') && reachesRoot(p))) {
    return null;
  }
  return {
    tool: 'biome',
    message: `${files.biome.file} covers _rogo/ — add "!_rogo" to files.includes`,
  };
}

function prettierFinding(files: ToolingFiles): ToolingFinding | null {
  if (!files.prettierConfigured) return null;
  if (ignoreFileExcludes(files.prettierIgnore)) return null;
  return { tool: 'prettier', message: 'prettier covers _rogo/ — add "_rogo/" to .prettierignore' };
}

function eslintFinding(files: ToolingFiles): ToolingFinding | null {
  if (files.eslint === null) return null;
  const quoted = [...files.eslint.text.matchAll(QUOTED)].map((match) => match[1] ?? '');
  if (quoted.some((q) => ROGO_FOLDER.has(q)) || ignoreFileExcludes(files.eslintIgnore)) {
    return null;
  }
  return {
    tool: 'eslint',
    message: `${files.eslint.file} covers _rogo/ — add "_rogo/**" to its ignores`,
  };
}

function ignoreFileExcludes(text: string | null): boolean {
  if (text === null) return false;
  return text
    .split('\n')
    .map((line) => line.trim())
    .some((line) => ROGO_FOLDER.has(line));
}

// A positive glob that can match a path at the repo root: `**`, `*.json`,
// `**/*.{json,md}`, `./**` — anything not anchored in some other folder. Read
// as a repo path (`normalizeRepoPath`), so `./` and a trailing `/` go; one
// that is not a repo path (absolute, or climbing out) reaches nothing here.
function reachesRoot(pattern: string): boolean {
  const p = normalizeRepoPath(pattern);
  return p !== null && (p.startsWith('*') || p.startsWith('_rogo'));
}

// biome.jsonc allows comments and trailing commas. What does not parse — or parses to
// something other than an object — says why: the SyntaxError's message is the finding's detail.
function parseJsonc(text: string): { config: Record<string, unknown> } | { problem: string } {
  let value: unknown;
  try {
    value = JSON.parse(stripJsonc(text));
  } catch (error) {
    return { problem: errorMessage(error) };
  }
  const config = asRecord(value);
  return config === null ? { problem: 'not a JSON object' } : { config };
}

// One pass, string-aware: drops `//` and `/* */` comments and a comma that
// only precedes a closing bracket. A regex over the whole text would either
// backtrack or eat a `//` inside a string (a `$schema` URL).
function stripJsonc(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const skipped = pastIgnorable(text, i);
    if (skipped !== i) {
      i = skipped;
    } else if (text.charAt(i) === '"') {
      const end = stringEnd(text, i);
      out += text.slice(i, end);
      i = end;
    } else {
      out += text.charAt(i);
      i += 1;
    }
  }
  return out;
}

// Past a comment, or past a comma that only precedes a closing bracket; `i`
// itself when neither starts here.
function pastIgnorable(text: string, i: number): number {
  const two = text.slice(i, i + 2);
  if (two === '//') {
    const eol = text.indexOf('\n', i);
    return eol === -1 ? text.length : eol;
  }
  if (two === '/*') {
    const close = text.indexOf('*/', i + 2);
    return close === -1 ? text.length : close + 2;
  }
  return text.charAt(i) === ',' && closesNext(text, i + 1) ? i + 1 : i;
}

// Index just past the string literal that opens at `start`.
function stringEnd(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length && text.charAt(i) !== '"') i += text.charAt(i) === '\\' ? 2 : 1;
  return i + 1;
}

// Whether the next non-space character after `from` closes an object or array.
function closesNext(text: string, from: number): boolean {
  let i = from;
  while (i < text.length && /\s/.test(text.charAt(i))) i += 1;
  return text.charAt(i) === '}' || text.charAt(i) === ']';
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}
