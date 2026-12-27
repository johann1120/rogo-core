// A check a step asks Rogo to run, resolved to what the verification runner runs
// (model-step-tools 6.1; taken out of `run-check.ts`'s `resolveCheck`). The model names a kind and,
// for some, the files, the package or the gate stage; it never composes a command line. Each kind
// resolves in code:
//
//   - `completion` — the developer's whole completion profile, exactly as its submit runs it
//     (`resolveVerificationPolicy(…, 'completion')`): the one run whose pass is kept under the
//     tree's check fingerprint, so the submit's completion check reuses it on the same tree (6.5);
//   - `typecheck` — the repository's preparation first (`prepare`), then its `typecheck` script —
//     the whole repository's, or one workspace package's (`package`, a folder with its own script);
//   - `prepare` — the repository's preparation alone: the commands its verification setting names
//     (`settings.verification.prepare`), else its own `pretypecheck` script — the code generation
//     and builds a typecheck reads, which a run without them reports as false reds;
//   - `lint` — the repository's `lint` script, or on the given files: the file command its
//     verification setting names (`fileCommands.lint`), else its `lint` script, the files after it;
//   - `test` — the repository's `test` script;
//   - `spec` — the given spec files, each one the repository's spec patterns admit, run by
//     `fileCommands.spec`, else its `test` script, the files after it;
//   - `stage` — one stage of the repository's gate (`scripts/gate-stages.json`, where it has one),
//     its command read from the change request's base, never from the worktree under change.
//
// A file is checked before anything runs: normalised and repository-relative, no `..`, no option
// (`-x`), no shell character, an existing file inside the worktree — and it reaches the runner as
// one argv element (`VerificationInvocation.args`), never spliced into a command string.
// The diff kinds (`diff`, `diff_stat`) left with Phase 4: git's own tools answer them.

import { isRecord, normalizeRepoPath } from '@rogo/api-schemas/primitives';

import { ToolCallRefusedError } from '../../../agent-execution/core/ports/session-tools.js';
import { isSpecPath } from '../../../shared/core/domain/spec-patterns.js';
import { resolveVerificationPolicy } from '../domain/verification-policy.js';
import { type RunCheckSettings, readRunCheckSettings } from '../domain/verification-settings.js';
import type {
  VerificationInvocation,
  VerificationLimits,
  VerifyOptions,
} from '../ports/VerificationRunner.port.js';

export const CHECK_KINDS = [
  'completion',
  'typecheck',
  'prepare',
  'lint',
  'test',
  'spec',
  'stage',
] as const;
// `screen` is asked with `view_screen`, never with `run_check`: pictures of one screen.
export type CheckKind = (typeof CHECK_KINDS)[number] | 'screen';

// The most files one file-scoped check takes.
export const MAX_CHECK_FILES = 50;

export interface CheckRequest {
  check: CheckKind;
  files?: readonly string[];
  package?: string;
  stage?: string;
  screen?: string;
}

// What a request is resolved against: the run's own reads, never the model's text.
export interface CheckRequestSources {
  // The repository's settings (`settings.verification`).
  settings: () => Promise<Record<string, unknown>>;
  // A worktree file's text, null when it is not there.
  readWorking: (rel: string) => Promise<string | null>;
  // What a repository-relative path is inside the worktree, links resolved within it; null when it
  // is not there or resolves outside.
  pathKind: (rel: string) => Promise<'file' | 'dir' | null>;
  specPatterns: () => Promise<readonly string[]>;
  // The gate's stages as the change request's base carries them, by name; null when it has none.
  gateStages: () => Promise<ReadonlyMap<string, string> | null>;
  // The run's own limits (`verificationLimitsOf` of its frozen settings).
  limits: VerificationLimits;
}

export interface ResolvedCheck {
  kind: CheckKind | 'format';
  // What the check is called in its answers: `spec src/a.spec.ts`, `typecheck apps/api`.
  label: string;
  // What the runner is asked, less the run's own facts (its CR id, signal and write guard).
  options: VerifyOptions;
  // The whole completion profile: the run whose pass is kept for the submit (6.5). Every other
  // kind is information only.
  full: boolean;
}

// What a path may not hold: a control character, or a character a shell would read.
const UNSAFE_PATH = /[\p{Cc};&|$`<>\\]/u;

/** A file a check takes, checked: repository-relative, inside the worktree, an existing file. */
export async function checkFilePath(
  raw: unknown,
  pathKind: CheckRequestSources['pathKind'],
): Promise<string> {
  if (typeof raw !== 'string' || raw.trim() === '')
    throw new ToolCallRefusedError('Name each file as a repository-relative path.');
  if (UNSAFE_PATH.test(raw))
    throw new ToolCallRefusedError(
      `"${raw}" is not a file path: a check takes paths only, never a command or a shell character.`,
    );
  const rel = normalizeRepoPath(raw);
  if (rel === null || rel === '' || rel.split('/').includes('..'))
    throw new ToolCallRefusedError(`"${raw}" is not a repository-relative path.`);
  if (rel.startsWith('-'))
    throw new ToolCallRefusedError(`"${raw}" reads as an option, not a file: name a file.`);
  if ((await pathKind(rel)) !== 'file')
    throw new ToolCallRefusedError(`${rel} is not a file in this worktree.`);
  return rel;
}

// What one kind is resolved with: the request, its checked files, and the run's reads.
interface KindInput {
  request: CheckRequest;
  files: readonly string[];
  settings: Record<string, unknown>;
  named: RunCheckSettings;
  sources: CheckRequestSources;
  // A check that never installs, held to the run's limits.
  quiet: VerifyOptions;
}

type KindResolver = (input: KindInput) => Promise<ResolvedCheck>;

// Each kind's resolver, by kind: a new kind is a new entry.
// A screen's name reaches the command as one argument: no control or shell character.
const UNSAFE_SCREEN = /[^\p{L}\p{N} ._&'()/:-]/u;

const KINDS: Readonly<Record<CheckKind, KindResolver>> = {
  completion: ({ settings, sources }) => {
    const policy = resolveVerificationPolicy(settings, 'completion');
    if (policy.error !== undefined) throw new ToolCallRefusedError(policy.error);
    // The run's own limits; the commands, the install rule and the exclusions are the submit's,
    // so the fingerprint is the one its completion check takes.
    return Promise.resolve({
      kind: 'completion',
      label: 'completion',
      options: { ...policy.options, limits: sources.limits },
      full: true,
    });
  },
  prepare: async ({ named, sources, quiet }) => {
    const prepare = await prepareOf(named.prepare, sources);
    if (prepare.length === 0)
      throw new ToolCallRefusedError(
        'This repository names no preparation: neither `settings.verification.prepare` nor a ' +
          '`pretypecheck` script. Run `typecheck` directly.',
      );
    return {
      kind: 'prepare',
      label: 'prepare',
      options: { ...quiet, invocations: prepare },
      full: false,
    };
  },
  typecheck: async ({ request, named, sources, quiet }) => {
    const prepare = await prepareOf(named.prepare, sources);
    const target = await typecheckOf(request.package, sources);
    return {
      kind: 'typecheck',
      label: target.dir === undefined ? 'typecheck' : `typecheck ${target.dir}`,
      options: { ...quiet, invocations: [...prepare, target] },
      full: false,
    };
  },
  lint: ({ files, named, quiet }) => {
    const lint: VerificationInvocation =
      files.length === 0
        ? { name: 'lint', script: 'lint' }
        : fileInvocation('lint', named.fileCommands.lint, 'lint', files);
    return Promise.resolve({
      kind: 'lint',
      label: files.length === 0 ? 'lint' : `lint ${files.join(' ')}`,
      options: { ...quiet, invocations: [lint] },
      full: false,
    });
  },
  test: ({ quiet }) =>
    Promise.resolve({
      kind: 'test',
      label: 'test',
      options: { ...quiet, invocations: [{ name: 'test', script: 'test' }] },
      full: false,
    }),
  spec: async ({ files, named, sources, quiet }) => {
    if (files.length === 0)
      throw new ToolCallRefusedError('`spec` runs the spec files you name in `files`.');
    const patterns = await sources.specPatterns();
    const off = files.filter((file) => !isSpecPath(file, patterns));
    if (off.length > 0)
      throw new ToolCallRefusedError(
        `${off.join(', ')} ${off.length === 1 ? 'is' : 'are'} not a spec by this repository's ` +
          `spec patterns (${patterns.join(', ')}).`,
      );
    return {
      kind: 'spec',
      label: `spec ${files.join(' ')}`,
      options: {
        ...quiet,
        invocations: [fileInvocation('spec', named.fileCommands.spec, 'test', files)],
      },
      full: false,
    };
  },
  stage: async ({ request, sources, quiet }) => {
    const stages = await sources.gateStages();
    if (stages === null || stages.size === 0)
      throw new ToolCallRefusedError(
        'This repository has no gate stages (scripts/gate-stages.json).',
      );
    const name = request.stage ?? '';
    const command = stages.get(name);
    if (command === undefined) {
      const asked = name === '' ? 'Name a `stage`' : `"${name}" is not a gate stage`;
      throw new ToolCallRefusedError(`${asked}: one of ${[...stages.keys()].join(', ')}.`);
    }
    return {
      kind: 'stage',
      label: `stage ${name}`,
      options: { ...quiet, invocations: [{ name, command }] },
      full: false,
    };
  },
  screen: ({ request, named, quiet }) => {
    if (named.screenCommand === undefined)
      throw new ToolCallRefusedError('This repository names no command that shows a screen.');
    const screen = (request.screen ?? '').trim();
    if (screen === '' || screen.startsWith('-') || UNSAFE_SCREEN.test(screen))
      throw new ToolCallRefusedError(
        'Name one screen in plain words, as the repository names it: letters, digits and spaces.',
      );
    return Promise.resolve({
      kind: 'screen',
      label: `screen ${screen}`,
      options: {
        ...quiet,
        invocations: [{ name: 'screen', command: named.screenCommand, args: [screen] }],
      },
      full: false,
    });
  },
};
const KIND_RESOLVERS: ReadonlyMap<CheckKind, KindResolver> = new Map(
  Object.entries(KINDS) as [CheckKind, KindResolver][],
);

function isCheckKind(value: unknown): value is CheckKind {
  return value === 'screen' || (CHECK_KINDS as readonly unknown[]).includes(value);
}

/** The request resolved to what the runner runs, or the refusal that says what may be asked. */
export async function resolveCheckRequest(
  request: CheckRequest,
  sources: CheckRequestSources,
): Promise<ResolvedCheck> {
  const kind: unknown = request.check;
  if (!isCheckKind(kind))
    throw new ToolCallRefusedError(
      `"${String(kind)}" is not a check: one of ${CHECK_KINDS.join(', ')}.`,
    );
  const settings = await sources.settings();
  const resolve = KIND_RESOLVERS.get(kind);
  if (resolve === undefined) throw new ToolCallRefusedError(`"${kind}" is not a check.`);
  return await resolve({
    request,
    files: await filesOf(request, sources),
    settings,
    named: readRunCheckSettings(settings),
    sources,
    quiet: { install: false, limits: sources.limits },
  });
}

async function filesOf(request: CheckRequest, sources: CheckRequestSources): Promise<string[]> {
  const raw = request.files ?? [];
  if (raw.length === 0) return [];
  if (request.check !== 'lint' && request.check !== 'spec')
    throw new ToolCallRefusedError(
      `\`files\` is for \`lint\` and \`spec\`, not \`${request.check}\`.`,
    );
  if (raw.length > MAX_CHECK_FILES)
    throw new ToolCallRefusedError(`At most ${String(MAX_CHECK_FILES)} files in one check.`);
  const checked: string[] = [];
  for (const file of raw) checked.push(await checkFilePath(file, sources.pathKind));
  return [...new Set(checked)];
}

// A file-scoped check: the setting's command, else the repository's own script, the files after it.
function fileInvocation(
  name: string,
  command: string | undefined,
  script: string,
  files: readonly string[],
): VerificationInvocation {
  return command === undefined ? { name, script, args: files } : { name, command, args: files };
}

export async function preparationOf(
  sources: Pick<CheckRequestSources, 'settings' | 'readWorking'>,
): Promise<VerificationInvocation[]> {
  return await prepareOf(readRunCheckSettings(await sources.settings()).prepare, sources);
}

// The repository's preparation: its setting's commands, else its own `pretypecheck` script.
async function prepareOf(
  configured: readonly string[] | null,
  sources: Pick<CheckRequestSources, 'readWorking'>,
): Promise<VerificationInvocation[]> {
  if (configured !== null)
    return configured.map((command, index) => ({
      name: configured.length === 1 ? 'prepare' : `prepare ${String(index + 1)}`,
      command,
    }));
  const scripts = scriptsOf(await sources.readWorking('package.json'));
  return scripts.has('pretypecheck') ? [{ name: 'prepare', script: 'pretypecheck' }] : [];
}

// The whole repository's typecheck, or one workspace package's: a folder with its own script.
async function typecheckOf(
  raw: string | undefined,
  sources: CheckRequestSources,
): Promise<VerificationInvocation & { dir?: string }> {
  if (raw === undefined || raw.trim() === '' || normalizeRepoPath(raw) === '')
    return { name: 'typecheck', script: 'typecheck' };
  const dir = normalizeRepoPath(raw);
  if (dir === null || UNSAFE_PATH.test(raw) || dir.startsWith('-') || dir.split('/').includes('..'))
    throw new ToolCallRefusedError(`"${raw}" is not a package folder of this repository.`);
  if ((await sources.pathKind(dir)) !== 'dir')
    throw new ToolCallRefusedError(`${dir} is not a folder in this worktree.`);
  const manifest = await sources.readWorking(`${dir}/package.json`);
  if (manifest === null)
    throw new ToolCallRefusedError(`${dir} has no package.json: name a package folder.`);
  const scripts = scriptsOf(manifest);
  const script = ['typecheck', 'type-check'].find((name) => scripts.has(name)) ?? null;
  if (script === null)
    throw new ToolCallRefusedError(
      `${dir}/package.json has no "typecheck" script (nor "type-check").`,
    );
  return { name: 'typecheck', script, dir };
}

function scriptsOf(manifest: string | null): ReadonlySet<string> {
  if (manifest === null) return new Set();
  try {
    const parsed: unknown = JSON.parse(manifest);
    const scripts = isRecord(parsed) ? parsed['scripts'] : null;
    return isRecord(scripts) ? new Set(Object.keys(scripts)) : new Set();
  } catch {
    // silent-catch-ok: an unreadable package.json names no script; the runner reports it when run
    return new Set();
  }
}

/**
 * `format_files` (model-step-tools 7.2): the repository's fix commands (`fixCommands`) on the given
 * files — this run's changed files, Rogo's records already left out by the caller — each file
 * checked as a file check's is and passed as argv. Refused when the repository names none.
 */
export async function resolveFormatRequest(
  raw: readonly string[],
  sources: CheckRequestSources,
): Promise<ResolvedCheck> {
  const named = readRunCheckSettings(await sources.settings());
  if (named.fixCommands.length === 0)
    throw new ToolCallRefusedError(
      'This repository names no fix commands (`settings.verification.fixCommands`): nothing to format with.',
    );
  if (raw.length === 0) throw new ToolCallRefusedError('No changed file of yours to format.');
  if (raw.length > MAX_CHECK_FILES)
    throw new ToolCallRefusedError(`At most ${String(MAX_CHECK_FILES)} files in one format.`);
  const files: string[] = [];
  for (const file of raw) files.push(await checkFilePath(file, sources.pathKind));
  return {
    kind: 'format',
    label: `format ${files.join(' ')}`,
    options: {
      install: false,
      limits: sources.limits,
      invocations: named.fixCommands.map((command, index) => ({
        name: named.fixCommands.length === 1 ? 'format' : `format ${String(index + 1)}`,
        command,
        args: files,
      })),
    },
    full: false,
  };
}

/** The gate stages a `scripts/gate-stages.json` text names: each stage's `run`, by name. */
export function gateStagesOf(text: string | null): ReadonlyMap<string, string> | null {
  if (text === null) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    const stages = isRecord(parsed) ? parsed['stages'] : null;
    if (!isRecord(stages)) return null;
    const found = new Map<string, string>();
    for (const [name, stage] of Object.entries(stages)) {
      const run = isRecord(stage) ? stage['run'] : null;
      if (typeof run === 'string' && run.trim() !== '') found.set(name, run.trim());
    }
    return found;
  } catch {
    // silent-catch-ok: a gate file that does not parse names no stage
    return null;
  }
}
