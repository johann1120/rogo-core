// What a base fact does to the change request (_plans/base-verification-runs-the-developer-gate-
// checks.md 2.2, 2.6): a red base parks it until the target branch is fixed and it is restarted
// (`base_red`, Restart only); a base that could not be checked parks it for Resume, which runs the
// checks again (`base_unavailable`). A pass, a fact for another base or from other checks, or none
// asks for nothing. The park's message is built here from the stored fact, once, so the workflow
// keeps no copy of the fact and the CR page, `explain_cr` and the logs read the same words.
//
// Pure — no I/O, no Node APIs: the workflow bundle imports it for the one message it builds itself
// (a run whose failure could not even be recorded, `unavailableBasePark`).

import type { CrViewBaseVerification } from '@rogo/api-schemas';

export type BaseParkReason = 'base_red' | 'base_unavailable';

export interface BasePark {
  reason: BaseParkReason;
  // What the park says: for red each failing command and the tests it names, then what to do; for
  // unavailable the recorded reason, then Resume.
  message: string;
  // The `base_verification` record whose run recorded the fact (`<record id>:<attempt>` on the
  // fact), the park's source; null when the fact names none.
  recordId: string | null;
}

// How many failing tests one command lists in the message, and how much of its output stands in
// when it names none.
const TESTS_SHOWN = 50;
const OUTPUT_SHOWN = 1500;

/**
 * The park a base fact asks for, or null when it asks for none: only a fact for the change
 * request's current base — and, for red, one judged by today's checks (`checksKey`) — parks it.
 */
export function baseParkOf(
  fact: CrViewBaseVerification | null | undefined,
  cr: { baseSha?: string | null; targetBranch: string },
  checksKey: string,
): BasePark | null {
  if (fact === null || fact === undefined) return null;
  if (fact.baseSha !== (cr.baseSha ?? null)) return null;
  const recordId = recordIdOf(fact.runId);
  if (fact.outcome === 'red' && fact.checksKey === checksKey)
    return { reason: 'base_red', message: redMessage(fact, cr.targetBranch), recordId };
  if (fact.outcome === 'unavailable')
    return {
      reason: 'base_unavailable',
      message: unavailableMessage(fact.reason ?? 'the base checks gave no result'),
      recordId,
    };
  return null;
}

/** The park for a base run whose own failure could not even be recorded: unavailable, with why. */
export function unavailableBasePark(reason: string): BasePark {
  return { reason: 'base_unavailable', message: unavailableMessage(reason), recordId: null };
}

function redMessage(fact: CrViewBaseVerification, targetBranch: string): string {
  const sha = fact.baseSha.slice(0, 12);
  const checks = fact.red.map((check) => {
    const tests = check.failingTests ?? [];
    const named =
      tests.length > 0
        ? tests.slice(0, TESTS_SHOWN).map((test) => `- ${test}`)
        : ['```', check.output.slice(-OUTPUT_SHOWN), '```'];
    return [`The base \`${sha}\` fails \`${check.command}\`:`, ...named].join('\n');
  });
  // The opening "The base `" and the two closing sentences below are what the CR page reads a base
  // park by (web `ProblemBanner.tsx` `isBaseParkReason`): change them there too.
  return [
    ...checks,
    ...(fact.reason === null ? [] : [`Besides, it could not judge every check: ${fact.reason}`]),
    `Fix this on \`${targetBranch}\`, then restart this change request.`,
  ].join('\n\n');
}

function unavailableMessage(reason: string): string {
  return `${reason}\n\nResume to run the base checks again.`;
}

// The record id of a fact's run (`<record id>:<attempt>`, the handler's), or null when it names
// none — no run, or a run outside a record (a bare id).
function recordIdOf(runId: string | undefined): string | null {
  if (runId === undefined) return null;
  const at = runId.lastIndexOf(':');
  return at <= 0 ? null : runId.slice(0, at);
}
