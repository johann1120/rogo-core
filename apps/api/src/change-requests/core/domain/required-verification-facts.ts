// What runs outside the developer (developer-loop-speed-and-judge-convergence 5.2, 5.3): the
// repository's required verification scripts, which `local_verification` runs on a managed lease
// (`verify.ts`, `_docs/repo-management.md` "Required phase checks"), and the full gate
// `check:all`. The planner's brief names them as facts and the release-plan gate refuses a
// developer step whose `doneMeans` names one: a developer's sandbox has no Docker and no root,
// so a step that asks it to run them can never be honestly `done`.
//
// The match is on command and script NAMES only — the configured command, the package script it
// runs (`pnpm e2e:smoke` → `e2e:smoke`, or a package script whose body is or calls the
// command), and the script file a `bash <file>` command runs. Prose that paraphrases them is the
// plan reviewer's to catch.

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { normalizeRepoPath, splitLines } from '@rogo/api-schemas/primitives';

import { isAbsence } from '../../../shared/core/domain/absent-on.js';
import { commandKey } from '../../../shared/core/domain/command-key.js';

import { readRequiredVerificationScripts } from './verification-settings.js';

// One required script as the planner is told it and the gate matches it.
export interface RequiredVerificationFact {
  // The settings key (`browser-smoke`).
  name: string;
  // The configured command, as the settings hold it (`pnpm e2e:smoke`).
  command: string;
  // The other names the same run goes by: the package script(s) it runs and the script file it
  // executes. Never the command itself, never `name` (a settings key is not something a step can
  // run).
  aliases: string[];
}

// Run outside the developer whatever the repository's settings say: the full gate.
export const OUTSIDE_DEVELOPER_SCRIPTS: readonly string[] = ['check:all'];

// Package managers whose `<pm> [run] <name>` runs a package script.
const PACKAGE_MANAGERS = new Set(['pnpm', 'npm', 'yarn', 'bun']);
// Package-manager subcommands that are never a script name.
const PM_BUILTINS = new Set(['install', 'i', 'add', 'exec', 'dlx', 'x', 'test', 'run', 'ci']);
// Shells a script file is run through: `bash scripts/x.sh`.
const SHELLS = new Set(['sh', 'bash', 'zsh']);
const SCRIPT_NAME = /^[\w:.-]+$/;
const SCRIPT_FILE = /^[\w./-]+\.(?:sh|bash|mjs|cjs|js|ts)$/;

// The package script a `<pm> [run] <name>` command runs; null for any other command.
function packageScriptRun(tokens: readonly string[]): string | null {
  const [pm, ...rest] = tokens;
  if (pm === undefined || !PACKAGE_MANAGERS.has(pm)) return null;
  const args = rest[0] === 'run' ? rest.slice(1) : rest;
  const [name] = args;
  if (args.length !== 1 || name === undefined || PM_BUILTINS.has(name)) return null;
  return SCRIPT_NAME.test(name) ? name : null;
}

// The script file a command runs directly or through a shell, as a repo path
// (`normalizeRepoPath`: `./x.sh` is `x.sh`); one that is not a repo path (absolute, or climbing
// out with `..`) as written. Null for any other command.
function scriptFileRun(tokens: readonly string[]): string | null {
  const [first, second] = tokens;
  const file = first !== undefined && SHELLS.has(first) ? second : first;
  if (file === undefined || !SCRIPT_FILE.test(file)) return null;
  return normalizeRepoPath(file) ?? file;
}

// Options that choose WHERE a run happens, not WHAT it runs, each with its one value: dropped
// before two invocations are compared. `--shards 1` is what verification-smoke.sh passes, and
// e2e-stack.sh accepts it as a no-op on its one stack.
const PLACEMENT_OPTIONS = new Set(['--shards']);

// A shell command line as words: quotes dropped, redirections (`>/dev/null`, `2>&1`) left out.
function words(line: string): string[] {
  return commandKey(line.replaceAll('"', '').replaceAll("'", ''))
    .split(' ')
    .filter((word) => word !== '' && !/^\d?>/.test(word));
}

// The last command a shell line runs: its final `&&`, `||` or `;` segment.
function lastSegment(line: string): string {
  return line.split(/&&|\|\||;/).at(-1) ?? '';
}

// An invocation of a script file, normalised so two spellings of the same call compare equal:
// the file by its name alone (`scripts/x.sh`, `$here/x.sh` and `./x.sh` are all `x.sh`), a
// leading shell or `exec` dropped, placement options left out. Null when the line does not run a
// script file — only a script file's call is compared, never a bare tool's (`pnpm test`).
function scriptInvocation(line: string): string | null {
  let tokens = words(line);
  if (tokens[0] === 'exec') tokens = tokens.slice(1);
  if (tokens[0] !== undefined && SHELLS.has(tokens[0])) tokens = tokens.slice(1);
  const [file, ...args] = tokens;
  const name = file === undefined ? '' : file.slice(file.lastIndexOf('/') + 1);
  if (!SCRIPT_FILE.test(name)) return null;
  const kept: string[] = [];
  let skipValue = false;
  for (const arg of args) {
    if (skipValue) skipValue = false;
    else if (PLACEMENT_OPTIONS.has(arg)) skipValue = true;
    else kept.push(arg);
  }
  return [name, ...kept].join(' ');
}

// The call a script file ends on: its last command line (comments and blank lines skipped,
// `\` continuations joined), that line's last segment, as `scriptInvocation` normalises it.
// What a script ends on is what it is for — the earlier lines bring up and check what that call
// needs.
export function terminalInvocationOfScript(content: string): string | null {
  const lines = splitLines(content.replaceAll('\\\n', ' '))
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
  const last = lines.at(-1);
  return last === undefined ? null : scriptInvocation(lastSegment(last));
}

// The names a required command also goes by in this repository. Pure: `packageScripts` is the
// root `package.json`'s `scripts` (empty when unreadable); `scriptFiles` the content of the
// script file the command runs, by its repo-relative path (absent when it runs none or it could
// not be read).
//
// A package script is an alias when one of its segments IS the command, when it runs the same
// script file, or when it ENDS on the same call the command's script file ends on
// (`terminalInvocationOfScript`): `bash scripts/verification-smoke.sh` ends on
// `"$here/e2e-stack.sh" --shards 1 test --smoke`, and `e2e:smoke`'s body ends on
// `scripts/e2e-stack.sh test --smoke` — the same `e2e-stack.sh test --smoke`. A script that ends
// on another call (`e2e-stack.sh down`, `e2e-stack.sh wait`) is not one.
export function requiredCommandAliases(
  command: string,
  packageScripts: Readonly<Record<string, string>>,
  scriptFiles: ReadonlyMap<string, string> = new Map(),
): string[] {
  const normalised = commandKey(command);
  const tokens = normalised.split(' ');
  const aliases = new Set<string>();
  const script = packageScriptRun(tokens);
  if (script !== null) aliases.add(script);
  const file = scriptFileRun(tokens);
  if (file !== null) aliases.add(file);
  const content = file === null ? undefined : scriptFiles.get(file);
  const terminal = content === undefined ? null : terminalInvocationOfScript(content);
  for (const [name, body] of Object.entries(packageScripts)) {
    const segments = body.split(/&&|\|\||;/).map((segment) => commandKey(segment));
    const runsFile =
      file !== null && segments.some((segment) => scriptFileRun(segment.split(' ')) === file);
    const endsAlike = terminal !== null && scriptInvocation(lastSegment(body)) === terminal;
    if (segments.includes(normalised) || runsFile || endsAlike) aliases.add(name);
  }
  aliases.delete(normalised);
  return [...aliases];
}

// The required scripts as facts. Pure: settings in, facts out. A malformed requirement yields
// none here — `local_verification` parks on it, and the planner is not the place to say so.
export function requiredVerificationFacts(
  settings: Record<string, unknown>,
  packageScripts: Readonly<Record<string, string>>,
  scriptFiles: ReadonlyMap<string, string> = new Map(),
): RequiredVerificationFact[] {
  const required = readRequiredVerificationScripts(settings);
  if (required.error !== undefined) return [];
  return required.scripts.map((script) => ({
    name: script.name,
    command: script.command,
    aliases: requiredCommandAliases(script.command, packageScripts, scriptFiles),
  }));
}

// A file these facts could not read, handed to the caller so it can log it: the domain does not
// log (run-logging 7.1/7.2). The outcome is the same either way — the file reads as absent.
export interface UnreadableFactSource {
  source: 'package.json' | 'script_file';
  // Repo-relative.
  path: string;
  error: unknown;
  // Not there (ENOENT, ENOTDIR): the expected answer, not a failure.
  absent: boolean;
}

export type OnUnreadableFactSource = (unreadable: UnreadableFactSource) => void;

// A `package.json`'s string-valued `scripts`, and the parse error when it is not JSON (the
// scripts then empty, as they always were).
export function parsePackageScriptsRead(json: string): {
  scripts: Record<string, string>;
  error?: unknown;
} {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (error) {
    return { scripts: {}, error };
  }
  const scripts =
    raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>)['scripts'] : null;
  if (scripts === null || typeof scripts !== 'object' || Array.isArray(scripts))
    return { scripts: {} };
  return {
    scripts: Object.fromEntries(
      Object.entries(scripts as Record<string, unknown>).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    ),
  };
}

// A `package.json`'s string-valued `scripts`; empty when it has none or is not JSON.
export function parsePackageScripts(json: string): Record<string, string> {
  return parsePackageScriptsRead(json).scripts;
}

// The root `package.json`'s scripts in a worktree; empty when it cannot be read or parsed, which
// `onUnreadable` is told.
export async function readPackageScripts(
  worktreePath: string,
  onUnreadable?: OnUnreadableFactSource,
): Promise<Record<string, string>> {
  let json: string;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the worktree's own root package.json, a fixed name under a path Rogo resolved.
    json = await readFile(path.join(worktreePath, 'package.json'), 'utf8');
  } catch (error) {
    onUnreadable?.({
      source: 'package.json',
      path: 'package.json',
      error,
      absent: isAbsence(error, ['ENOENT', 'ENOTDIR']),
    });
    return {};
  }
  const read = parsePackageScriptsRead(json);
  if (read.error !== undefined)
    onUnreadable?.({
      source: 'package.json',
      path: 'package.json',
      error: read.error,
      absent: false,
    });
  return read.scripts;
}

// The repo-relative script file a required command runs, when it runs one inside the worktree —
// never an absolute path or one that climbs out (`..`). Read by `readRequiredVerificationFacts`
// (off disk) and the fake gatherer (off its map).
export function requiredScriptFile(command: string): string | null {
  const file = scriptFileRun(commandKey(command).split(' '));
  return file === null ? null : normalizeRepoPath(file);
}

// The required scripts of a repository whose settings are in hand, aliases read off the worktree.
// Reads `package.json`, and each script file a required command runs, only when a script is
// required.
export async function readRequiredVerificationFacts(
  settings: Record<string, unknown>,
  worktreePath: string,
  onUnreadable?: OnUnreadableFactSource,
): Promise<RequiredVerificationFact[]> {
  const required = readRequiredVerificationScripts(settings);
  if (required.error !== undefined || required.scripts.length === 0) return [];
  const scriptFiles = new Map<string, string>();
  for (const script of required.scripts) {
    const file = requiredScriptFile(script.command);
    if (file === null) continue;
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- a repo-relative script path the operator's settings name, never absolute nor climbing out.
      scriptFiles.set(file, await readFile(path.join(worktreePath, file), 'utf8'));
    } catch (error) {
      // Unreadable: the command keeps the aliases its name and package.json give it.
      onUnreadable?.({
        source: 'script_file',
        path: file,
        error,
        absent: isAbsence(error, ['ENOENT', 'ENOTDIR']),
      });
    }
  }
  return requiredVerificationFacts(
    settings,
    await readPackageScripts(worktreePath, onUnreadable),
    scriptFiles,
  );
}

// Every name a `doneMeans` entry may not carry: each fact's command and aliases, and the
// scripts that always run outside the developer.
export function outsideDeveloperNames(facts: readonly RequiredVerificationFact[]): string[] {
  return [
    ...new Set([
      ...facts.flatMap((fact) => [commandKey(fact.command), ...fact.aliases]),
      ...OUTSIDE_DEVELOPER_SCRIPTS,
    ]),
  ];
}

// The outside-the-developer names a text carries, each once, in `names` order. A name matches as
// a whole token — `e2e:smoke` is not found in `e2e:smoke-web`, nor `check:all` in `precheck:all`
// — case-sensitively, as a shell would read it; a command's internal spacing may differ. A path
// alias also matches by its file name (`verification-smoke.sh`).
export function namedOutsideDeveloper(text: string, names: readonly string[]): string[] {
  const hits: string[] = [];
  for (const name of names) {
    const candidates = name.includes('/') ? [name, name.slice(name.lastIndexOf('/') + 1)] : [name];
    if (candidates.some((candidate) => containsToken(text, candidate))) hits.push(name);
  }
  return hits;
}

// Characters that continue a script or command name. A path separator ends one on the left, so
// `./scripts/x.sh` names `scripts/x.sh`; a sentence's closing `.` or `:` ends one on the right.
const TOKEN_CHAR = /[\w:./-]/;
const LEADING_CHAR = /[\w:.-]/;

// Whether `text` carries `token` as a whole name. Whitespace inside either is compared as one
// space, so a command's internal spacing may differ.
function containsToken(text: string, token: string): boolean {
  const haystack = commandKey(text);
  const needle = commandKey(token);
  if (needle === '') return false;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
    const before = at === 0 ? '' : haystack.charAt(at - 1);
    if (before !== '' && LEADING_CHAR.test(before)) continue;
    if (endsToken(haystack, at + needle.length)) return true;
  }
  return false;
}

function endsToken(text: string, end: number): boolean {
  const after = text.charAt(end);
  if (after === '' || !TOKEN_CHAR.test(after)) return true;
  if (after !== '.' && after !== ':') return false;
  const next = text.charAt(end + 1);
  return next === '' || !TOKEN_CHAR.test(next);
}
