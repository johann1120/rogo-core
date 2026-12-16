// The rules a work item must keep that span its fields
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 1).
//
// `workItemInputSchema` (@rogo/api-schemas) checks each field's shape and that
// the required text is written; the web runs it before it sends. What it
// cannot say — how many projects this kind names, whether this kind may have an
// Initiative, "Done when" or a proposed approach, the cancel reason — is checked here, from the
// kind's row in `kinds.ts`. Pure, and it returns every problem at once so the
// form can show them together.
//
// The checks against org data and code maps (the project exists, the area is
// in its repository's map) are the service's, not these.

import type { CancelReason, WorkItemProblem, WorkItemStatus } from '@rogo/api-schemas';

import type { KindRules } from './kinds.js';

// What the rules read. A parsed `WorkItemInput` is one; so is what
// `readRuleInput` salvages from a body the schema refused, so a 422 can carry
// the rule problems beside the shape problems.
export interface WorkItemRuleInput {
  status?: WorkItemStatus | undefined;
  cancelReason?: CancelReason | null | undefined;
  duplicateOfId?: string | null | undefined;
  initiativeId?: string | null | undefined;
  acceptanceCriteria?: string | null | undefined;
  guidance?: string | null | undefined;
  projectIds?: readonly string[] | undefined;
  functionalAreas?: readonly { repositoryId: string; functionalAreaId: string }[] | undefined;
}

export interface StatusRuleInput {
  status?: WorkItemStatus | undefined;
  cancelReason?: CancelReason | null | undefined;
  duplicateOfId?: string | null | undefined;
}

const REASON_WORDS: Record<CancelReason, string> = {
  wont_do: "Won't do",
  duplicate: 'Duplicate',
  cannot_reproduce: "Can't reproduce",
};

// The cancel rules alone: the status route checks these and nothing else.
// `selfId` is the work item's own id when it has one, so it cannot be named as
// its own duplicate.
export function validateStatus(
  input: StatusRuleInput,
  rules: KindRules,
  selfId?: string,
): WorkItemProblem[] {
  const problems: WorkItemProblem[] = [];
  const status = input.status ?? 'todo';
  const reason = input.cancelReason ?? null;
  const duplicateOf = input.duplicateOfId ?? null;
  if (status === 'canceled' && reason === null) {
    problems.push({ field: 'cancelReason', message: 'Say why it is canceled.' });
  }
  if (status !== 'canceled' && reason !== null) {
    problems.push({
      field: 'cancelReason',
      message: 'A reason is given only when it is canceled.',
    });
  }
  if (reason !== null && !rules.cancelReasons.includes(reason)) {
    // eslint-disable-next-line security/detect-object-injection -- `reason` is a CancelReason, the map's own keys
    const words = REASON_WORDS[reason];
    problems.push({
      field: 'cancelReason',
      message: `${words} is not a reason ${articled(rules.noun)} can be canceled for.`,
    });
  }
  if (reason === 'duplicate' && duplicateOf === null) {
    problems.push({ field: 'duplicateOfId', message: 'Say which work item it duplicates.' });
  }
  if (reason !== 'duplicate' && duplicateOf !== null) {
    problems.push({
      field: 'duplicateOfId',
      message: 'Only a duplicate names the work item it duplicates.',
    });
  }
  if (selfId !== undefined && duplicateOf === selfId) {
    problems.push({ field: 'duplicateOfId', message: 'A work item cannot duplicate itself.' });
  }
  return problems;
}

export function validateWorkItem(
  input: WorkItemRuleInput,
  rules: KindRules,
  selfId?: string,
): WorkItemProblem[] {
  const problems: WorkItemProblem[] = [];
  const noun = rules.noun;

  if (!rules.hasInitiative && (input.initiativeId ?? null) !== null) {
    problems.push({ field: 'initiativeId', message: 'Only an Epic has an Initiative.' });
  }
  if (!rules.hasAcceptanceCriteria && (input.acceptanceCriteria ?? '').trim() !== '') {
    problems.push({
      field: 'acceptanceCriteria',
      message: `${capitalised(articled(noun))} has no "Done when": its success measure is its test.`,
    });
  }
  if (!rules.hasGuidance && (input.guidance ?? '').trim() !== '') {
    problems.push({
      field: 'guidance',
      message: `${capitalised(articled(noun))} takes no proposed approach: the work items its change requests come from carry it.`,
    });
  }

  problems.push(
    ...projectProblems(input.projectIds ?? [], rules),
    ...areaProblems(input.functionalAreas ?? [], rules),
    ...validateStatus(input, rules, selfId),
  );
  return problems;
}

// How many projects this kind names, each once.
function projectProblems(projectIds: readonly string[], rules: KindRules): WorkItemProblem[] {
  const problems: WorkItemProblem[] = [];
  const noun = rules.noun;
  if (rules.projects === 'none' && projectIds.length > 0) {
    problems.push({
      field: 'projectIds',
      message: `${capitalised(articled(noun))} names no projects: they are rolled up from its Epics.`,
    });
  }
  if (rules.projects === 'exactly_one' && projectIds.length === 0) {
    problems.push({ field: 'projectIds', message: 'Pick the project.' });
  }
  if (rules.projects === 'exactly_one' && projectIds.length > 1) {
    problems.push({
      field: 'projectIds',
      message: `${capitalised(articled(noun))} names exactly one project.`,
    });
  }
  if (rules.projects === 'one_or_more' && projectIds.length === 0) {
    problems.push({ field: 'projectIds', message: 'Pick at least one project.' });
  }
  if (new Set(projectIds).size !== projectIds.length) {
    problems.push({ field: 'projectIds', message: 'A project is named twice.' });
  }
  return problems;
}

// Whether this kind names functional areas, each once.
function areaProblems(
  areas: readonly { repositoryId: string; functionalAreaId: string }[],
  rules: KindRules,
): WorkItemProblem[] {
  const problems: WorkItemProblem[] = [];
  if (!rules.hasFunctionalAreas && areas.length > 0) {
    problems.push({
      field: 'functionalAreas',
      message: `${capitalised(articled(rules.noun))} names no functional areas: they are rolled up from its Epics.`,
    });
  }
  const seen = new Set<string>();
  for (const [i, area] of areas.entries()) {
    const key = `${area.repositoryId}:${area.functionalAreaId}`;
    if (seen.has(key)) {
      problems.push({ field: `functionalAreas.${String(i)}`, message: 'Named twice.' });
    }
    seen.add(key);
  }
  return problems;
}

// What of the rule input a body the schema refused still says, field by field,
// so the 422 for a half-filled form lists the rule problems too. Anything of
// the wrong type is left out rather than guessed at.
export function readRuleInput(raw: unknown): WorkItemRuleInput {
  if (raw === null || typeof raw !== 'object') return {};
  const body = raw as Record<string, unknown>;
  const text = (key: string): string | null | undefined => {
    // eslint-disable-next-line security/detect-object-injection -- a fixed key from this function
    const value = body[key];
    return typeof value === 'string' || value === null ? value : undefined;
  };
  const input: WorkItemRuleInput = {};
  const status = text('status');
  if (status === 'todo' || status === 'in_progress' || status === 'done' || status === 'canceled')
    input.status = status;
  const reason = text('cancelReason');
  if (
    reason === null ||
    reason === 'wont_do' ||
    reason === 'duplicate' ||
    reason === 'cannot_reproduce'
  )
    input.cancelReason = reason;
  input.duplicateOfId = text('duplicateOfId');
  input.initiativeId = text('initiativeId');
  input.acceptanceCriteria = text('acceptanceCriteria');
  input.guidance = text('guidance');
  if (Array.isArray(body['projectIds'])) {
    input.projectIds = body['projectIds'].filter((id): id is string => typeof id === 'string');
  }
  if (Array.isArray(body['functionalAreas'])) {
    input.functionalAreas = body['functionalAreas'].filter(
      (area): area is { repositoryId: string; functionalAreaId: string } =>
        area !== null &&
        typeof area === 'object' &&
        typeof (area as Record<string, unknown>)['repositoryId'] === 'string' &&
        typeof (area as Record<string, unknown>)['functionalAreaId'] === 'string',
    );
  }
  return input;
}

function articled(noun: string): string {
  return /^[aeiou]/i.test(noun) ? `an ${noun}` : `a ${noun}`;
}

function capitalised(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
