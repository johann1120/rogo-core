// The base run on the CR page (_plans/early-lint-and-lint-limits.md Phase 4): the repository's
// checks on the change request's base — the developer's own, install, lint, typecheck and tests
// (_plans/base-verification-runs-the-developer-gate-checks.md) — run beside the design steps.
// One reading of its CR fact (`CrSnapshot.baseVerification`) for every place that shows it: the
// Graph's node, the Steps row and the detail's results. The fact is the result; the activity record
// is the execution (4.5–4.7): a delivery error on the record is a second line, never the state.
// Pure.

import type { CrViewBaseVerification } from '@rogo/api-schemas';

import type { NodeState } from '../components/WorkflowDiagram/deriveStepStatus';
import type { ActivityRecordRow, CrSnapshot } from './snapshotTypes';

// The node and row id, and the activity type it runs as (selecting it opens its record).
export const BASE_VERIFICATION_NODE_ID = 'base_verification';
export const BASE_VERIFICATION_ACTIVITY = 'base_verification';
export const BASE_VERIFICATION_TITLE = 'Base Verification';

export type BaseVerificationCheckState = 'passed' | 'failed' | 'unavailable';

export interface BaseVerificationCheckView {
  readonly name: string;
  readonly state: BaseVerificationCheckState;
  // Why it failed or could not be judged; null on a pass.
  readonly reason: string | null;
  // The red check's command and its output's tail; absent on any other check.
  readonly command?: string;
  readonly output?: string;
  // The tests the red check names as failing, read from its whole output; empty when it names none.
  readonly failingTests?: readonly string[];
}

export interface BaseVerificationView {
  readonly state: NodeState;
  // The one line that says what it found.
  readonly headline: string;
  readonly checks: readonly BaseVerificationCheckView[];
  readonly reason: string | null;
  readonly baseSha: string;
  readonly durationMs: number;
  // When its commands started, and when it finished (null while running).
  readonly startedAt: string;
  readonly completedAt: string | null;
}

/**
 * How the base run reads on the page. Running is `active`; passed `success`; a red base `failed`
 * (its checks failed — the change request stops until the target branch is fixed and it is
 * restarted); unavailable `blocked` (it could not judge the base). Null before it starts.
 */
export function baseVerificationView(
  fact: CrViewBaseVerification | undefined | null,
): BaseVerificationView | null {
  if (fact === undefined || fact === null) return null;
  const redCommands = [...new Set(fact.red.map((check) => check.command))];
  const checks = checksOf(fact);
  const running = fact.outcome === 'running';
  // `at` is when the fact was recorded: a running fact's start, a result's end (4.11). A fact from
  // before `startedAt` existed gives its start as its end less its duration.
  const startedAt =
    fact.startedAt ??
    (running ? fact.at : new Date(Date.parse(fact.at) - fact.durationMs).toISOString());
  const base = {
    checks,
    reason: fact.reason,
    baseSha: fact.baseSha,
    durationMs: fact.durationMs,
    startedAt,
    completedAt: running ? null : fact.at,
  };
  switch (fact.outcome) {
    case 'running': {
      return { ...base, state: 'active', headline: "Checking the base: the developer's checks" };
    }
    case 'passed': {
      return {
        ...base,
        state: 'success',
        headline:
          fact.ran.length === 0
            ? 'The base has nothing to check'
            : `The base passes: ${fact.ran.join(', ')}`,
      };
    }
    case 'red': {
      return {
        ...base,
        state: 'failed',
        headline: `The base fails ${redCommands.map((command) => '`' + command + '`').join(', ')} — fix the target branch, then restart`,
      };
    }
    case 'unavailable': {
      return {
        ...base,
        state: 'blocked',
        headline: `Could not check the base: ${fact.reason ?? 'no reason given'}`,
      };
    }
  }
}

// "12.3s" / "2m 05s" for the run's duration.
export function formatBaseDuration(durationMs: number): string {
  const seconds = Math.round(durationMs / 100) / 10;
  if (seconds < 60) return `${String(seconds)}s`;
  const whole = Math.round(seconds);
  return `${String(Math.floor(whole / 60))}m ${String(whole % 60).padStart(2, '0')}s`;
}

// Each check by its own state (4.11), with a red check's command and output beside it. A fact from
// before per-check states existed is read as it can be: on a pass every check passed; otherwise a
// red check failed and the rest are not known to have passed, so they read unavailable.
function checksOf(fact: CrViewBaseVerification): BaseVerificationCheckView[] {
  const redOf = (name: string) => fact.red.find((check) => check.name === name);
  const withRed = (view: BaseVerificationCheckView): BaseVerificationCheckView => {
    const red = redOf(view.name);
    return red === undefined
      ? view
      : {
          ...view,
          command: red.command,
          output: red.output,
          failingTests: red.failingTests ?? [],
        };
  };
  const views: BaseVerificationCheckView[] =
    fact.checks === undefined
      ? fact.ran.map((name) => {
          if (redOf(name) !== undefined) return { name, state: 'failed', reason: null };
          if (fact.outcome === 'passed') return { name, state: 'passed', reason: null };
          return { name, state: 'unavailable', reason: fact.reason };
        })
      : fact.checks.map((check) => ({
          name: check.name,
          state: check.state,
          reason: check.reason,
        }));
  const shown = views.map((view) => withRed(view));
  // A red check the run did not list (it should) still shows.
  for (const red of fact.red)
    if (!shown.some((view) => view.name === red.name))
      shown.push({
        name: red.name,
        state: 'failed',
        reason: null,
        command: red.command,
        output: red.output,
        failingTests: red.failingTests ?? [],
      });
  return shown;
}

// The mark a check reads by: ✓ passed, ✗ failed, – could not be judged.
export function checkMark(state: BaseVerificationCheckState): string {
  if (state === 'passed') return '✓';
  if (state === 'failed') return '✗';
  return '–';
}

/**
 * The base run's activity records, oldest first, the one that wrote the shown fact last — read
 * straight from the CR's records: the run tree keeps no unplaced record but the intake's
 * (`runTree.ts`), and this one is unplaced by design (4.2, 4.7). The fact names its run as
 * `<record id>:<attempt>`; a fact from before that, or a run with no record, falls back to the
 * newest record.
 */
export function baseVerificationRecords(snapshot: CrSnapshot): readonly ActivityRecordRow[] {
  const records = snapshot.crActivityRecords.filter(
    (record) => record.activityType === BASE_VERIFICATION_ACTIVITY,
  );
  const runId = snapshot.baseVerification?.runId;
  const owner = runId === undefined ? undefined : runId.slice(0, runId.lastIndexOf(':'));
  const own = records.find((record) => record.id === owner);
  return own === undefined ? records : [...records.filter((record) => record !== own), own];
}

/** The record's delivery error — its report could not be committed or pushed — or null. */
export function baseVerificationDeliveryError(snapshot: CrSnapshot): string | null {
  return baseVerificationRecords(snapshot).at(-1)?.deliveryError ?? null;
}

// The second line a delivery error adds to the node and the row — never their state.
export function deliveryErrorLine(error: string | null | undefined): string | null {
  return error === null || error === undefined || error === ''
    ? null
    : `report not delivered: ${error}`;
}
