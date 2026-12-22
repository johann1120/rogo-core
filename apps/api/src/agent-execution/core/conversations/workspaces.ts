// The workspace the base mounts for a conversation (_plans/chats-read-code.md, 1.4;
// `_rogo/architecture/conversations.md`, Constraint 9):
//
//   needs     the purpose's `workspace(conv)` — repositories and branches; a purpose without it,
//             or with none, mounts nothing and the checkouts are never touched
//   pins      every need pinned at each mount (`pinBranch`), so a re-opened chat reads the code as
//             it is then; a branch not there falls back, and the prompt says so
//   prepare   the pins checked out read-only under the conversation's id; a folder already at its
//             pinned sha is left in place by the engine
//   release   by the conversation's id; the sweep releases the ids of this stack's own closed rows
//             only — never by walking the checkouts' folder (`environments.md` "Ownership")
//
// The engine (`WorkspaceCheckouts`) is injected from the composition root: core imports no
// infrastructure.

import type { Logger } from 'pino';

import { noteSweepFailure, startSweep } from '../../../run-context.js';
import { isInsideRoot } from '../../../shared/core/domain/fs-paths.js';
import {
  type ConversationPurpose,
  listConversationPurposes,
  purposeById,
  purposeOfKey,
} from '../ports/ConversationPurposes.port.js';
import type { ConversationStore } from '../ports/ConversationStore.port.js';
import type { ConversationView } from '../ports/Conversations.port.js';
import {
  type ConversationWorkspaces,
  isFolderNeed,
  type MountedWorkspace,
  type MountWorkspaceInput,
  NO_WORKSPACE,
  type WorkspaceCheckoutNeed,
  type WorkspaceCheckouts,
  type WorkspaceFolderNeed,
} from '../ports/ConversationWorkspaces.port.js';

// How long a closed conversation's checkouts may stay before the sweep removes them.
export const WORKSPACE_SWEEP_AGE_MS = 7 * 24 * 3_600_000;
// How often the api sweeps (and once at boot).
export const WORKSPACE_SWEEP_INTERVAL_MS = 6 * 3_600_000;

const SHORT_SHA = 7;

export interface ConversationWorkspacesDeps {
  checkouts: WorkspaceCheckouts;
  store: () => ConversationStore;
  logger: Logger;
  now?: () => Date;
}

interface Pinned {
  guide?: string;
  repositoryId: string;
  checkoutKey?: string;
  sha: string;
  branch: string;
  asked: string | undefined;
  fellBack: boolean;
}

// One line per folder, framed as read-only: `<name>: <path> @ <branch> <short sha>`, and
// ` (fell back from <branch>)` where the branch asked for was not there.
// A live folder: `<name>: <path> (live: the files as they are now, uncommitted work included)`.
function workspacePromptLine(
  folders: readonly { name: string; path: string; pin: Pinned }[],
  live: readonly WorkspaceFolderNeed[],
): string {
  return [
    'The code this conversation may read, with Read, Grep and Glob (read-only: nothing in it can be changed):',
    ...live.map(
      ({ name, path }) =>
        `${name}: ${path} (live: the files as they are now, uncommitted work included)`,
    ),
    ...(live.length === 0
      ? []
      : [
          'Live worktrees can change while you read them: two reads may differ; no live read is a snapshot.',
        ]),
    ...folders.map(({ name, path, pin }) => {
      const fell = pin.fellBack && pin.asked !== undefined ? ` (fell back from ${pin.asked})` : '';
      return `${name}: ${path} @ ${pin.branch} ${pin.sha.slice(0, SHORT_SHA)}${fell}`;
    }),
  ].join('\n');
}

// One need per repository and checkout key, the first one asked.
function distinct(needs: readonly WorkspaceCheckoutNeed[]): WorkspaceCheckoutNeed[] {
  const seen = new Set<string>();
  return needs.filter((need) => {
    const key = JSON.stringify([need.repositoryId, need.checkoutKey ?? null]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export class ConversationWorkspacesService implements ConversationWorkspaces {
  private readonly now: () => Date;

  constructor(private readonly deps: ConversationWorkspacesDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  async mount(input: MountWorkspaceInput): Promise<MountedWorkspace> {
    const { conversation } = input;
    const purpose = this.purposeOf(conversation);
    if (purpose?.workspace === undefined) return NO_WORKSPACE;
    const all = await purpose.workspace(conversation, input.viewer);
    const foldersAsked = [
      ...new Map(all.filter(isFolderNeed).map((need) => [need.path, need])).values(),
    ];
    const live = foldersAsked.filter(
      (folder) =>
        !foldersAsked.some(
          (other) =>
            other !== folder && isInsideRoot(other.path, folder.path, { rootCounts: false }),
        ),
    );
    const needs = distinct(
      all.filter((need): need is WorkspaceCheckoutNeed => !isFolderNeed(need)),
    );
    if (needs.length === 0 && live.length === 0) return NO_WORKSPACE;

    const pins: Pinned[] = [];
    for (const need of needs) {
      const pinned = await this.deps.checkouts.pinBranch(
        need.repositoryId,
        need.branch,
        need.fallbackBranch,
      );
      pins.push({
        repositoryId: need.repositoryId,
        ...(need.checkoutKey !== undefined && { checkoutKey: need.checkoutKey }),
        ...(need.guide && { guide: need.guide }),
        asked: need.branch,
        ...pinned,
      });
    }
    const { dirs } = await this.deps.checkouts.prepare(
      conversation.id,
      pins.map(({ repositoryId, sha, checkoutKey }) => ({
        repositoryId,
        sha,
        ...(checkoutKey !== undefined && { checkoutKey }),
      })),
    );
    const folders = pins.flatMap((pin) => {
      const dir = dirs.find(
        (d) => d.repositoryId === pin.repositoryId && d.checkoutKey === pin.checkoutKey,
      );
      return dir === undefined ? [] : [{ name: dir.name, path: dir.path, pin }];
    });
    if (folders.length === 0 && live.length === 0) return NO_WORKSPACE;
    this.deps.logger.info(
      {
        conversationId: conversation.id,
        purpose: conversation.purpose,
        repositories: folders.map(({ pin }) => pin.repositoryId),
        liveFolders: live.map(({ path }) => path),
      },
      'conversation.workspace.mounted',
    );
    const guide = folders.flatMap(({ pin }) => (pin.guide ? [pin.guide] : [])).join('\n\n');
    return {
      ...(guide && { guide }),
      readDirs: [...live.map(({ path }) => path), ...folders.map(({ path }) => path)],
      promptLine: workspacePromptLine(folders, live),
    };
  }

  release(conversationId: string): Promise<void> {
    return this.deps.checkouts.release(conversationId);
  }

  async sweep(): Promise<number> {
    const purposes = listConversationPurposes()
      .filter((purpose) => purpose.workspace !== undefined)
      .map((purpose) => purpose.id);
    if (purposes.length === 0) return 0;
    const since = new Date(this.now().getTime() - WORKSPACE_SWEEP_AGE_MS);
    const ids = await this.deps.store().closedSince(purposes, since);
    let released = 0;
    for (const id of ids) {
      try {
        await this.deps.checkouts.release(id);
        released += 1;
      } catch (error) {
        noteSweepFailure();
        this.deps.logger.warn(
          { conversationId: id, err: error },
          'conversation.workspace.sweep_failed',
        );
      }
    }
    return released;
  }

  // The view's purpose by its id, else the purpose that claims its key.
  private purposeOf(conversation: ConversationView): ConversationPurpose | undefined {
    const byId = purposeById(conversation.purpose);
    if (byId !== undefined) return byId;
    const byKey = purposeOfKey(conversation.sessionKey);
    return byKey?.claimed === true ? byKey.purpose : undefined;
  }
}

// The sweep at boot and every six hours, api only; returns the stop, for the shutdown handlers.
export function startWorkspaceSweep(
  workspaces: Pick<ConversationWorkspaces, 'sweep'>,
  logger: Logger,
  intervalMs = WORKSPACE_SWEEP_INTERVAL_MS,
): () => void {
  const sweep = startSweep({
    name: 'conversation_workspaces',
    intervalMs,
    initial: true,
    overlap: 'allow',
    shutdown: 'drain',
    work: () =>
      workspaces
        .sweep()
        .then((released) => {
          if (released > 0) logger.info({ released }, 'conversation.workspace.swept');
        })
        .catch((error: unknown) => {
          noteSweepFailure();
          logger.warn({ err: error }, 'conversation.workspace.sweep_failed');
        }),
  });
  return () => {
    sweep.stop();
  };
}
