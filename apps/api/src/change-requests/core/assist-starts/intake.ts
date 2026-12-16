// "Ask about this intake" as an Ask start (_plans/intake-reruns-and-ask-about-intake.md, 6.1): the
// `intake` entry of the Ask registry. What it says of an intake:
//
//   customerOf  the work item's customer (the intake's); null: no such intake (NOT_FOUND)
//   subjectOf   "B-20 intake 1", the window's "Ask about B-20 intake 1", the prompt lines (its work
//               item, where it stands, its verdict, and that the shape is the person's call — the
//               analyst's verdict only suggests it), the opening (read it with explain_intake, wait)
//   codeOf      its repositories at their default branch, each only while it is the conversation's
//               customer's (repositories can move between customers)
//
// Read and joined under `work.view`: an intake is the work item's. Intake itself is fenced
// (`cr-intake-not-imported`): its facts come in through `deps`, from the composition root.

import type { AskStartKind, AskSubject } from '../../../agent-execution/core/assist/starts.js';
import type { WorkspaceNeed } from '../../../agent-execution/core/ports/ConversationWorkspaces.port.js';

// What the start reads of an intake (`cr-intake/ask-facts.ts` implements it).
export interface IntakeAskSubject {
  readonly customerId: string;
  readonly workItemId: string;
  readonly workItemRef: string;
  readonly number: number;
  readonly status: string;
  readonly verdict: string | null;
  readonly ownerShape?: 'one' | 'epic';
  readonly repositoryIds: readonly string[];
}

export interface IntakeAskStartDeps {
  // The intake; null when there is no such intake.
  intakeOf: (intakeId: string) => Promise<IntakeAskSubject | null>;
  // A repository's customer now (the conversation's is fixed at open).
  customerOfRepository: (repositoryId: string) => Promise<string | null>;
}

// "B-20 intake 1".
export function intakeAskName(subject: Pick<IntakeAskSubject, 'workItemRef' | 'number'>): string {
  return `${subject.workItemRef} intake ${String(subject.number)}`;
}

export function intakeAskTitle(subject: Pick<IntakeAskSubject, 'workItemRef' | 'number'>): string {
  return `Ask about ${intakeAskName(subject)}`;
}

const VERDICT_WORDS = new Map<string, string>([
  ['proceed', 'one change request'],
  ['needs_epic', 'an Epic'],
]);

function shapeLine(subject: IntakeAskSubject): string {
  const shape = subject.ownerShape === 'one' ? 'one change request' : 'an Epic';
  const decided =
    subject.ownerShape === undefined
      ? 'The person has not decided it yet.'
      : `The person decided: ${shape}.`;
  return [
    'Whether it becomes one change request or an Epic is the person’s call: the analyst’s verdict only suggests a shape, and a shape the person decided binds the analyst.',
    decided,
    'When they want it settled, offer intake_decide_shape; "Go on as an Epic" (intake_continue_as_epic) makes the work item an Epic.',
  ].join(' ');
}

// The kind's own lines: what the intake is, where it stood when the Ask opened, and whose the shape is.
export function intakePromptLines(subject: IntakeAskSubject, intakeId: string): string {
  const verdict =
    subject.verdict === null
      ? 'no verdict yet'
      : `the analyst suggests ${VERDICT_WORDS.get(subject.verdict) ?? subject.verdict} (verdict ${subject.verdict})`;
  return [
    `You help a person act on ${intakeAskName(subject)} (intake id ${intakeId}), the intake of work item ${subject.workItemRef} (id ${subject.workItemId}), on its page in Rogo.`,
    `When the person opened you it was ${subject.status}, ${verdict}; read it again before you say where it stands.`,
    'You read it, its proposal, its runs and its work item through the Rogo tools you are given, and say what you found and where.',
    shapeLine(subject),
  ].join('\n');
}

// Only with its code mounted.
export const INTAKE_CODE_LINE =
  'The read-only checkouts below are the intake’s repositories at their default branch as committed in Rogo’s clone, for searching across their files with Grep and Glob; the intake itself reads them at the commits it pinned.';

export function intakeAskSubjectOf(subject: IntakeAskSubject, intakeId: string): AskSubject {
  return {
    name: intakeAskName(subject),
    title: intakeAskTitle(subject),
    promptLines: intakePromptLines(subject, intakeId),
    codeLine: INTAKE_CODE_LINE,
    intro: `The person opened you on ${intakeAskName(subject)}. Read it with explain_intake, then wait: they ask.`,
    // The work item and the intake's number name the window without a read.
    ref: {
      workItemId: subject.workItemId,
      workItemRef: subject.workItemRef,
      intakeNumber: subject.number,
    },
  };
}

export function intakeAskStart(deps: IntakeAskStartDeps): AskStartKind {
  return {
    kind: 'intake',
    hasSubject: true,
    subjectArg: 'intakeId',
    type: 'intake',
    read: 'work.view',
    customerOf: async (start) => {
      if (start.subjectId === undefined) return null;
      const subject = await deps.intakeOf(start.subjectId);
      return subject?.customerId ?? null;
    },
    subjectOf: async (intakeId) => {
      if (intakeId === undefined) return null;
      const subject = await deps.intakeOf(intakeId);
      return subject === null ? null : intakeAskSubjectOf(subject, intakeId);
    },
    codeOf: async (intakeId, customerId): Promise<WorkspaceNeed[]> => {
      const subject = intakeId === undefined ? null : await deps.intakeOf(intakeId);
      if (subject === null) return [];
      const needs: WorkspaceNeed[] = [];
      for (const repositoryId of subject.repositoryIds) {
        if ((await deps.customerOfRepository(repositoryId)) === customerId) {
          needs.push({ repositoryId });
        }
      }
      return needs;
    },
    runIdsOf: (intakeId) => (intakeId === undefined ? {} : { intakeId }),
  };
}
