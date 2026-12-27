// What a verification run's failures say, shaped once (model-step-tools 6.3): the failure text
// `local_verification` hands back to the developer (`formatFailures`, moved here from
// `infrastructure/agents/system/verify.ts`, which calls it), and the same run as data for a step's
// `check_results` — each command passed, failed on its exit, timed out, not run or failed on the
// environment, its failing tests named and its output tail with terminal escapes stripped.

import { stripVTControlCharacters } from 'node:util';

import { tail } from '@rogo/api-schemas/primitives';

import { BROWSER_EVIDENCE_HEADING, formatBrowserReports } from '../domain/browser-verification.js';
import { interpretVerification } from '../domain/verification-policy.js';
import type {
  VerificationCheck,
  VerificationResult,
  WorktreeWrite,
} from '../ports/VerificationRunner.port.js';

/** A command's output as a model reads it: terminal colour and cursor escapes taken out. */
export function plainOutput(output: string): string {
  return stripVTControlCharacters(output);
}

/** Each failed command with its exit and output, then the browser evidence the run recorded. */
export function formatFailures(checks: VerificationCheck[]): string {
  const attributed = attributionsOf(checks);
  const commands = checks
    .filter((c) => !c.ok)
    .map((c) => {
      const attribution = attributed.get(c);
      const said = attribution === undefined ? '' : `${attributionLine(attribution)}\n`;
      return `$ ${c.command} (exit ${String(c.exitCode)})\n${said}${reserveBrowserHeading(plainOutput(c.outputTail))}`;
    })
    .join('\n\n');
  return [commands, formatBrowserReports(checks)].filter(Boolean).join('\n\n');
}

export type CheckAttribution = 'candidate' | 'baseline' | 'unknown';

interface Attributed {
  attribution: CheckAttribution;
  reason: string;
}

const ATTRIBUTION_WORDS: Readonly<Record<CheckAttribution, string>> = {
  candidate: 'Attributed to this change',
  baseline: 'Attributed to the base',
  unknown: 'Attribution unknown',
};

function attributionLine(attributed: Attributed): string {
  return `${ATTRIBUTION_WORDS[attributed.attribution]}: ${attributed.reason}`;
}

function attributionsOf(checks: readonly VerificationCheck[]): Map<VerificationCheck, Attributed> {
  const found = new Map<VerificationCheck, Attributed>();
  for (const finding of interpretVerification({ packageManager: null, checks: [...checks] })
    .findings) {
    const { check, kind } = finding;
    if (check === null) continue;
    if (
      kind === 'candidate' ||
      kind === 'baseline' ||
      (kind === 'unknown' && check.evidence !== undefined)
    )
      found.set(check, { attribution: kind, reason: finding.reason });
  }
  return found;
}

// Command output cannot mint the reserved section that the gate-history reader trusts.
function reserveBrowserHeading(output: string): string {
  return output
    .split('\n')
    .map((line) => (line === BROWSER_EVIDENCE_HEADING ? `[command output] ${line}` : line))
    .join('\n');
}

export type CheckCommandStatus =
  | 'passed'
  | 'failed'
  | 'timed_out'
  | 'not_run'
  | 'environment'
  | 'reused';

export interface CheckCommandResult {
  name: string;
  command: string;
  status: CheckCommandStatus;
  // The command's own exit; null when it did not exit on its own (timed out, not run).
  exitCode: number | null;
  // Why it did not run, or what of the environment failed it.
  reason?: string;
  // The tests its output names as failing (vitest, jest, node:test, mocha), at most 50.
  failingTests?: string[];
  // The tail of its output, escapes stripped; only for a command that did not pass.
  output?: string;
  // Not run here: a kept run's pass on the same tree, finished then (ISO).
  reusedFrom?: string;
  attribution?: CheckAttribution;
  attributionReason?: string;
  onBase?: 'red' | 'passed' | 'unavailable';
  flaky?: { exitCode: number; failingTests: string[] };
}

export interface CheckResults {
  // The run as the shared policy reads it (`interpretVerification`).
  outcome: 'passed' | 'skipped' | 'failed' | 'unavailable' | 'mixed';
  reason: string | null;
  skipped?: string;
  commands: CheckCommandResult[];
  // The commands by what happened to them, by name.
  failing: string[];
  timedOut: string[];
  notRun: string[];
  environment: string[];
  // What a guarded run wrote, and whether it was put back.
  worktreeWrites?: string[];
}

// The most failing tests one command lists.
const FAILING_TESTS = 50;

/** A run as data: each command's status, its failing tests, and the output of what failed. */
export function checkResultsOf(result: VerificationResult, outputChars = 4000): CheckResults {
  const interpreted = interpretVerification(result);
  const attributed = attributionsOf(result.checks);
  const commands = result.checks.map((check) => ({
    ...commandResultOf(check, outputChars),
    ...attributionFields(check, attributed.get(check)),
  }));
  const named = (status: CheckCommandStatus): string[] =>
    commands.filter((command) => command.status === status).map((command) => command.name);
  return {
    outcome: interpreted.outcome,
    reason: interpreted.reason,
    ...(result.skipped !== undefined && { skipped: result.skipped }),
    commands,
    failing: named('failed'),
    timedOut: named('timed_out'),
    notRun: named('not_run'),
    environment: named('environment'),
    ...writesOf(result.writes),
  };
}

function attributionFields(
  check: VerificationCheck,
  attributed: Attributed | undefined,
): Pick<CheckCommandResult, 'attribution' | 'attributionReason' | 'onBase' | 'flaky'> {
  const base = check.evidence?.base?.state;
  return {
    ...(attributed !== undefined && {
      attribution: attributed.attribution,
      attributionReason: attributed.reason,
    }),
    ...(base !== undefined && { onBase: base }),
    ...(check.flaky !== undefined && { flaky: check.flaky }),
  };
}

/** What a run printed that its reader wants: each failed command's output, else the last one's. */
export function outputOf(result: VerificationResult, outputChars = 4000): string {
  const failed = result.checks.filter((check) => !check.ok);
  const shown = failed.length > 0 ? failed : result.checks.slice(-1);
  return tail(shown.map((check) => plainOutput(check.outputTail).trim()).join('\n'), outputChars);
}

function commandResultOf(check: VerificationCheck, outputChars: number): CheckCommandResult {
  const base = { name: check.name, command: check.command };
  if (check.reusedFrom !== undefined)
    return { ...base, status: 'reused', exitCode: 0, reusedFrom: check.reusedFrom };
  if (check.notRun !== undefined)
    return {
      ...base,
      status: check.environmentFailure === undefined ? 'not_run' : 'environment',
      exitCode: null,
      reason: check.environmentFailure ?? check.notRun,
    };
  if (check.ok) return { ...base, status: 'passed', exitCode: check.exitCode };
  const output = tail(plainOutput(check.outputTail), outputChars);
  // What the runner read from the whole output; only a check recorded before it falls back to
  // the tail (base-verification-runs-the-developer-gate-checks 2.1).
  const failingTests = check.failingTests ?? failingTestsOf(output);
  const detail = {
    output,
    ...(failingTests.length > 0 && { failingTests }),
  };
  if (check.timedOut === true) return { ...base, status: 'timed_out', exitCode: null, ...detail };
  if (check.environmentFailure !== undefined)
    return {
      ...base,
      status: 'environment',
      exitCode: check.exitCode,
      reason: check.environmentFailure,
      ...detail,
    };
  return { ...base, status: 'failed', exitCode: check.exitCode, ...detail };
}

// A failing test's line in the runners' own reporters: vitest and jest (`FAIL  file > name`,
// `× name`, `✗`, `✕`), node:test and TAP (`not ok 3 - name`), mocha (`  1) name`).
const FAIL_MARKS = ['FAIL ', '× ', '✗ ', '✕ '];
const TAP_FAILURE = /^not ok \d+ - /u;
const MOCHA_FAILURE = /^ {2}\s*\d+\) /u;

function failingTestOf(line: string): string | null {
  const trimmed = line.trim();
  const mark = FAIL_MARKS.find((candidate) => trimmed.startsWith(candidate));
  if (mark !== undefined) return trimmed.slice(mark.length).trim();
  const tap = TAP_FAILURE.exec(trimmed);
  if (tap !== null) return trimmed.slice(tap[0].length).trim();
  const mocha = MOCHA_FAILURE.exec(line);
  return mocha === null ? null : line.slice(mocha[0].length).trim();
}

// vitest's `× name 65ms` ends in the test's duration; the name is what is before it.
function isDuration(word: string): boolean {
  let amount = '';
  if (word.endsWith('ms')) amount = word.slice(0, -2);
  else if (word.endsWith('s')) amount = word.slice(0, -1);
  return amount !== '' && !Number.isNaN(Number(amount));
}

function withoutDuration(name: string): string {
  const cut = name.lastIndexOf(' ');
  return cut > 0 && isDuration(name.slice(cut + 1)) ? name.slice(0, cut) : name;
}

/**
 * The tests an output names as failing, each once, in the order named. A test vitest names twice —
 * `× name 65ms` while it runs, `FAIL  file > suite > name` in its summary — is kept once, by its
 * full name.
 */
export function failingTestsOf(output: string): string[] {
  const found = new Set<string>();
  for (const line of output.split('\n')) {
    const raw = failingTestOf(line);
    const name = raw === null ? undefined : withoutDuration(raw);
    if (name !== undefined && name !== '') found.add(name);
  }
  const named = [...found];
  return named
    .filter((name) => !named.some((other) => other !== name && other.endsWith(` > ${name}`)))
    .slice(0, FAILING_TESTS);
}

const TEST_FILE = /^[\w@.\-/[\]()]+\.[cm]?[jt]sx?$/u;

/** The file a failing test's name starts with (`src/a.test.ts > suite > name`); null when none. */
export function testFileOf(name: string): string | null {
  const head = name.split(' > ')[0]?.trim() ?? '';
  const word = head.split(/\s+/u).at(-1) ?? '';
  return TEST_FILE.test(word) ? word : null;
}

function writesOf(
  writes: readonly WorktreeWrite[] | undefined,
): { worktreeWrites: string[] } | Record<string, never> {
  if (writes === undefined || writes.length === 0) return {};
  return {
    worktreeWrites: writes.map(
      (w) => `${w.path} (${w.change}${w.undone ? ', put back' : ', could NOT be put back'})`,
    ),
  };
}
