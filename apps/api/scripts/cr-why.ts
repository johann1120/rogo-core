// cr:why — why did this change request stop.
//
//   pnpm cr:why <cr-number|cr-id>
//
// One command for the question that took an hour on 2026-09-21
// (agent-submit-reliability-and-diagnosis 1g). Two `solution_architect` runs
// failed with `… before calling submit_design` — which says the model never
// called the tool. It called it 17 times in one run and 4 in the other, and
// every call was refused on the payload's shape. Every fact needed to say so
// was already stored; assembling them took about six steps across psql,
// `docker logs` and a 1.8 MB session file nothing linked to.
//
// Per activity, in run order: what it is, how it ended, the stop reason it
// recorded, how many times it tried to deliver and how many of those were
// refused, the last refusal on one line, what it spent, and where the harness
// kept its session file.
//
// The sibling of `pnpm cr:timing`, and deliberately not a flag on it: timing
// answers "where did the clock and the tokens go" across a whole run, this
// answers "what went wrong on this step". Both read the same
// `timingReport()` — one query pass, two views, so the two commands can never
// disagree about a count.
//
// Reads DATABASE_URL directly rather than booting the server's env validation,
// like the other standalone scripts (cr-timing, cr-capsule, repro-cr).

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { errorMessage } from '@rogo/api-schemas/primitives';

import type { TimingReport, TimingRow } from './cr-timing.js';
import { describeRejection, fmtTokens, resolveCrId, timingReport } from './cr-timing.js';

// Every status that is not `success`. A step can also be `pending` or
// `running` — on a CR that is still moving that is the answer, not a fault.
const ENDED_BADLY = new Set(['failed', 'cancelled', 'timed_out', 'error']);

/** Submits the activity made, preferring the executor's own count (1d). */
function attemptsOf(row: TimingRow): number {
  return row.submitAttempts ?? row.submits;
}

/** A detail line under an activity's row: a short label, then the fact. */
function label(name: string, value: string): string {
  return `    ${name.padEnd(9)} ${value}`;
}

/** A stop reason or a refusal is a paragraph; a line under a row is a line. */
function flatten(text: string): string {
  return text.replaceAll(/\s+/g, ' ').trim();
}

function howManyRejected(attempts: number, rejected: number): string {
  return rejected >= attempts ? 'all rejected' : `${String(rejected)} rejected`;
}

// The detail lines under one activity's row. Only what that activity actually
// has: a step that delivered first time prints its row and nothing else — the
// `sub` and `rej` columns have already said so — so the eye goes straight to
// the steps with something to explain.
function detailLines(row: TimingRow): string[] {
  const lines: string[] = [];
  if (row.errorMessage !== null && row.errorMessage !== '') {
    // First, and named `stop` rather than `error`: it is the ceiling the run
    // hit. The cause is the line under it.
    lines.push(label('stop', flatten(row.errorMessage)));
  }
  const attempts = attemptsOf(row);
  if (row.rejected > 0) {
    lines.push(label('submits', `${String(attempts)}, ${howManyRejected(attempts, row.rejected)}`));
  }
  if (row.rejection !== null) lines.push(label('rejected', describeRejection(row.rejection)));
  if (row.sessionPath !== null && row.sessionPath !== '') {
    lines.push(label('session', row.sessionPath));
  }
  return lines;
}

/** What stopped one activity: the cause when there is one, the ceiling if not. */
function causeOf(row: TimingRow): string {
  if (row.rejection === null) return flatten(row.errorMessage ?? 'no reason recorded');
  // Cause first, ceiling kept: `error_message` names the budget or the turn cap
  // the run hit, which is never why it hit it.
  return (
    `${String(attemptsOf(row))} submits, ${String(row.rejected)} rejected — ` +
    describeRejection(row.rejection)
  );
}

// The one-line answer, at the bottom where the eye lands. The first activity in
// run order that did not reach `success` is what stopped the CR; anything after
// it either never ran or ran on a gate cycle this one caused.
//
// When no activity failed, the CR's OWN status is the answer, and it is not
// always "still running": a `blocked` CR hit a retry or gate ceiling and is
// waiting for a person, with its last activity sitting at `in_progress`.
function verdictLines(report: TimingReport): string[] {
  const ran = report.rows.filter((r) => !r.seeded);
  const stopped = ran.find((r) => ENDED_BADLY.has(r.status));
  if (stopped !== undefined) {
    return ['', `WHY  ${stopped.activityType} [${stopped.status}] — ${causeOf(stopped)}`];
  }
  const open = ran.findLast((r) => r.status !== 'success');
  const where = open === undefined ? '' : ` — ${open.activityType} is ${open.status}`;
  return ['', `WHY  no activity failed; the CR is ${report.crStatus}${where}`];
}

/** The report, as a string, so a caller can print it beside something else. */
export function renderWhy(report: TimingReport): string {
  const header =
    'activity'.padEnd(30) +
    'phase'.padEnd(7) +
    'cycle'.padEnd(7) +
    'status'.padEnd(12) +
    'turns'.padStart(6) +
    'sub'.padStart(5) +
    'rej'.padStart(5) +
    '  ' +
    'tok_in'.padStart(8) +
    '  ' +
    'tok_out'.padStart(8);
  const rule = '─'.repeat(header.length);
  const body = report.rows.flatMap((r) => [
    (r.activityType + (r.seeded ? ' [seeded]' : '')).padEnd(30) +
      (r.phase === null ? '–' : String(r.phase)).padEnd(7) +
      String(r.cycle).padEnd(7) +
      r.status.padEnd(12) +
      String(r.turns).padStart(6) +
      String(attemptsOf(r)).padStart(5) +
      String(r.rejected).padStart(5) +
      '  ' +
      fmtTokens(r.tokensInput).padStart(8) +
      '  ' +
      fmtTokens(r.tokensOutput).padStart(8),
    // A seeded record was inherited from another CR's run — its stop reason and
    // its session file belong to that run, not this one.
    ...(r.seeded ? [] : detailLines(r)),
  ]);
  return [header, rule, ...body, rule, ...verdictLines(report)].join('\n').trimEnd();
}

// ── CLI ────────────────────────────────────────────────────────────────────

// Same argv guard as cr-timing: the module is importable (its spec renders a
// report without a database) and must not run the CLI when it is.
const invokedDirectly = process.argv[1]?.endsWith('cr-why.ts') === true;

if (invokedDirectly) {
  const target = process.argv[2];
  if (target === undefined || target === '') {
    console.error('usage: pnpm cr:why <cr-number|cr-id>');
    process.exit(2);
  }
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env['DATABASE_URL'] ?? '' }),
  });
  try {
    const crId = await resolveCrId(prisma, target);
    const report = await timingReport(prisma, crId);
    console.log(`CR-${String(report.crNumber)} ${report.title} [${report.crStatus}]`);
    console.log(renderWhy(report));
  } catch (error) {
    console.error(errorMessage(error));
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}
