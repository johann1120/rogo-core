// What a delivery's record keeps of its checks, and what its reviewer is shown of them
// (design-levels-adoption 1.2; plan-review-on-the-shared-doer-reviewer-base 4.1): the reviewer
// reads the result the doer's gate computed with the registered function, never a second
// derivation of its own.
//
// The record keeps EVERY check its level declares, in full — every item each looked at, clear ones
// included, and its typed findings — blocking checks as well as advisory ones, and the two the
// engine runs for every contract (`obligation-ledger`, `claims`; `structured-contract/
// obligations.ts`, `outputOf`). So "nothing recorded" never stands in for "clear": a check with no
// saved result reads `not_checked` (`savedCheckIn`, the reader's legacy rule). The results live
// under the record's `checks` part, written by the record's one writer (`delivery.ts`), never the
// model, and are read here only through the contract reader (`readDoerDelivery(…).checks`,
// `savedCheckOf`), in either layout — never picked out of the record by key.
//
// What a reviewer's brief shows of them (`renderRecordedChecks`): per check its producer's level
// declares, what it did not find clear — or "not checked" where the delivery saved no result for
// it. A check whose every item is clear adds nothing, so a delivery whose checks all passed reads
// as one with nothing to say.
//
// Pure: no I/O, no clock.

import type { SavedCheck } from '@rogo/api-schemas';
import { readDoerDelivery, savedCheckOf } from '@rogo/api-schemas';

import type { CheckCompletionPolicy, CheckItem, CheckMode, CheckResult } from './check.js';

export interface RecordedCheck {
  readonly applicability?: CheckResult<unknown>['applicability'];
  readonly waiver?: import('@rogo/api-schemas').CrCheckWaiver;
  readonly waiverBinding?: import('@rogo/api-schemas').CrSubmissionBinding;
  readonly originalItems?: readonly CheckItem[];
  readonly checkId: string;
  readonly describe: string;
  readonly mode: CheckMode;
  // The codes of what it found, in its order.
  readonly codes: readonly string[];
  // Every item it looked at, in its order — clear ones included.
  readonly items: readonly CheckItem[];
  // Its typed findings, as the gate's step computed them.
  readonly findings: readonly unknown[];
}

/**
 * A recorded check as stored and as the delivery reader gives it (`readDoerDelivery(…).checks`): a
 * record saved before full results were kept has no `findings`.
 */
export interface StoredRecordedCheck {
  readonly applicability?: CheckResult<unknown>['applicability'];
  readonly waiver?: import('@rogo/api-schemas').CrCheckWaiver | undefined;
  readonly waiverBinding?: import('@rogo/api-schemas').CrSubmissionBinding | undefined;
  readonly originalItems?: readonly StoredCheckItem[] | undefined;
  readonly checkId: string;
  readonly describe: string;
  readonly mode: CheckMode;
  readonly codes: readonly string[];
  readonly items: readonly StoredCheckItem[];
  readonly findings?: readonly unknown[] | undefined;
}

/** An item a stored check looked at (`CheckItem`), as the reader gives it. */
export type StoredCheckItem = Omit<CheckItem, 'codes'> & {
  readonly codes?: readonly string[] | undefined;
};

/** A check as its level declares it — what a reviewer is told was checked, or not. */
export interface DeclaredCheck {
  readonly completion?: CheckCompletionPolicy;
  readonly id: string;
  readonly describe: string;
  readonly mode: CheckMode;
}

/**
 * The results a delivery's record keeps: every result of a registered check, in full, with its own
 * description. `checkOf` names the registered check of a result.
 */
export function recordedChecksOf(
  results: readonly CheckResult<unknown>[],
  checkOf: (checkId: string) => Pick<DeclaredCheck, 'describe' | 'mode'> | undefined,
  codeOf: (finding: unknown) => string,
): RecordedCheck[] {
  return results.flatMap((result) => {
    const check = checkOf(result.checkId);
    if (check === undefined) return [];
    return [
      {
        checkId: result.checkId,
        ...(result.applicability === undefined ? {} : { applicability: result.applicability }),
        describe: check.describe,
        mode: check.mode,
        codes: [...new Set(result.findings.map((finding) => codeOf(finding)))],
        items: [...result.items],
        findings: [...result.findings],
        ...(result.waiver !== undefined && { waiver: result.waiver }),
        ...(result.waiverBinding !== undefined && { waiverBinding: result.waiverBinding }),
        ...(result.originalItems !== undefined && { originalItems: result.originalItems }),
      },
    ];
  });
}

/** Whether a recorded check found something or left an item it looked at unclear. */
export function foundSomething(check: StoredRecordedCheck): boolean {
  return check.codes.length > 0 || check.items.some((item) => item.outcome !== 'clear');
}

/**
 * The recorded checks a doer's output carries, in either layout, through the delivery reader
 * (`readDoerDelivery(…).checks`); `[]` for an output with none, or none it can read.
 */
export function recordedChecksIn(output: unknown): StoredRecordedCheck[] {
  return [...readDoerDelivery(output, { side: 'doer' }).checks];
}

/**
 * One check's saved result on a doer's output, in either layout, through the delivery reader:
 * `saved` with its full result, or `not_checked` with why (a legacy record — none saved, or saved
 * without its findings).
 */
export function savedCheckIn(output: unknown, checkId: string): SavedCheck {
  return savedCheckOf(readDoerDelivery(output, { side: 'doer' }), checkId);
}

/**
 * The reviewer's section on its producer's checks — what the doer's gate found, so the reviewer
 * judges with it instead of re-deriving it: per check the producer's level declares (`declared`,
 * in its order), the items it did not find clear, or "not checked" where the delivery saved no
 * result for it. Null when there is nothing to say.
 */
export function renderRecordedChecks(
  recorded: readonly StoredRecordedCheck[],
  declared: readonly DeclaredCheck[],
): string | null {
  const byId = new Map(recorded.map((check) => [check.checkId, check]));
  const lines: string[] = [];
  let unsaved = false;
  for (const check of declared) {
    const saved = byId.get(check.id);
    if (saved === undefined) {
      unsaved = true;
      lines.push(
        `- \`${check.id}\` (${check.mode}): ${check.describe} — not checked: the delivery saved no result for it`,
      );
    } else {
      lines.push(...savedLines(saved));
    }
  }
  const declaredIds = new Set(declared.map((check) => check.id));
  for (const check of recorded) {
    if (!declaredIds.has(check.checkId)) lines.push(...savedLines(check));
  }
  if (lines.length === 0) return null;
  return [
    '## Checked at the submit',
    '',
    "These checks ran on the delivery at its submit, with the same function its gate uses. Their result is below — judge with it; do not re-derive it. An advisory check's finding did not refuse the submit: weigh it.",
    ...(unsaved
      ? [
          '',
          'A check marked "not checked" has no saved result on this delivery: what it would find is not known. Never read it as clear.',
        ]
      : []),
    '',
    ...lines,
  ].join('\n');
}

// A saved check's lines: what it found and the items it did not find clear; none when it found
// nothing.
function savedLines(check: StoredRecordedCheck): string[] {
  if (!foundSomething(check)) return [];
  const codes = check.codes.length === 0 ? '' : ` — found: ${check.codes.join(', ')}`;
  const lines = [`- \`${check.checkId}\` (${check.mode}): ${check.describe}${codes}`];
  if (check.waiver !== undefined)
    lines.push(`  - Waived by ${check.waiver.by}: ${check.waiver.reason}`);
  for (const item of check.items) {
    if (item.outcome === 'clear') continue;
    const why = item.codes === undefined ? '' : ` (${item.codes.join(', ')})`;
    lines.push(`  - ${item.kind} \`${item.id}\`: ${item.outcome.replace('_', ' ')}${why}`);
  }
  return lines;
}

/**
 * A reviewer brief's sections with its producer's checks after them (`renderRecordedChecks`, over
 * the checks its producer's level declares): the sections as they are when the producer's checks
 * have nothing to say, or there is no producer delivery. Null when there is nothing at all.
 */
export function withProducerChecks(
  sections: readonly (string | null)[],
  producerOutput: unknown,
  declared: readonly DeclaredCheck[],
): string | null {
  const checks =
    producerOutput === null || typeof producerOutput !== 'object'
      ? null
      : renderRecordedChecks(readDoerDelivery(producerOutput, { side: 'doer' }).checks, declared);
  const all = [...sections, checks].filter((section): section is string => section !== null);
  return all.length === 0 ? null : all.join('\n\n');
}
