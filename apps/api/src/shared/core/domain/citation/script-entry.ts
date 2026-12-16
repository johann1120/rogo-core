// The file a `package.json` script runs, followed through pnpm's hand-off to another workspace
// package (verified-review-cycle 11.2) — what a `command` claim's flag is checked in
// (`claim-checks.ts` `checkCommand`), and what the gate's resolver reads for it
// (`structured-contract/claim-facts.ts`). One function for both, so the check never looks in a
// file the resolver did not read, nor the other way round.
//
//   a script that runs its own file          `tsx scripts/x.ts`, `bash scripts/y.sh` — the first
//                                            word naming a script file, from the script's package
//   pnpm handing on to another package       `pnpm --filter <pkg> exec <runner> <file>`,
//                                            `pnpm -F <pkg> <script>`, `pnpm --filter <pkg> run
//                                            <script>`, `pnpm -C <dir> …` / `--dir <dir>`, `-w` —
//                                            anywhere in the command (`docker compose exec api
//                                            pnpm --filter @rogo/api exec tsx scripts/x.ts`)
//   pnpm running a script of its own package `pnpm run <script>` / `pnpm <script>`, when the
//                                            command names no script file itself
//
// Where one pnpm option says to run; null for an option that says nothing about it.
function optionTarget(name: string, value: string | undefined): Target | null {
  switch (name) {
    case '--filter':
    case '-F': {
      return filterTarget(value ?? '');
    }
    case '-C':
    case '--dir': {
      return { by: 'dir', dir: value ?? '' };
    }
    case '-w':
    case '--workspace-root': {
      return { by: 'root' };
    }
    case '-r':
    case '--recursive': {
      return { by: 'several', filter: name };
    }
    default: {
      return null;
    }
  }
}

// A filter by path (`./apps/api`, `{apps/api}`) is the directory, from the script's package; a
// filter by name (`@rogo/api`) is the workspace package of that name, found among the workspace's
// own globs (`pnpm-workspace.yaml`, else the root `package.json`'s `workspaces`): a `dir/*` glob is
// looked up as `dir/<name without its scope>`. A filter that selects several packages (`...`,
// `*`, `!`) is followed nowhere. Each hop is bounded (`MAX_HOPS`).
//
// Pure: the files come in as data. What is not there yet comes back as `read` — the paths to read
// before asking again — never a guess.

import { dirOf, normalizeRepoPath } from '@rogo/api-schemas/primitives';
import { parseDocument } from 'yaml';

// A file as the follower reads it — structurally the checks' `ClaimFileRead` (`claim-checks.ts`),
// so their reads are taken as they are.
type FileRead = { readonly read: 'ok'; readonly content: string } | { readonly read: string };
// A package.json's scripts — structurally the checks' `PackageScriptsFact`.
type PackageScripts = Readonly<Record<string, string>> | 'unknown';

/** A word naming a script file a runner runs. */
export const SCRIPT_ENTRY_RE = /\.(?:[cm]?[jt]s|sh)$/u;

/** Where a script's own file is. */
export type ScriptEntry =
  // The repo path of the file the script runs, and whether pnpm handed it on to get there.
  | { readonly kind: 'entry'; readonly path: string; readonly handedOn: boolean }
  // Read these first, then ask again.
  | { readonly kind: 'read'; readonly paths: readonly string[] }
  // It runs no script file of its own, or the hand-off cannot be followed; why, in words.
  | { readonly kind: 'none'; readonly why: string };

/** What the follower reads: the files read so far, and each `package.json`'s scripts. */
export interface ScriptEntryFacts {
  readonly files: ReadonlyMap<string, FileRead>;
  readonly packageScripts: ReadonlyMap<string, PackageScripts>;
}

const MAX_HOPS = 4;
const ROOT_PACKAGE = 'package.json';
const WORKSPACE_FILE = 'pnpm-workspace.yaml';

// pnpm's own commands: a word after the options that is one of these is no script of the package.
const PNPM_BUILTINS: ReadonlySet<string> = new Set([
  'add',
  'audit',
  'create',
  'deploy',
  'dlx',
  'env',
  'fetch',
  'i',
  'import',
  'init',
  'install',
  'licenses',
  'link',
  'list',
  'ls',
  'outdated',
  'pack',
  'patch',
  'prune',
  'publish',
  'rebuild',
  'remove',
  'rm',
  'root',
  'setup',
  'store',
  'unlink',
  'up',
  'update',
  'why',
]);

// Options of pnpm's that take a value as the next word.
const VALUE_OPTIONS: ReadonlySet<string> = new Set([
  '--filter',
  '-F',
  '-C',
  '--dir',
  '--reporter',
  '--loglevel',
  '--workspace-concurrency',
]);

/**
 * The file `script` of the package at `ownerPackage` (a repo path to a `package.json`) runs: its
 * command, `command`, read as above.
 */
export function scriptEntryOf(
  ownerPackage: string,
  command: string,
  facts: ScriptEntryFacts,
): ScriptEntry {
  let owner = ownerPackage;
  let text = command;
  let handedOn = false;
  for (let hop = 0; hop < MAX_HOPS; hop += 1) {
    const step = stepOf(owner, text, facts);
    if (step.kind !== 'script') {
      return step.kind === 'entry' ? { ...step, handedOn: handedOn || step.handedOn } : step;
    }
    const scripts = facts.packageScripts.get(step.pkg);
    if (scripts === undefined) {
      const read = facts.files.get(step.pkg);
      if (read === undefined) return { kind: 'read', paths: [step.pkg] };
      return { kind: 'none', why: `${step.pkg} is not there to read the "${step.script}" script` };
    }
    if (scripts === 'unknown') return { kind: 'none', why: `${step.pkg} could not be read` };
    const next = new Map(Object.entries(scripts)).get(step.script);
    if (next === undefined) {
      return { kind: 'none', why: `${step.pkg} has no script "${step.script}" to follow` };
    }
    owner = step.pkg;
    text = next;
    handedOn = handedOn || step.pkg !== ownerPackage;
  }
  return { kind: 'none', why: `the script hands on more than ${String(MAX_HOPS)} times` };
}

// One hop: the entry, a script of a package to follow, a read, or nothing.
type Step =
  | ScriptEntry
  | { readonly kind: 'script'; readonly pkg: string; readonly script: string };

function stepOf(owner: string, command: string, facts: ScriptEntryFacts): Step {
  const words = command.split(/\s+/u).filter((word) => word !== '');
  const ownerDir = dirOf(owner);
  const at = words.indexOf('pnpm');
  const handOff = at === -1 ? null : pnpmHandOffOf(words.slice(at + 1));
  // pnpm handing on to another package: followed there.
  if (handOff !== null && handOff.target !== null) {
    const dir = targetDirOf(handOff.target, ownerDir, facts);
    if (dir.kind !== 'dir') return dir;
    return runIn(dir.dir, handOff, true);
  }
  // A script file the command names: from the script's own package.
  const scriptWord = words.find((word) => SCRIPT_ENTRY_RE.test(word));
  if (scriptWord !== undefined) {
    const path = normalizeRepoPath(ownerDir === '' ? scriptWord : `${ownerDir}/${scriptWord}`);
    return path === null
      ? { kind: 'none', why: `"${scriptWord}" is not a repository path` }
      : { kind: 'entry', path, handedOn: false };
  }
  // pnpm running a script of this same package.
  if (handOff !== null) return runIn(ownerDir, handOff, false);
  return { kind: 'none', why: `\`${command}\` runs no script file of its own` };
}

// What pnpm is asked to run, in the package at `dir`.
function runIn(dir: string, handOff: PnpmHandOff, handedOn: boolean): Step {
  const pkg = dir === '' ? ROOT_PACKAGE : `${dir}/${ROOT_PACKAGE}`;
  const [verb, ...rest] = handOff.rest;
  if (verb === undefined) return { kind: 'none', why: 'pnpm is given nothing to run' };
  if (verb === 'exec') {
    const scriptWord = rest.find((word) => SCRIPT_ENTRY_RE.test(word));
    if (scriptWord === undefined) {
      return { kind: 'none', why: `\`pnpm exec ${rest.join(' ')}\` runs no script file` };
    }
    const path = normalizeRepoPath(dir === '' ? scriptWord : `${dir}/${scriptWord}`);
    return path === null
      ? { kind: 'none', why: `"${scriptWord}" is not a repository path` }
      : { kind: 'entry', path, handedOn };
  }
  const script = verb === 'run' ? rest.find((word) => !word.startsWith('-')) : verb;
  if (script === undefined || PNPM_BUILTINS.has(script) || script.startsWith('-')) {
    return { kind: 'none', why: `\`pnpm ${handOff.rest.join(' ')}\` runs no script of a package` };
  }
  return { kind: 'script', pkg, script };
}

interface PnpmHandOff {
  // Where pnpm runs: a filter or a directory; null for the package the script is in.
  readonly target: Target | null;
  // The words after pnpm's options: the command and its arguments.
  readonly rest: readonly string[];
}

type Target =
  | { readonly by: 'dir'; readonly dir: string }
  | { readonly by: 'name'; readonly name: string }
  | { readonly by: 'root' }
  | { readonly by: 'several'; readonly filter: string };

// pnpm's options before its command (`--filter x`, `--filter=x`, `-F x`, `-C x`, `--dir x`, `-w`),
// then the rest. Null when nothing follows `pnpm`.
function pnpmHandOffOf(words: readonly string[]): PnpmHandOff | null {
  let target: Target | null = null;
  let index = 0;
  while (index < words.length) {
    const word = words.at(index) ?? '';
    if (!word.startsWith('-')) break;
    const [name = '', inline] = word.split(/=(.*)/su, 2);
    const takesValue = VALUE_OPTIONS.has(name);
    const value = inline ?? (takesValue ? words[index + 1] : undefined);
    target = optionTarget(name, value) ?? target;
    index += takesValue && inline === undefined ? 2 : 1;
  }
  const rest = words.slice(index);
  return rest.length === 0 ? null : { target, rest };
}

// A filter by path (`./apps/api`, `{apps/api}`), by name (`@rogo/api`, `api`), or one selecting
// several packages.
function filterTarget(filter: string): Target {
  const value = filter.trim();
  if (value === '' || /[*!^]|\.\.\./u.test(value)) return { by: 'several', filter: value };
  const braced = /^\{(.+)\}$/u.exec(value)?.[1];
  if (braced !== undefined) return { by: 'dir', dir: braced };
  if (value.startsWith('.') || value.startsWith('/')) return { by: 'dir', dir: value };
  return { by: 'name', name: value };
}

type TargetDir = { readonly kind: 'dir'; readonly dir: string } | ScriptEntry;

// The repo directory a target names, from the script's package directory.
function targetDirOf(target: Target, ownerDir: string, facts: ScriptEntryFacts): TargetDir {
  switch (target.by) {
    case 'root': {
      return { kind: 'dir', dir: '' };
    }
    case 'several': {
      return { kind: 'none', why: `\`${target.filter}\` selects several packages` };
    }
    case 'dir': {
      const dir = normalizeRepoPath(ownerDir === '' ? target.dir : `${ownerDir}/${target.dir}`);
      return dir === null
        ? { kind: 'none', why: `"${target.dir}" is not a repository directory` }
        : { kind: 'dir', dir };
    }
    case 'name': {
      return packageDirNamed(target.name, facts);
    }
  }
}

// The workspace package named `name`: its directory, among the workspace's globs.
function packageDirNamed(name: string, facts: ScriptEntryFacts): TargetDir {
  const globs = workspaceGlobsOf(facts);
  if (globs.kind !== 'globs') return globs;
  const bare = name.slice(name.lastIndexOf('/') + 1);
  const candidates = [
    ...new Set(
      globs.globs.flatMap((glob) => {
        const dir = candidateDirOf(glob, bare);
        return dir === null ? [] : [dir];
      }),
    ),
  ];
  const unread = candidates
    .map((dir) => packageJsonIn(dir))
    .filter((path) => !facts.files.has(path));
  if (unread.length > 0) return { kind: 'read', paths: unread };
  const found = candidates.find(
    (dir) => packageNameOf(facts.files.get(packageJsonIn(dir))) === name,
  );
  return found === undefined
    ? { kind: 'none', why: `no workspace package named ${name} was found` }
    : { kind: 'dir', dir: found };
}

// A glob's directory for a package's bare name: `apps/*` → `apps/api`, `tools/x` → `tools/x`.
function candidateDirOf(glob: string, bare: string): string | null {
  const trimmed = glob.trim();
  if (trimmed === '' || trimmed.startsWith('!')) return null;
  const starAt = trimmed.indexOf('*');
  if (starAt === -1) return normalizeRepoPath(trimmed);
  const prefix = normalizeRepoPath(trimmed.slice(0, starAt)) ?? '';
  return normalizeRepoPath(prefix === '' ? bare : `${prefix}/${bare}`);
}

type Globs = { readonly kind: 'globs'; readonly globs: readonly string[] } | ScriptEntry;

// The workspace's package globs: `pnpm-workspace.yaml`'s `packages`, else the root package.json's
// `workspaces` (a list, or `{ packages }`).
function workspaceGlobsOf(facts: ScriptEntryFacts): Globs {
  const workspace = facts.files.get(WORKSPACE_FILE);
  const root = facts.files.get(ROOT_PACKAGE);
  const unread = [
    ...(workspace === undefined ? [WORKSPACE_FILE] : []),
    ...(root === undefined ? [ROOT_PACKAGE] : []),
  ];
  if (unread.length > 0) return { kind: 'read', paths: unread };
  if (workspace !== undefined && 'content' in workspace) {
    const listed = stringsAt(parseYamlSafely(workspace.content), 'packages');
    if (listed.length > 0) return { kind: 'globs', globs: listed };
  }
  if (root !== undefined && 'content' in root) {
    const parsed = parseJsonSafely(root.content);
    const listed = Array.isArray(fieldOf(parsed, 'workspaces'))
      ? stringsAt(parsed, 'workspaces')
      : stringsAt(fieldOf(parsed, 'workspaces'), 'packages');
    if (listed.length > 0) return { kind: 'globs', globs: listed };
  }
  return { kind: 'none', why: 'the repository declares no workspace packages' };
}

function packageJsonIn(dir: string): string {
  return dir === '' ? ROOT_PACKAGE : `${dir}/${ROOT_PACKAGE}`;
}

// A package.json's `name`; null when it is not there, not read or names none.
function packageNameOf(read: FileRead | undefined): string | null {
  if (read === undefined || !('content' in read)) return null;
  const name = fieldOf(parseJsonSafely(read.content), 'name');
  return typeof name === 'string' ? name : null;
}

function stringsAt(value: unknown, key: string): string[] {
  const list = fieldOf(value, key);
  return Array.isArray(list)
    ? list.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

function fieldOf(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (Object.getOwnPropertyDescriptor(value, key)?.value as unknown)
    : undefined;
}

function parseJsonSafely(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // silent-catch-ok: a package.json that does not parse names no package and lists no
    // workspace — the lookup then finds none and follows nothing; it is never a guess.
    return null;
  }
}

// The YAML's value; null when it does not parse (the parser collects its errors, it never throws).
function parseYamlSafely(text: string): unknown {
  const document = parseDocument(text);
  return document.errors.length > 0 ? null : (document.toJS() as unknown);
}
