// What a shell call did, by class (model-step-tools 12.1): the turn audit (infrastructure/agents/
// trace/auditTurns.ts) classifies every shell call of every harness through this one rule and
// stores the classes as turn flags; a step's counts are read back from its `agent_turns`
// (`shellCallCounts`). The classes are the ones Rogo now serves through tools: git reads (Phase 4),
// git writes (Rogo commits for every step), checks (Phase 6), shell edits (Phase 7) and reads of
// Rogo's own records (`cr_record`, `document`, `code_map`; `isRogoRecord`).
//
// The rule reads a command line the way a shell would split it, as far as a classifier needs:
// quotes and escapes, `&&` `||` `;` `|` `&` and new lines, `$(…)` and backticks, `( … )`,
// redirections, here-documents, leading assignments and wrappers (`env`, `timeout 60`, `xargs`),
// and a script handed to `bash -lc` / `sh -c` (Codex wraps every command in one). A compound
// command carries every class one of its parts has. It never runs anything and never throws.
//
// A harness reports a shell call in its own shape; its adapter turns that into a
// `ShellObservation` (the command line, and the paths it says the call read), so the rule here
// sees one shape for every harness (`shellObservationOf`).

import { isRogoRecord } from '@rogo/api-schemas/primitives';

import type { CapturedToolCall, ShellObservation } from './agent.js';
import type { AgentTurnFlag } from './agent-trace.js';

export const SHELL_CALL_CLASSES = [
  'git_read',
  'git_write',
  'check',
  'edit',
  'rogo_record_read',
] as const;

export type ShellCallClass = (typeof SHELL_CALL_CLASSES)[number];

// The flag each class is stored under (`AgentTurnFlag.code`).
export const SHELL_CALL_FLAG: Readonly<Record<ShellCallClass, ShellCallFlagCode>> = {
  git_read: 'shell_git_read',
  git_write: 'shell_git_write',
  check: 'shell_check',
  edit: 'shell_edit',
  rogo_record_read: 'shell_rogo_record_read',
};

export type ShellCallFlagCode = Extract<AgentTurnFlag['code'], `shell_${string}`>;

// Each class's flag, and back: read through maps, never by a computed key.
const CLASS_FLAG: ReadonlyMap<ShellCallClass, ShellCallFlagCode> = new Map(
  Object.entries(SHELL_CALL_FLAG) as [ShellCallClass, ShellCallFlagCode][],
);

/** The turn flag a shell call class is stored as. */
export function shellCallFlagOf(cls: ShellCallClass): ShellCallFlagCode {
  const flag = CLASS_FLAG.get(cls);
  if (flag === undefined) throw new Error(`no flag for shell call class ${cls}`);
  return flag;
}

const FLAG_CLASS: ReadonlyMap<string, ShellCallClass> = new Map(
  [...CLASS_FLAG].map(([cls, flag]) => [flag, cls]),
);

export function isShellCallFlag(code: string): code is ShellCallFlagCode {
  return FLAG_CLASS.has(code);
}

// The shell call a captured call is, or null when it ran no shell. A harness adapter that reports
// its shell in its own shape stamps `call.shell` (ACP: the launch profile's `shellCall`); Claude
// Code's `Bash` call is read as it is — its input is the command.
export function shellObservationOf(call: CapturedToolCall): ShellObservation | null {
  if (call.shell !== undefined) return call.shell;
  if (call.name !== 'Bash') return null;
  const command = call.input['command'];
  return typeof command === 'string' ? { command, paths: [] } : null;
}

// ── the lexer ──────────────────────────────────────────────────────────────────────────────────

interface Segment {
  readonly words: string[];
  // The targets of output redirections (`> f`, `>> f`, `&> f`, `2> f`).
  readonly writes: string[];
}

const SEPARATORS = new Set(['&&', '||', ';', '|', '|&', '&', '\n', '(', ')', '$(', '`', ';;']);
const BLANKS = new Set([' ', '\t', '\r']);
// Output redirections, a leading descriptor included (`2>`, `2>>`, `&>`, `>|`, `>&`).
const REDIRECT = /^(?:\d*>>|\d*>\||\d*>&|&>>|&>|\d*>)/;
const DESCRIPTOR = /^\s*(?:\d+|-)/;
const DIGITS = /^\d+$/;

// The command line split into segments, each its words (quotes removed) and the files it
// redirects output into. Here-document bodies are skipped; an unbalanced quote ends at the end.
class Lexer {
  private readonly segments: Segment[] = [];
  private words: string[] = [];
  private writes: string[] = [];
  private word: string | null = null;
  private target: 'write' | 'read' | 'heredoc' | null = null;
  private readonly heredocs: string[] = [];
  private at = 0;

  constructor(private readonly line: string) {}

  run(): Segment[] {
    while (this.at < this.line.length) this.step();
    this.endSegment();
    return this.segments;
  }

  private step(): void {
    const c = this.line.charAt(this.at);
    switch (c) {
      case '\n': {
        this.newLine();
        break;
      }
      case "'": {
        this.singleQuoted();
        break;
      }
      case '"': {
        this.doubleQuoted();
        break;
      }
      case '\\': {
        this.escaped();
        break;
      }
      default: {
        if (c === '#' && this.word === null) this.comment();
        else if (BLANKS.has(c)) this.blank();
        else if (!this.operator()) this.append(c, 1);
      }
    }
  }

  private append(text: string, consumed: number): void {
    this.word = (this.word ?? '') + text;
    this.at += consumed;
  }

  private endWord(): void {
    if (this.word === null) return;
    switch (this.target) {
      case 'heredoc': {
        this.heredocs.push(this.word);
        break;
      }
      case 'write': {
        this.writes.push(this.word);
        break;
      }
      case null: {
        this.words.push(this.word);
        break;
      }
    }
    this.target = null;
    this.word = null;
  }

  private endSegment(): void {
    this.endWord();
    if (this.words.length > 0 || this.writes.length > 0) {
      this.segments.push({ words: this.words, writes: this.writes });
    }
    this.words = [];
    this.writes = [];
  }

  private newLine(): void {
    this.endSegment();
    this.at += 1;
    if (this.heredocs.length > 0) this.skipHeredocBodies();
  }

  // Past the bodies of the here-documents opened on the line that just ended.
  private skipHeredocBodies(): void {
    for (const terminator of this.heredocs) {
      while (this.at < this.line.length) {
        const end = this.line.indexOf('\n', this.at);
        const body = this.line.slice(this.at, end === -1 ? this.line.length : end);
        this.at = end === -1 ? this.line.length : end + 1;
        if (body.trim() === terminator) break;
      }
    }
    this.heredocs.length = 0;
  }

  private singleQuoted(): void {
    const end = this.line.indexOf("'", this.at + 1);
    const stop = end === -1 ? this.line.length : end;
    this.append(this.line.slice(this.at + 1, stop), stop + 1 - this.at);
  }

  private doubleQuoted(): void {
    let j = this.at + 1;
    let text = '';
    while (j < this.line.length && this.line.charAt(j) !== '"') {
      const isEscape = this.line.charAt(j) === '\\' && j + 1 < this.line.length;
      text += this.line.charAt(isEscape ? j + 1 : j);
      j += isEscape ? 2 : 1;
    }
    this.append(text, j + 1 - this.at);
  }

  private escaped(): void {
    const next = this.line.charAt(this.at + 1);
    if (next === '\n') this.at += 2;
    else this.append(next, 2);
  }

  private comment(): void {
    const end = this.line.indexOf('\n', this.at);
    this.at = end === -1 ? this.line.length : end;
  }

  private blank(): void {
    this.endWord();
    this.at += 1;
  }

  // An operator at the cursor, taken; false when there is none.
  private operator(): boolean {
    const rest = this.line.slice(this.at);
    if (rest.startsWith('<<<')) return this.redirect('read', 3);
    // `<<EOF`, `<<-EOF`, `<<'EOF'`: the terminator is the next word.
    if (rest.startsWith('<<')) return this.redirect('heredoc', rest.charAt(2) === '-' ? 3 : 2);
    const out = REDIRECT.exec(rest);
    if (out !== null) return this.output(out[0]);
    if (rest.startsWith('<')) return this.redirect('read', 1);
    const two = rest.slice(0, 2);
    if (SEPARATORS.has(two)) return this.separator(2);
    const c = rest.charAt(0);
    if (SEPARATORS.has(c)) return this.separator(1);
    // A group `{ a; b; }` separates; a brace inside a word (`{a,b}`, `${x}`) does not.
    if ((c === '{' || c === '}') && this.word === null) return this.separator(1);
    return false;
  }

  private redirect(target: 'read' | 'heredoc', consumed: number): true {
    this.endWord();
    this.target = target;
    this.at += consumed;
    return true;
  }

  private output(op: string): true {
    // `2> f`: the digits are the descriptor; `x>f`: the word before ends there.
    if (this.word !== null && DIGITS.test(this.word)) this.word = null;
    else this.endWord();
    this.at += op.length;
    // `2>&1`, `>&2`: a descriptor, not a file.
    const fd = op.endsWith('>&') ? DESCRIPTOR.exec(this.line.slice(this.at)) : null;
    if (fd === null) this.target = 'write';
    else this.at += fd[0].length;
    return true;
  }

  private separator(consumed: number): true {
    this.endSegment();
    this.at += consumed;
    return true;
  }
}

function segmentsOf(command: string): Segment[] {
  return new Lexer(command).run();
}

// ── what a segment runs ────────────────────────────────────────────────────────────────────────

const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);
// Wrappers that run the command after them; the value of each its flags take.
const WRAPPERS = new Set(['env', 'command', 'exec', 'time', 'nice', 'nohup', 'sudo', 'xargs']);
const WRAPPER_VALUE_FLAGS = new Set(['-u', '-n', '-P', '-I', '-L', '-d', '-s', '-E', '-C']);
const ASSIGNMENT = /^[A-Z_a-z]\w*=/;
// A shell's flags that take the script next (`-c`, `-lc`, `-ic`).
const SCRIPT_FLAG = /^-[a-z]+$/;

function basename(word: string): string {
  const slash = word.lastIndexOf('/');
  return slash === -1 ? word : word.slice(slash + 1);
}

function pastAssignments(words: readonly string[], from: number): number {
  let at = from;
  while (at < words.length && ASSIGNMENT.test(words.at(at) ?? '')) at += 1;
  return at;
}

// Past a wrapper's own flags and assignments, to the command it runs.
function pastWrapper(words: readonly string[], name: string, from: number): number {
  let at = from;
  if (name === 'timeout') {
    while ((words.at(at) ?? '').startsWith('-')) at += 1;
    return at + 1; // the duration
  }
  while (at < words.length) {
    const w = words.at(at) ?? '';
    if (WRAPPER_VALUE_FLAGS.has(w)) at += 2;
    else if (w.startsWith('-') || ASSIGNMENT.test(w)) at += 1;
    else break;
  }
  return at;
}

// The script a shell is handed (`bash -lc '…'`), or null when it runs none.
function scriptOf(words: readonly string[], from: number): string | null {
  for (let j = from; j < words.length; j += 1) {
    const flag = words.at(j) ?? '';
    if (!SCRIPT_FLAG.test(flag)) return null;
    if (flag.includes('c')) return words[j + 1] ?? null;
  }
  return null;
}

// The words a segment runs, its leading assignments and wrappers taken off; a nested shell
// script (`bash -lc '…'`) comes back as its own command line.
function runOf(words: readonly string[]): { argv: string[] } | { script: string } | null {
  let at = pastAssignments(words, 0);
  for (;;) {
    const program = words.at(at);
    if (program === undefined) return null;
    const name = basename(program);
    if (name !== 'timeout' && !WRAPPERS.has(name)) {
      const script = SHELLS.has(name) ? scriptOf(words, at + 1) : null;
      return script === null ? { argv: [name, ...words.slice(at + 1)] } : { script };
    }
    at = pastAssignments(words, pastWrapper(words, name, at + 1));
  }
}

// ── git ────────────────────────────────────────────────────────────────────────────────────────

const GIT_GLOBAL_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);
const GIT_READS = new Set([
  'status',
  'diff',
  'log',
  'show',
  'blame',
  'annotate',
  'grep',
  'ls-files',
  'ls-tree',
  'ls-remote',
  'cat-file',
  'rev-parse',
  'rev-list',
  'merge-base',
  'describe',
  'shortlog',
  'name-rev',
  'for-each-ref',
  'show-ref',
  'show-branch',
  'whatchanged',
  'range-diff',
  'diff-tree',
  'diff-index',
  'diff-files',
  'check-ignore',
  'check-attr',
  'check-ref-format',
  'count-objects',
  'cherry',
  'var',
  'version',
  'help',
  'fsck',
  'verify-commit',
  'verify-tag',
]);
// Subcommands that read with some arguments and write with others: the reading form of each.
const GIT_MIXED_BY_NAME: Readonly<Record<string, (args: readonly string[]) => boolean>> = {
  branch: (args) =>
    !args.some((a) =>
      /^(?:-[dDmMcCuf]|--delete|--move|--copy|--force|--set-upstream-to.*|--unset-upstream|--edit-description)$/.test(
        a,
      ),
    ) &&
    (positionals(args).length === 0 || args.some((a) => a === '--list' || a === '-l')),
  tag: (args) =>
    !args.some((a) => /^(?:-[dasfmF]|--delete|--annotate|--sign|--force|--message.*)$/.test(a)) &&
    (positionals(args).length === 0 || args.some((a) => a === '--list' || a === '-l')),
  stash: (args) => args[0] === 'list' || args[0] === 'show',
  remote: (args) =>
    args.length === 0 || ['-v', '--verbose', 'show', 'get-url'].includes(args[0] ?? ''),
  config: (args) =>
    !args.some((a) =>
      /^--(?:unset|unset-all|add|replace-all|rename-section|remove-section|edit)$/.test(a),
    ) &&
    (args.some((a) => /^(?:--get.*|--list|-l)$/.test(a)) || positionals(args).length <= 1),
  worktree: (args) => args[0] === 'list',
  reflog: (args) => args[0] !== 'expire' && args[0] !== 'delete',
  notes: (args) => args.length === 0 || args[0] === 'list' || args[0] === 'show',
  submodule: (args) => args[0] === 'status' || args[0] === 'summary',
};
const GIT_MIXED: ReadonlyMap<string, (args: readonly string[]) => boolean> = new Map(
  Object.entries(GIT_MIXED_BY_NAME),
);

function positionals(args: readonly string[]): string[] {
  return args.filter((a) => !a.startsWith('-'));
}

// The git subcommand and its arguments, past git's own options.
function gitSubcommand(args: readonly string[]): { sub: string | null; rest: string[] } {
  let at = 0;
  while (at < args.length) {
    const a = args.at(at) ?? '';
    if (GIT_GLOBAL_VALUE.has(a)) at += 2;
    else if (a.startsWith('-')) at += 1;
    else break;
  }
  const sub = args.at(at);
  return sub === undefined ? { sub: null, rest: [] } : { sub, rest: args.slice(at + 1) };
}

function gitClass(args: readonly string[]): 'git_read' | 'git_write' {
  const { sub, rest } = gitSubcommand(args);
  if (sub === null || GIT_READS.has(sub)) return 'git_read';
  const mixed = GIT_MIXED.get(sub);
  if (mixed !== undefined) return mixed(rest) ? 'git_read' : 'git_write';
  return 'git_write';
}

// ── checks ─────────────────────────────────────────────────────────────────────────────────────

const CHECK_TOOLS = new Set([
  'vitest',
  'jest',
  'mocha',
  'tsc',
  'vue-tsc',
  'eslint',
  'biome',
  'prettier',
  'knip',
  'depcruise',
  'playwright',
  'pytest',
  'ruff',
  'mypy',
  'tsx', // `tsx --test`
]);
// A check's script name: one of these, alone or before a `:`, `-`, `_` or `.` (`test:unit`, `lint-fix`).
const CHECK_SCRIPT_HEADS: ReadonlySet<string> = new Set([
  'test',
  'check',
  'lint',
  'typecheck',
  'type-check',
  'tsc',
  'build',
  'format',
  'fmt',
  'e2e',
  'vitest',
  'knip',
  'depcruise',
  'verify',
  'coverage',
  'sast',
]);
function isCheckScript(name: string): boolean {
  if (CHECK_SCRIPT_HEADS.has(name)) return true;
  for (const head of CHECK_SCRIPT_HEADS) {
    if (
      name.length > head.length &&
      name.startsWith(head) &&
      ':-_.'.includes(name.charAt(head.length))
    )
      return true;
  }
  return false;
}
const PACKAGE_RUNNERS = new Set(['pnpm', 'npm', 'yarn', 'bun', 'npx', 'pnpx', 'bunx']);
const RUNNER_VALUE_FLAGS = new Set([
  '--filter',
  '-F',
  '-C',
  '--dir',
  '--prefix',
  '-w',
  '--workspace',
]);
const RUNNER_VERBS = new Set(['run', 'run-script', 'exec', 'dlx', 'x']);

function isCheckRun(argv: readonly string[]): boolean {
  const [program, ...args] = argv;
  if (program === undefined) return false;
  if (CHECK_TOOLS.has(program)) return true;
  if (program === 'node') return args.includes('--test');
  if (program === 'cargo')
    return ['test', 'check', 'clippy', 'build', 'fmt'].includes(args[0] ?? '');
  if (program === 'go') return ['test', 'vet', 'build'].includes(args[0] ?? '');
  if (program === 'make') return args.some((a) => isCheckScript(a));
  if (!PACKAGE_RUNNERS.has(program)) return false;
  let at = 0;
  while (at < args.length) {
    const a = args.at(at) ?? '';
    if (RUNNER_VALUE_FLAGS.has(a)) at += 2;
    else if (a.startsWith('-')) at += 1;
    else if (RUNNER_VERBS.has(a)) at += 1;
    else break;
  }
  const target = args.at(at);
  if (target === undefined) return false;
  if (target === 't') return true;
  return isCheckScript(target) || CHECK_TOOLS.has(basename(target));
}

// ── edits ──────────────────────────────────────────────────────────────────────────────────────

const FILE_WRITERS = new Set([
  'rm',
  'rmdir',
  'mv',
  'cp',
  'mkdir',
  'touch',
  'truncate',
  'ln',
  'patch',
  'unlink',
  'install',
]);
// In-place editors (`sed -i`, `sed -Ei.bak`, `sed --in-place`, `perl -pi -e`, `ruby -i`).
const IN_PLACE_EDITORS = new Set(['sed', 'gsed', 'perl', 'ruby']);
const SHORT_FLAGS = /^-[A-Za-z]+/;

function inPlaceFlag(arg: string): boolean {
  if (arg.startsWith('--')) return arg.startsWith('--in-place');
  return SHORT_FLAGS.exec(arg)?.[0].includes('i') === true;
}

function writesAFile(target: string): boolean {
  return target !== '' && !target.startsWith('/dev/') && !target.startsWith('&');
}

function writesAny(targets: readonly string[]): boolean {
  return targets.some((target) => writesAFile(target));
}

function isEdit(argv: readonly string[], writes: readonly string[]): boolean {
  if (writesAny(writes)) return true;
  const [program, ...args] = argv;
  if (program === undefined) return false;
  if (FILE_WRITERS.has(program)) return true;
  if (program === 'tee') return writesAny(positionals(args));
  return IN_PLACE_EDITORS.has(program) && args.some((arg) => inPlaceFlag(arg));
}

// ── Rogo's records ─────────────────────────────────────────────────────────────────────────────

// A word as the repository path it names: relative to `root` when it is under it, a revision's
// path (`HEAD:_rogo/x`) as its path, an option's value (`--file=_rogo/x`) as its value.
function repoPathOf(word: string, root: string | undefined): string {
  let w = word;
  const eq = w.startsWith('-') ? w.indexOf('=') : -1;
  if (eq !== -1) w = w.slice(eq + 1);
  const colon = w.indexOf(':');
  if (colon > 0 && !w.startsWith('/')) w = w.slice(colon + 1);
  if (root !== undefined && root !== '') {
    const prefix = root.endsWith('/') ? root : `${root}/`;
    if (w.startsWith(prefix)) w = w.slice(prefix.length);
  }
  return w;
}

function namesARecord(words: readonly string[], root: string | undefined): boolean {
  return words.some((w) => isRogoRecord(repoPathOf(w, root)));
}

// ── the rule ───────────────────────────────────────────────────────────────────────────────────

// How deep `bash -lc` scripts nest before the rule stops reading them.
const MAX_DEPTH = 4;

// The class of one segment's run that is not a nested script.
function classesOfRun(
  argv: readonly string[],
  writes: readonly string[],
  root: string | undefined,
): ShellCallClass[] {
  if (isEdit(argv, writes)) return ['edit'];
  const [program, ...args] = argv;
  if (program === 'git') {
    const cls = gitClass(args);
    return cls === 'git_read' && namesARecord(args, root) ? [cls, 'rogo_record_read'] : [cls];
  }
  if (isCheckRun(argv)) return ['check'];
  if (program !== undefined && program !== 'cd' && namesARecord(args, root)) {
    return ['rogo_record_read'];
  }
  return [];
}

function classesOfCommand(
  command: string,
  root: string | undefined,
  depth: number,
  into: Set<ShellCallClass>,
): void {
  for (const segment of segmentsOf(command)) {
    const run = runOf(segment.words);
    if (run !== null && 'script' in run) {
      if (depth < MAX_DEPTH) classesOfCommand(run.script, root, depth + 1, into);
      if (writesAny(segment.writes)) into.add('edit');
      continue;
    }
    for (const cls of classesOfRun(run?.argv ?? [], segment.writes, root)) into.add(cls);
  }
}

/**
 * The classes of one shell call, in `SHELL_CALL_CLASSES` order; `[]` for a call none applies to (a
 * plain `rg`, `cat src/a.ts`). `root` is the worktree: an absolute path under it is read as the
 * repository path it is.
 */
export function classifyShellCall(observation: ShellObservation, root?: string): ShellCallClass[] {
  const found = new Set<ShellCallClass>();
  if (observation.command !== null) classesOfCommand(observation.command, root, 0, found);
  if (!found.has('edit') && observation.paths.some((p) => isRogoRecord(repoPathOf(p, root)))) {
    found.add('rogo_record_read');
  }
  return SHELL_CALL_CLASSES.filter((cls) => found.has(cls));
}

export function classifyShellCommand(command: string, root?: string): ShellCallClass[] {
  return classifyShellCall({ command, paths: [] }, root);
}

// ── counting a step ────────────────────────────────────────────────────────────────────────────

export type ShellCallCounts = Record<ShellCallClass, number>;

/**
 * A step's shell calls by class, from its recorded turns' flags (`agent_turns.flags`): one per flag,
 * so a call with two classes counts once in each. Every class is present, zero included.
 */
export function shellCallCounts(
  turns: readonly { readonly flags: readonly AgentTurnFlag[] }[],
): ShellCallCounts {
  const counted = new Map<ShellCallClass, number>();
  for (const turn of turns) {
    for (const flag of turn.flags) {
      const cls = FLAG_CLASS.get(flag.code);
      if (cls !== undefined) counted.set(cls, (counted.get(cls) ?? 0) + 1);
    }
  }
  const of = (cls: ShellCallClass): number => counted.get(cls) ?? 0;
  return {
    git_read: of('git_read'),
    git_write: of('git_write'),
    check: of('check'),
    edit: of('edit'),
    rogo_record_read: of('rogo_record_read'),
  };
}
