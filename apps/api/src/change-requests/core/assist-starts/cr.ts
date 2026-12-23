// "Ask about this CR" as an Ask start (_plans/intake-reruns-and-ask-about-intake.md, 4.6): the
// `cr` entry of the Ask registry, and all that is left of the CR assistant (`CrAssistService`,
// `cr-assist/purpose.ts` and its route went into the framework). What it says of a change request:
//
//   customerOf      its repository's customer (`SubjectCustomers`); null: no such CR (NOT_FOUND)
//   subjectOf       "CR-12 <title>", the window's "Ask about CR-12", the prompt lines about the CR,
//                   the line for its mounted checkout, the opening
//   codeOf          its repository at its branch, the target branch the fallback (a draft not cut:
//                   the target branch alone) — only while the repository is the conversation's
//                   customer's (repositories can move between customers)
//   capRepositoryOf its repository, whose session settings cap the turns
//
// Read and joined under `cr.view`, as the CR assistant always was.

import type { AskStartKind, AskSubject } from '../../../agent-execution/core/assist/starts.js';
import type { WorkspaceNeed } from '../../../agent-execution/core/ports/ConversationWorkspaces.port.js';

// What the prompt names the change request by.
export interface CrAskSubject {
  readonly number: number;
  readonly title: string;
}

// What the workspace reads of the CR: its repository and its branches.
export interface CrAskCode {
  readonly repositoryId: string;
  // Null for a draft not yet cut: it reads its target branch.
  readonly featureBranchName: string | null;
  readonly targetBranch: string;
}

export interface CrAskStartDeps {
  // The CR's customer (its repository's); null when there is no such CR.
  customerOf: (changeRequestId: string) => Promise<string | null>;
  subjectOf: (changeRequestId: string) => Promise<CrAskSubject | null>;
  // The CR's repository and branches; null when there is no such CR.
  crOf: (changeRequestId: string) => Promise<CrAskCode | null>;
  // A repository's customer now (the conversation's is fixed at open).
  customerOfRepository: (repositoryId: string) => Promise<string | null>;
  // The CR's live worktree on this stack, when it has one: the developer's work as it is now,
  // uncommitted changes included. Null when the CR has none (a draft, a finished CR).
  worktreeOf?: (changeRequestId: string) => Promise<string | null>;
}

// The window's and the dialog's title.
export function crAskTitle(number: number): string {
  return `Ask about CR-${String(number)}`;
}

// The kind's own lines: what the CR is, and how to read about it.
export function crPromptLines(subject: CrAskSubject, changeRequestId: string): string {
  return [
    `You help a person act on CR-${String(subject.number)} ("${subject.title}", id ${changeRequestId}), on its page in Rogo.`,
    'You read it, its runs and its work items through the Rogo tools you are given, and say what you found and where.',
  ].join('\n');
}

// Only with its code mounted (_plans/chats-read-code.md 2.2): with none the prompt is as before.
export const CR_CODE_LINE =
  'The folders below name the code actually mounted: the change request’s live worktree when it exists, else its committed feature branch (or the stated fallback), its target branch, and the customer’s repositories at their default branches and their live worktrees. Live worktrees include uncommitted work and can change between reads; they are not snapshots. Search them with Grep and Glob; `cr_documents` with `path` already reads one file by its path.';

export function crAskSubjectOf(subject: CrAskSubject, changeRequestId: string): AskSubject {
  return {
    name: `CR-${String(subject.number)} ${subject.title}`,
    title: crAskTitle(subject.number),
    promptLines: crPromptLines(subject, changeRequestId),
    codeLine: CR_CODE_LINE,
    intro: [
      `Start /cr why now for CR-${String(subject.number)} using cr_why with changeRequestId ${changeRequestId}.`,
      'Give the person the diagnosis immediately. Use only reads. If the CR is progressing normally or completed, briefly report that instead of assuming a failure. Take no action.',
    ].join(' '),
    // The CR and its number name the window without a read.
    ref: { changeRequestId, changeRequestNumber: subject.number },
  };
}

export function crAskStart(deps: CrAskStartDeps): AskStartKind {
  return {
    kind: 'cr',
    hasSubject: true,
    subjectArg: 'changeRequestId',
    type: 'change_request',
    read: 'cr.view',
    customerOf: (start) =>
      start.subjectId === undefined ? Promise.resolve(null) : deps.customerOf(start.subjectId),
    subjectOf: async (changeRequestId) => {
      if (changeRequestId === undefined) return null;
      const subject = await deps.subjectOf(changeRequestId);
      return subject === null ? null : crAskSubjectOf(subject, changeRequestId);
    },
    codeOf: async (changeRequestId, customerId): Promise<WorkspaceNeed[]> => {
      const cr = changeRequestId === undefined ? null : await deps.crOf(changeRequestId);
      if (cr === null) return [];
      if ((await deps.customerOfRepository(cr.repositoryId)) !== customerId) return [];
      const worktree =
        changeRequestId === undefined ? null : ((await deps.worktreeOf?.(changeRequestId)) ?? null);
      // Separate checkout identities keep the target beside a committed feature branch, and
      // leave the ordinary identity available for the customer's default branch.
      const needs: WorkspaceNeed[] = [];
      if (worktree !== null) {
        needs.push({
          kind: 'folder',
          repositoryId: cr.repositoryId,
          name: 'CR worktree',
          path: worktree,
        });
      } else if (cr.featureBranchName !== null) {
        needs.push({
          repositoryId: cr.repositoryId,
          checkoutKey: 'feature',
          branch: cr.featureBranchName,
          fallbackBranch: cr.targetBranch,
        });
      }
      needs.push({
        repositoryId: cr.repositoryId,
        checkoutKey: 'target',
        branch: cr.targetBranch,
      });
      return needs;
    },
    capRepositoryOf: async (changeRequestId) => {
      const cr = changeRequestId === undefined ? null : await deps.crOf(changeRequestId);
      return cr?.repositoryId ?? null;
    },
    runIdsOf: (changeRequestId) => (changeRequestId === undefined ? {} : { changeRequestId }),
  };
}
