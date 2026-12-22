import { describe, expect, it } from 'vitest';
import { readableCompletionReason, reasonForPeople } from './completion-reason-text.js';

// Prod nexus-pipeline CR-6's park reason, as the workflow recorded it.
const CR6 =
  'plan.step:S5@cb01bb2e-19d8-4409-9745-af629d782722: Hand-off for a person: local stack not running, so readiness was not read; model-admin answers but its versions carry no locale, so per-language TRAINED coverage is unconfirmed. Steps recorded in _docs/classifier-models-usage.md. (person_correction); source plan S5, revision 1d9e4a27-5439-4285-84ab-d5366f1ce2ca Resolve this condition through its owning flow, then redo the affected work.';

describe('readableCompletionReason', () => {
  it('names the condition, keeps the note whole and says what a person does (prod CR-6)', () => {
    expect(readableCompletionReason(CR6)).toBe(
      'Plan step S5 — Hand-off for a person: local stack not running, so readiness was not read; model-admin answers but its versions carry no locale, so per-language TRAINED coverage is unconfirmed. Steps recorded in _docs/classifier-models-usage.md.\n' +
        'The agent cannot settle this itself. Settle it, then redo the step that owns it, saying what you decided.',
    );
  });

  it('reads several entries, one line each, and each route’s next step once', () => {
    const reason = [
      'plan.step:S2@r1: tests not written (scoped_revise) Revise only the authorized work.',
      'verification.command:0@fp: install failed (environment_recovery) Repair the environment or finish diagnosis, then resume this step.',
      'plan.step:S3@r1: blocked (scoped_revise); source plan S3, revision r9 Revise only the authorized work.',
    ].join('; ');
    expect(readableCompletionReason(reason)?.split('\n')).toEqual([
      'Plan step S2 — tests not written',
      'Check 1 — install failed',
      'Plan step S3 — blocked',
      'Redo the step to finish it.',
      'Fix the environment, then resume this step.',
    ]);
  });

  it('says what to do about a check the base fails too, and about missing attribution evidence', () => {
    const red =
      'verification.command:0@rec-1: verification.baseline_failed: npm run check also fails on the base d734e29abcde: src/a.test.ts > a > fails. Fix the target branch, then update the base of this change request. (environment_recovery); source verification npm run check, revision fp Repair the environment or finish diagnosis, then resume this step.';
    expect(readableCompletionReason(red)?.split('\n')).toEqual([
      'Check 1 — verification.baseline_failed: npm run check also fails on the base d734e29abcde: src/a.test.ts > a > fails. Fix the target branch, then update the base of this change request.',
      'The target branch fails this check itself. Fix it there, update the base of this change request, then resume this step.',
    ]);
    const unknown =
      'verification.command:0@rec-1: verification.attribution_unknown: npm run check failed; attribution is not proved: the base could not be checked: the disk is full (environment_recovery); source verification npm run check, revision fp Repair the environment or finish diagnosis, then resume this step.';
    expect(readableCompletionReason(unknown)?.split('\n')).toEqual([
      'Check 1 — verification.attribution_unknown: npm run check failed; attribution is not proved: the base could not be checked: the disk is full',
      'Rogo could not tell whose failure this is; the note says which evidence is missing. Read the check’s output, then resume this step to run it again, or redo the step that owns the fix.',
    ]);
    const both = `${red}; verification.command:1@rec-1: the install failed (environment_recovery) Repair the environment or finish diagnosis, then resume this step.`;
    expect(readableCompletionReason(both)?.split('\n').slice(2)).toEqual([
      'The target branch fails this check itself. Fix it there, update the base of this change request, then resume this step.',
      'Fix the environment, then resume this step.',
    ]);
  });

  it('reads a condition with no id', () => {
    expect(
      readableCompletionReason(
        'plan.source@r1: The referenced phase explicitly owes no steps (person_correction) Resolve this condition through its owning flow, then redo the affected work.',
      )?.split('\n')[0],
    ).toBe('The plan — The referenced phase explicitly owes no steps');
  });

  it('leaves any other reason alone', () => {
    expect(readableCompletionReason('post-run: push failed')).toBeNull();
    expect(readableCompletionReason(`${CR6} and more`)).toBeNull();
    expect(reasonForPeople('post-run: push failed')).toBe('post-run: push failed');
    expect(reasonForPeople(null)).toBeNull();
  });
});
