// The decision report (_plans/jev/jev-pilots-implementation.md 3.4): per answering model and
// version, question version, question and label source, how a purpose's answers matched their
// labels, and the act threshold the labels would support — fitted on the older, checked on the
// newer — or "not enough labels". The numbers are `core/decide/report.ts`'s. Run where the api runs
// — normally the api container, through the root script:
//
//   pnpm decide:report park_triage
//   pnpm decide:report -- park_triage --since 2026-10-01
//   pnpm decide:report -- gate_comment_addressed --side no   (a Noul's threshold on P(no): the
//                                                            ledger's "still open", 7.3)
//
// Rows that did not answer, and `decide:try`'s sample rows, are left out and counted. A threshold
// it suggests acts on nothing: setting one is an edit to `purposes.ts`, reviewed.

import { parseArgs } from 'node:util';
import { errorMessage } from '@rogo/api-schemas/primitives';

import { getDecisionLog } from '../src/change-requests/core/decide/ports/DecisionLog.port.js';
import {
  type DecidePurposeName,
  isDecidePurposeName,
} from '../src/change-requests/core/decide/purposes.js';
import { buildReport, formatReport } from '../src/change-requests/core/decide/report.js';

const USAGE =
  'usage: pnpm decide:report -- <purpose> [--since <date>] [--target <precision>] [--side yes|no]';

export class UsageError extends Error {
  constructor(message: string) {
    super(`${message}\n${USAGE}`);
    this.name = 'UsageError';
  }
}

export interface DecideReportArgs {
  readonly purpose: DecidePurposeName;
  readonly since: Date | null;
  // The precision a threshold's Wilson bound must clear; 0.95 unless said (Notes, "Open").
  readonly target: number;
  // A Noul's side a threshold acts on; P(yes) unless said.
  readonly side?: 'yes' | 'no';
}

export function parseDecideReportArgs(argv: readonly string[]): DecideReportArgs {
  const args = argv[0] === '--' ? argv.slice(1) : [...argv];
  let values: {
    since?: string | undefined;
    target?: string | undefined;
    side?: string | undefined;
  };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args,
      options: { since: { type: 'string' }, target: { type: 'string' }, side: { type: 'string' } },
      allowPositionals: true,
      strict: true,
    }));
  } catch (error) {
    throw new UsageError(errorMessage(error));
  }
  const [purpose, ...rest] = positionals;
  if (purpose === undefined || !isDecidePurposeName(purpose)) {
    throw new UsageError(
      'name a purpose: park_triage, gate_comment_addressed, tool_call_guard or provider_error_text.',
    );
  }
  if (rest.length > 0) throw new UsageError(`unexpected: ${rest.join(' ')}`);
  const since = values.since === undefined ? null : new Date(values.since);
  if (since !== null && Number.isNaN(since.getTime())) {
    throw new UsageError(`--since is not a date: ${values.since ?? ''}`);
  }
  const target = values.target === undefined ? 0.95 : Number(values.target);
  if (!(target > 0 && target < 1)) throw new UsageError('--target is a precision between 0 and 1.');
  const { side } = values;
  if (side !== undefined && side !== 'yes' && side !== 'no') {
    throw new UsageError('--side is yes or no.');
  }
  return { purpose, since, target, ...(side !== undefined && { side }) };
}

export async function printReport(
  args: DecideReportArgs,
  print: (line: string) => void,
): Promise<void> {
  const rows = await getDecisionLog().forReport(
    args.purpose,
    args.since === null ? {} : { since: args.since },
  );
  const options = { target: args.target, ...(args.side !== undefined && { side: args.side }) };
  for (const line of formatReport(buildReport(args.purpose, rows, options))) {
    print(line);
  }
}

const invokedDirectly = process.argv[1]?.endsWith('decide-report.ts') === true;

if (invokedDirectly) {
  let args: DecideReportArgs;
  try {
    args = parseDecideReportArgs(process.argv.slice(2));
  } catch (error) {
    console.error(errorMessage(error));
    process.exit(2);
  }
  const { wireSharedPorts } = await import('../src/infrastructure/wiring.js');
  const handles = await wireSharedPorts();
  try {
    await printReport(args, (line) => {
      console.log(line);
    });
  } catch (error) {
    console.error(errorMessage(error));
    process.exitCode = 1;
  } finally {
    await handles.stopEventDelivery();
    await handles.database.close();
    handles.redisClient.disconnect();
    await handles.temporalConnection.close();
    await handles.sessionToolHost.close();
  }
}
