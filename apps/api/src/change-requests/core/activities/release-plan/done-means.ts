// Who can make a step's `doneMeans` true (model-step-tools 8.1, 8.2): the one rule the plan gate's
// `outside_developer_done_means` refuses by and the planner's `classify_done_means` /
// `performer_of` ask — so the planner is told what the gate will decide, by the same function.
//
// An entry the developer cannot honestly confirm in its sandbox names:
//   required_verification   a required verification script (its command, package script or file)
//   outside_developer       a script that always runs outside the developer (`check:all`)
//   submit_command          a command Rogo itself runs at the submit — in command form
//                           (`pnpm lint`, `pnpm run lint`), never a bare word, so "lint clean on
//                           the changed files" stays the developer's
//   raw_git                 a git operation: commits, pushes and branches are Rogo's
//   pipeline_record         scope over Rogo's own records (`isPipelineRecord`, "the record folder")
//   outside_sandbox         work outside the sandbox: a deploy, a copy of prod, a local model run
//
// Matched on names and patterns only; prose that paraphrases them is plan review's to catch.

import { namedPathsIn } from '../../../../shared/core/domain/named-paths.js';
import { isPipelineRecord } from '../../domain/pipelineRecords.js';
import {
  namedOutsideDeveloper,
  OUTSIDE_DEVELOPER_SCRIPTS,
  outsideDeveloperNames,
  type RequiredVerificationFact,
} from '../../domain/required-verification-facts.js';
import {
  resolveVerificationCommands,
  resolveVerificationPolicy,
} from '../../domain/verification-policy.js';

export const DONE_MEANS_REASONS = [
  'required_verification',
  'outside_developer',
  'submit_command',
  'raw_git',
  'pipeline_record',
  'outside_sandbox',
] as const;
export type DoneMeansReason = (typeof DONE_MEANS_REASONS)[number];

export interface DoneMeansFacts {
  readonly required: readonly RequiredVerificationFact[];
  // The commands Rogo runs at the submit, each as `<file> <args…>` (`pnpm run lint`).
  readonly submitCommands: readonly string[];
}

export interface DoneMeansClass {
  readonly entry: string;
  readonly performer: 'developer' | 'outside_developer';
  // What made it the outside's, each with the names or text that matched; empty for the developer.
  readonly reasons: readonly { reason: DoneMeansReason; names: string[] }[];
}

const PACKAGE_MANAGERS = ['pnpm', 'npm', 'yarn', 'bun'] as const;

// Every command form a submit command is written in: `<pm> run <script>` and `<pm> <script>` for a
// package script, under any package manager; any other command as it is.
export function submitCommandForms(commands: readonly string[]): string[] {
  const forms = new Set<string>();
  for (const command of commands) {
    const [file, ...args] = command.trim().split(/\s+/u);
    const script = args[0] === 'run' ? args.slice(1).join(' ') : null;
    if (
      file !== undefined &&
      (PACKAGE_MANAGERS as readonly string[]).includes(file) &&
      script !== null
    ) {
      for (const pm of PACKAGE_MANAGERS) {
        forms.add(`${pm} run ${script}`);
        forms.add(`${pm} ${script}`);
      }
    } else forms.add(command.trim());
  }
  return [...forms];
}

// The git operations that write (a read — `git log`, `git diff` — is a tool's, and names nothing
// the developer must do).
const GIT_WRITES: ReadonlySet<string> = new Set([
  'add',
  'commit',
  'push',
  'pull',
  'rebase',
  'merge',
  'checkout',
  'switch',
  'reset',
  'restore',
  'stash',
  'cherry-pick',
  'tag',
  'branch',
  'fetch',
  'clone',
  'revert',
  'am',
  'apply',
]);
const RECORD_PHRASES = ['own record folder', 'record folder', 'pipeline record'];
const SANDBOX_PHRASES = [
  'deploy',
  'deployed',
  'deploys',
  'deploying',
  'deployment',
  'rogo-deploy',
  'rogo-admin',
  'copy:from',
  'copy of prod',
  'on prod',
  'in production',
  'ollama',
  'lm studio',
  'a local model',
  'local model run',
  'local grok run',
  'local claude run',
  'local codex run',
  'local gpt run',
  'local harness run',
  'a real harness run',
];
const WORD_CHAR = /[a-z0-9_]/u;

// Each phrase found in the text as whole words, case-insensitively, as it is written there.
function phrasesIn(text: string, phrases: readonly string[]): string[] {
  const lower = text.toLowerCase();
  const found = new Set<string>();
  for (const phrase of phrases) {
    for (let at = lower.indexOf(phrase); at !== -1; at = lower.indexOf(phrase, at + 1)) {
      const before = at === 0 ? '' : lower.charAt(at - 1);
      const after = lower.charAt(at + phrase.length);
      if (WORD_CHAR.test(before) || WORD_CHAR.test(after)) continue;
      found.add(text.slice(at, at + phrase.length));
      break;
    }
  }
  return [...found];
}

// Every `git <write>` the text names.
function gitWritesIn(text: string): string[] {
  const words = text.toLowerCase().split(/[^a-z0-9-]+/u);
  const found = new Set<string>();
  for (const [index, word] of words.entries()) {
    const next = words[index + 1];
    if (word === 'git' && next !== undefined && GIT_WRITES.has(next)) found.add(`git ${next}`);
  }
  return [...found];
}

/** Who can make one `doneMeans` entry true, and why when it is not the developer. */
export function classifyDoneMeans(entry: string, facts: DoneMeansFacts): DoneMeansClass {
  const reasons: { reason: DoneMeansReason; names: string[] }[] = [];
  const add = (reason: DoneMeansReason, names: string[]) => {
    if (names.length > 0) reasons.push({ reason, names });
  };
  const outside = new Set<string>(OUTSIDE_DEVELOPER_SCRIPTS);
  const named = namedOutsideDeveloper(entry, outsideDeveloperNames(facts.required));
  add(
    'required_verification',
    named.filter((name) => !outside.has(name)),
  );
  add(
    'outside_developer',
    named.filter((name) => outside.has(name)),
  );
  add('submit_command', namedOutsideDeveloper(entry, submitCommandForms(facts.submitCommands)));
  add('raw_git', gitWritesIn(entry));
  add('pipeline_record', [
    ...phrasesIn(entry, RECORD_PHRASES),
    ...namedPathsIn(entry).filter((path) => isPipelineRecord(path)),
  ]);
  add('outside_sandbox', phrasesIn(entry, SANDBOX_PHRASES));
  return {
    entry,
    performer: reasons.length === 0 ? 'developer' : 'outside_developer',
    reasons,
  };
}

/** Each entry classified, in order. */
export function classifyDoneMeansEntries(
  entries: readonly string[],
  facts: DoneMeansFacts,
): DoneMeansClass[] {
  return entries.map((entry) => classifyDoneMeans(entry, facts));
}

/** The plain words for each reason, as the gate's refusal and the planner's query say them. */
export const DONE_MEANS_REASON_TEXT: Readonly<Record<DoneMeansReason, string>> = {
  required_verification:
    'a required verification script — local verification runs it on a managed lease after the developer',
  outside_developer: 'a script that always runs outside the developer',
  submit_command: 'a command Rogo runs itself at the submit — the developer never names it as done',
  raw_git: 'a git operation — Rogo commits, pushes and branches',
  pipeline_record: "scope over Rogo's own records — never the developer's to change or claim",
  outside_sandbox: 'work outside the sandbox — a deploy, a copy of prod, a local model run',
};

// The commands the submit's completion check runs (`resolveVerificationCommands` over the completion
// policy), each as `<file> <args…>`; the package manager is read as pnpm — `submitCommandForms`
// matches every package manager's spelling of a script.
export function submitCommandsOf(
  settings: Record<string, unknown>,
  scripts: Record<string, string>,
): string[] {
  const policy = resolveVerificationPolicy(settings, 'completion');
  if (policy.error !== undefined) return [];
  return resolveVerificationCommands('pnpm', policy.options, scripts)
    .commands.filter((command) => command.notRun === undefined)
    .map((command) => [command.file, ...command.args].join(' '));
}
