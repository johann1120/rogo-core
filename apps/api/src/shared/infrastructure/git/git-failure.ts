// Tells a git (or filesystem) failure that means "not there" from one that means "broken"
// (failure-logging-and-diagnosis 5.4). Many git reads answer "absent" by failing — an unknown
// revision, a path not in a commit, a worktree already removed — and their callers return
// null / false / [] for it, as they always have. The same catch used to swallow a held
// `index.lock`, a permission error, a corrupt object or a dropped connection just as quietly,
// so a broken clone read as an empty one. `noteGitFailure` keeps the absent case silent and
// logs everything else at warn, with the git command and its stderr; the caller then returns
// exactly what it returned before.
//
// The patterns are git's own messages, captured from git 2.55 (the spec runs real git for the
// ones it can provoke). "Broken" is checked first: a corrupt object also makes git print
// "Not a valid object name HEAD", and a held lock must never read as absent.

import { truncate } from '@rogo/api-schemas/primitives';
import type pino from 'pino';

import { crLogger, getLogger } from '../../../logger.js';
import { type AbsentCode, errorCodeOf, isAbsence } from '../../core/domain/absent-on.js';
import { scrubUrlCredentials } from '../../core/domain/secret-scrub.js';

export type GitFailureKind = 'absent' | 'broken';

// Never "absent", whatever else the message says.
const BROKEN: readonly RegExp[] = [
  // Locks: the index, a ref, the config, a shallow file.
  /unable to create '[^']*\.lock'/i,
  /\.lock'?: file exists/i,
  /another git process seems to be running/i,
  /cannot lock ref/i,
  /could not lock config file/i,
  // The disk and its permissions.
  /permission denied/i,
  /operation not permitted/i,
  /read-only file system/i,
  /no space left on device/i,
  /disk quota exceeded/i,
  /input\/output error/i,
  // A damaged object store or index.
  /\bis corrupt\b/i,
  /index file corrupt/i,
  /inflate: data stream error/i,
  /unable to unpack [0-9a-f]+ header/i,
  /hash mismatch/i,
  /object file [^\n]* is empty/i,
  /index file smaller than expected/i,
  /bad signature 0x[0-9a-f]+/i,
  /bad index file sha1 signature/i,
  // A remote that cannot be reached or read (fetch / push).
  /could not resolve host/i,
  /connection (?:timed out|refused|reset)/i,
  /unable to access '/i,
  /the remote end hung up/i,
  /early eof/i,
  /authentication failed/i,
  /could not read (?:username|password)/i,
  /could not read from remote repository/i,
  /does not appear to be a git repository/i,
  // A transfer cut short.
  /operation timed out/i,
  /rpc failed/i,
  /maxbuffer/i,
];

// "The thing asked for is not there."
const ABSENT: readonly RegExp[] = [
  /unknown revision or path not in the working tree/i,
  /ambiguous argument '/i,
  /needed a single revision/i,
  /not a valid (?:object|commit) name/i,
  /invalid object name/i,
  /\bbad (?:object|revision)\b/i,
  /invalid revision range/i,
  /not a tree object/i,
  /failed to unpack tree object/i,
  /does not exist/i,
  /exists on disk, but not in '/i,
  /pathspec '[^']*' did not match/i,
  /is not a working tree/i,
  /branch '[^']*' not found/i,
  /not something we can merge/i,
  /invalid reference/i,
  /no such (?:remote|ref)\b/i,
  /couldn't find remote ref/i,
  /could not find remote branch/i,
  /is not a symbolic ref/i,
  /no such file or directory/i,
];

const NOT_A_REPOSITORY = /not a git repository/i;

// Node's filesystem codes: the path is not there (or not a file), or something is wrong with it.
const ABSENT_CODES = new Set(['ENOENT', 'ENOTDIR', 'EISDIR']);

const STDERR_CAP = 2000;
const COMMAND_CAP = 500;

export interface GitFailureContext {
  // What was being done, e.g. `headSha` or `dropWorktree.branch`.
  op: string;
  // The git command, when the error does not carry it (simple-git's does).
  args?: readonly string[];
  changeRequestId?: string;
  // What else this one call site expects git to answer with (a fast-forward that is not
  // possible, a directory not yet empty): quiet like "absent". Matched against the code, the
  // message and stderr.
  expected?: readonly RegExp[];
  // "not a git repository" means the directory is not there (yet), not that it is broken.
  notARepositoryIsAbsent?: boolean;
  // Anything else worth having on the line (the repository, the worktree).
  extra?: Record<string, unknown>;
}

interface ErrorFacts {
  code: string | null;
  text: string;
  stderr: string;
  killed: boolean;
  quietExit: boolean;
  // The command line as it ran, `git` included.
  command: string | null;
}

// simple-git keeps the arguments on the error's task; a child_process error keeps the line.
function commandOf(e: { cmd?: unknown; task?: { commands?: unknown } }): string | null {
  const commands = e.task?.commands;
  if (Array.isArray(commands)) {
    return ['git', ...commands.filter((c): c is string => typeof c === 'string')].join(' ');
  }
  return typeof e.cmd === 'string' ? e.cmd : null;
}

function factsOf(error: unknown): ErrorFacts {
  if (typeof error !== 'object' || error === null) {
    const text = String(error);
    return { code: null, text, stderr: text, killed: false, quietExit: false, command: null };
  }
  const e = error as {
    message?: unknown;
    code?: unknown;
    stderr?: unknown;
    killed?: unknown;
    cmd?: unknown;
    task?: { commands?: unknown };
  };
  const message = typeof e.message === 'string' ? e.message : '';
  const stderr = typeof e.stderr === 'string' ? e.stderr : message;
  const code = typeof e.code === 'string' ? e.code : null;
  return {
    code,
    text: [code ?? '', message, typeof e.stderr === 'string' ? e.stderr : ''].join('\n'),
    stderr,
    killed: e.killed === true,
    // A child process that exited non-zero and said nothing: git's `-q` / `-e` way of saying no.
    quietExit: typeof e.code === 'number' && typeof e.stderr === 'string' && e.stderr.trim() === '',
    command: commandOf(e),
  };
}

export function classifyGitError(
  error: unknown,
  options: Pick<GitFailureContext, 'expected' | 'notARepositoryIsAbsent'> = {},
): GitFailureKind {
  const facts = factsOf(error);
  if (facts.killed) return 'broken';
  if (BROKEN.some((pattern) => pattern.test(facts.text))) return 'broken';
  if (facts.code !== null && ABSENT_CODES.has(facts.code)) return 'absent';
  if (facts.code !== null && /^E[A-Z]+$/.test(facts.code)) {
    return options.expected?.some((pattern) => pattern.test(facts.text)) === true
      ? 'absent'
      : 'broken';
  }
  if (facts.quietExit) return 'absent';
  if (ABSENT.some((pattern) => pattern.test(facts.text))) return 'absent';
  if (options.notARepositoryIsAbsent === true && NOT_A_REPOSITORY.test(facts.text)) return 'absent';
  if (options.expected?.some((pattern) => pattern.test(facts.text)) === true) return 'absent';
  return 'broken';
}

// A credential in a URL (`https://x-access-token:…@github.com/…`) never reaches a log line.
const scrub = scrubUrlCredentials;

// Classifies `error`; logs it at warn unless it means "absent". Returns the kind, so a caller
// can still branch on it — but every caller here returns what it returned before.
export function noteGitFailure(
  error: unknown,
  context: GitFailureContext,
  logger?: pino.Logger,
): GitFailureKind {
  const kind = classifyGitError(error, context);
  if (kind === 'broken') {
    const facts = factsOf(error);
    const command = context.args === undefined ? facts.command : ['git', ...context.args].join(' ');
    const log =
      logger ??
      (context.changeRequestId === undefined ? getLogger() : crLogger(context.changeRequestId));
    log.warn(
      {
        op: context.op,
        ...(command !== null && {
          command: truncate(scrub(command), COMMAND_CAP, { noting: true }),
        }),
        stderr: truncate(scrub(facts.stderr.trim()), STDERR_CAP, { noting: true }),
        ...context.extra,
        err: gitErrorForLog(error),
      },
      'git.failed',
    );
  }
  return kind;
}

// `error` without the own fields named: the `err` serializer writes an error's own fields as they
// are and scrubs only its message and stack (and its causes'), so a field that can hold a secret
// is dropped before the line. The message, name, stack, cause and every other field stay.
export function errorWithout(error: unknown, keys: readonly string[]): unknown {
  if (!(error instanceof Error)) return error;
  const own = error as unknown as Record<string, unknown>;
  if (!keys.some((key) => Object.getOwnPropertyDescriptor(own, key) !== undefined)) return error;
  // Same prototype (the serializer's `type` is its constructor's name), every other own property
  // copied with its descriptor: message, stack and cause stay as they were.
  const copy = Object.create(Object.getPrototypeOf(error) as object) as Error;
  for (const key of Object.getOwnPropertyNames(error)) {
    const descriptor = Object.getOwnPropertyDescriptor(error, key);
    if (!keys.includes(key) && descriptor !== undefined)
      Object.defineProperty(copy, key, descriptor);
  }
  return copy;
}

// simple-git's GitError keeps its task — the command line, a push's or fetch's authed URL
// (`https://x-access-token:…@`) included — as an own field; a child_process error keeps `cmd`,
// `stdout` and `stderr`. None of them is scrubbed by the serializer, so none goes through `err`:
// `noteGitFailure` puts the command and stderr on the line scrubbed and bounded.
export function gitErrorForLog(error: unknown): unknown {
  return errorWithout(error, ['task', 'cmd', 'stdout', 'stderr']);
}

// For a `.catch(…)`: note the failure, then answer `fallback` as the call always did.
export function gitFallback<T>(fallback: T, context: GitFailureContext): (error: unknown) => T {
  return (error: unknown) => {
    noteGitFailure(error, context);
    return fallback;
  };
}

// The filesystem's answer (_plans/run-logging/run-logging-and-error-handling.md, 10.3): a path
// that is not there (ENOENT, ENOTDIR — the `absentOn` codes) is the expected answer and gets a
// debug line; anything else — a permission error, a full disk, an I/O error — is logged at warn
// with `err`. Either way the caller answers what it always did: converting a catch keeps its
// outcome.
export interface FsFailureContext {
  // What was being done, e.g. `removeEntry.lstat`.
  op: string;
  path?: string;
  // The codes that mean "not there"; ENOENT and ENOTDIR unless the site says otherwise.
  absent?: readonly AbsentCode[];
  extra?: Record<string, unknown>;
}

export function noteFsFailure(
  error: unknown,
  context: FsFailureContext,
  logger?: Pick<pino.Logger, 'debug' | 'warn'>,
): 'absent' | 'broken' {
  const log = logger ?? getLogger();
  const fields = {
    op: context.op,
    ...(context.path !== undefined && { path: context.path }),
    ...context.extra,
  };
  if (isAbsence(error, context.absent ?? ['ENOENT', 'ENOTDIR'])) {
    log.debug({ ...fields, code: errorCodeOf(error) }, 'fs.path.absent');
    return 'absent';
  }
  log.warn({ ...fields, err: error }, 'fs.op.failed');
  return 'broken';
}

// For a `.catch(…)`: note the failure, then answer `fallback` as the call always did.
export function fsFallback<T>(fallback: T, context: FsFailureContext): (error: unknown) => T {
  return (error: unknown) => {
    noteFsFailure(error, context);
    return fallback;
  };
}
