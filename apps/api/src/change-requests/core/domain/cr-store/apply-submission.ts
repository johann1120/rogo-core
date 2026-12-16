import type { CrSubmissionBinding, CrSubmissionChecks } from '@rogo/api-schemas';
import type { CrChange } from './changes.js';
import { CrChangeRefusedError, type CrDocument } from './document.js';

type Change<K extends CrChange['kind']> = Extract<CrChange, { kind: K }>;

export function sameSubmission(left: CrSubmissionBinding, right: CrSubmissionBinding): boolean {
  return (
    left.recordId === right.recordId &&
    left.attemptNumber === right.attemptNumber &&
    left.contractId === right.contractId &&
    left.candidateDigest === right.candidateDigest &&
    left.factsDigest === right.factsDigest
  );
}
function replace(doc: CrDocument, next: CrSubmissionChecks): CrDocument {
  const all = doc.view.submissionChecks ?? [];
  return {
    ...doc,
    view: {
      ...doc.view,
      submissionChecks: [...all.filter((entry) => entry.recordId !== next.recordId), next],
    },
  };
}
function current(
  doc: CrDocument,
  change: Change<'checkWaiverGranted' | 'checkWaiversConsumed'>,
): CrSubmissionChecks {
  const found = doc.view.submissionChecks?.find(
    (entry) => entry.recordId === change.binding.recordId,
  );
  if (found === undefined || !sameSubmission(found, change.binding))
    throw new CrChangeRefusedError(
      change.kind,
      'The submission, its facts or its attempt changed.',
    );
  return found;
}

function submissionObserved(doc: CrDocument, change: Change<'submissionObserved'>): CrDocument {
  const prior = doc.view.submissionChecks?.find(
    (entry) => entry.recordId === change.binding.recordId,
  );
  return replace(doc, {
    ...change.binding,
    accepted: false,
    checkIds: [...new Set(change.checkIds)],
    observedAt: change.at,
    waivers: prior !== undefined && sameSubmission(prior, change.binding) ? prior.waivers : [],
  });
}
function checkWaiverGranted(doc: CrDocument, change: Change<'checkWaiverGranted'>): CrDocument {
  const found = current(doc, change);
  if (!found.checkIds.includes(change.waiver.checkId))
    throw new CrChangeRefusedError(change.kind, 'This check did not flag the submission.');
  if (found.waivers.some((waiver) => waiver.checkId === change.waiver.checkId))
    throw new CrChangeRefusedError(
      change.kind,
      'This check already has a waiver for this submission.',
    );
  if (
    change.waiver.consumedAt !== null ||
    !doc.view.evidence?.some((entry) => entry.id === change.waiver.evidenceId)
  )
    throw new CrChangeRefusedError(change.kind, 'The waiver needs its unconsumed, saved evidence.');
  return replace(doc, { ...found, waivers: [...found.waivers, change.waiver] });
}
function checkWaiversConsumed(doc: CrDocument, change: Change<'checkWaiversConsumed'>): CrDocument {
  const found = current(doc, change);
  const ids = new Set(change.waiverIds);
  if (
    ids.size !== change.waiverIds.length ||
    change.waiverIds.some(
      (id) => !found.waivers.some((waiver) => waiver.id === id && waiver.consumedAt === null),
    )
  )
    throw new CrChangeRefusedError(
      change.kind,
      'A waiver was already consumed or is not on this submission.',
    );
  return replace(doc, {
    ...found,
    accepted: change.accepted,
    waivers: found.waivers.map((waiver) =>
      ids.has(waiver.id) ? { ...waiver, consumedAt: change.at } : waiver,
    ),
  });
}

export const SUBMISSION_RULES = { submissionObserved, checkWaiverGranted, checkWaiversConsumed };
