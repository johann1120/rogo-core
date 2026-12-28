// The code a conversation's session reads (_plans/chats-read-code.md, 1.2;
// `_rogo/architecture/conversations.md`, Constraint 9): the base owns the workspace. A purpose says
// which code it reads (`ConversationPurpose.workspace(conv)`); its open path asks here, before
// `host().open`, for the folders to mount, and wraps its params in `withWorkspace`. The base checks
// the code out read-only under the conversation's id and releases it — on close, on a park other
// than `shutdown`, at boot for the sessions the api stopped under, and by a sweep of this stack's
// closed rows. Implemented in core (`core/conversations/workspaces.ts`) over a `WorkspaceCheckouts`
// engine injected from the composition root; a purpose's open path reaches it through this port.
//
// Shaped like `ConversationToolsets.port.ts`: a process that registers none (a spec, the worker)
// opens every session exactly as before.

import { getLogger } from '../../../logger.js';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { AskAccess } from '../../../shared/core/domain/ask-access.js';
import type { ConversationView } from './Conversations.port.js';

// One repository a purpose reads: at `branch` (else the repository's default branch), or at
// `fallbackBranch` when `branch` is not there (a CR not yet pushed reads its target branch).
export interface WorkspaceCheckoutNeed {
  readonly guide?: string;
  readonly repositoryId: string;
  // An additional checkout of the same repository (e.g. a CR's feature and target branches).
  // Absent keeps the ordinary, first-per-repository checkout used by existing purposes.
  readonly checkoutKey?: string;
  readonly branch?: string;
  readonly fallbackBranch?: string;
}

// A folder that already exists on this stack, read in place — a change request's live worktree,
// uncommitted work included. Never checked out, never released: the base only hands it to the
// session as a read-only directory. The purpose names only folders it knows to be there.
export interface WorkspaceFolderNeed {
  readonly repositoryId?: string;
  readonly kind: 'folder';
  // What the prompt calls it, e.g. `CR-18 worktree`.
  readonly name: string;
  readonly path: string;
}

export type WorkspaceNeed = WorkspaceCheckoutNeed | WorkspaceFolderNeed;

export async function scopedWorkspace<T extends WorkspaceNeed>(
  viewer: Viewer,
  customerId: string,
  needs: readonly T[],
): Promise<T[]> {
  const places = viewer.restrictedTo();
  if (!places || needs.length === 0) return [...needs];
  const repositories = await getOrgDirectory().repositoriesIn(places, customerId);
  const allowed = new Set(repositories.map((repo) => repo.id));
  return needs.filter((need) => need.repositoryId !== undefined && allowed.has(need.repositoryId));
}

export function isFolderNeed(need: WorkspaceNeed): need is WorkspaceFolderNeed {
  // Only a folder need carries `kind` (a checkout need has none).
  return 'kind' in need;
}

export interface MountWorkspaceInput {
  readonly conversation: ConversationView;
  // Who the session acts for: the purpose's needs are held to what this viewer may read.
  readonly viewer: Viewer;
  // Whether the session can read the folders: its harness reads extra directories
  // (`readsDirectories`, 1.7), or it has full access. False mounts nothing.
  readonly readsDirectories: boolean;
}

export interface MountedWorkspace {
  readonly guide?: string;
  // The checked-out folders, one per repository; empty when nothing is mounted.
  readonly readDirs: string[];
  // The lines naming them for the system prompt; null when nothing is mounted.
  readonly promptLine: string | null;
}

export interface ConversationWorkspaces {
  // The purpose's needs pinned and checked out under the conversation's id.
  mount(input: MountWorkspaceInput): Promise<MountedWorkspace>;
  // Removes the conversation's checkouts; nothing there is not an error.
  release(conversationId: string): Promise<void>;
  // Releases the checkouts of this stack's conversations closed long enough ago; how many.
  sweep(): Promise<number>;
}

// The checkout engine the implementation needs, as narrow as it uses it. Matched structurally by
// `shared/infrastructure/git/ReadOnlyWorktrees.ts`, which `wiring.ts` passes in: core never imports
// infrastructure.
export interface WorkspaceCheckouts {
  // The commit a repository's branch is at now: `branch` (the bare's own ref, then `origin/`), else
  // `fallback`, else the default branch — both through `origin/` only. `branch` in the answer is
  // the one pinned; `fellBack` says it is not the one asked for.
  pinBranch(
    repositoryId: string,
    branch?: string,
    fallback?: string,
  ): Promise<{ sha: string; branch: string; fellBack: boolean }>;
  // Checks the pins out read-only under `id`, one folder per repository and checkout key.
  prepare(
    id: string,
    pins: readonly { repositoryId: string; sha: string; checkoutKey?: string }[],
  ): Promise<{
    dirs: { repositoryId: string; name: string; path: string; checkoutKey?: string }[];
  }>;
  // Removes everything under `id`.
  release(id: string): Promise<void>;
}

export const NO_WORKSPACE: MountedWorkspace = {
  readDirs: [],
  promptLine: null,
};

let _impl: ConversationWorkspaces | undefined;

export function registerConversationWorkspaces(impl: ConversationWorkspaces): void {
  _impl = impl;
}

// The registered one, or none (a spec, the worker): an open path then mounts nothing, as before,
// and the base releases nothing.
export function findConversationWorkspaces(): ConversationWorkspaces | undefined {
  return _impl;
}

// Whether a workspace is registered: an open path may check it before it awaits anything.
export function workspacesWired(): boolean {
  return _impl !== undefined;
}

export function resetConversationWorkspaces(): void {
  _impl = undefined;
}

// The read tools a mounted workspace adds where a session names its tools.
const READ_TOOLS = ['Read', 'Grep', 'Glob'] as const;
const CONFINED_WORKSPACE_POLICY = { confineReads: true, access: 'confined' } as const;

const union = (held: readonly string[], added: readonly string[]): string[] => [
  ...new Set([...held, ...added]),
];

// What an open path hands its session: its own params with the mounted folders added — as
// `additionalDirectories`, reads confined to `cwd` plus them, Read/Grep/Glob added to `tools` and
// `allowedTools` where those are lists (a missing `tools` is the full preset and stays missing), the
// prompt line appended. Nothing mounted leaves the params exactly as they were.
export function withWorkspace<
  P extends {
    additionalDirectories?: string[];
    confineReads?: boolean;
    tools?: string[];
    allowedTools?: string[];
    systemPromptAppend?: string;
  },
>(
  params: P,
  mounted: MountedWorkspace,
  policy: {
    readonly confineReads: boolean;
    readonly access: AskAccess;
  } = CONFINED_WORKSPACE_POLICY,
): P {
  if (mounted.readDirs.length === 0) return params;
  const promptLine =
    policy.access === 'full'
      ? `${mounted.promptLine ?? ''}\nThis Ask has full access; the folders above locate the code and are not a read-only access fence. Read them with the file or shell tools you have.`
      : mounted.promptLine;
  return {
    ...params,
    additionalDirectories: union(params.additionalDirectories ?? [], mounted.readDirs),
    confineReads: policy.confineReads,
    ...(Array.isArray(params.tools) && { tools: union(params.tools, READ_TOOLS) }),
    ...(Array.isArray(params.allowedTools) && {
      allowedTools: union(params.allowedTools, READ_TOOLS),
    }),
    ...(mounted.promptLine !== null && {
      systemPromptAppend:
        params.systemPromptAppend === undefined || params.systemPromptAppend === ''
          ? promptLine
          : `${params.systemPromptAppend}\n\n${promptLine ?? ''}`,
    }),
  };
}

// The workspace for a conversation, or nothing where none is registered, the session
// cannot read them, or the checkout fails: code never stops a session from opening (the person
// still talks to it; it reads no code). The caller logs a failure (`conversation.workspace.failed`)
// through `onError`; with none of its own, the default logs that line with `err` (run-logging 9.3).
export async function mountWorkspace(
  input: MountWorkspaceInput,
  onError: (error: unknown) => void = logWorkspaceFailed,
): Promise<MountedWorkspace> {
  const workspaces = findConversationWorkspaces();
  if (workspaces === undefined || !input.readsDirectories) return NO_WORKSPACE;
  try {
    return await workspaces.mount(input);
  } catch (error) {
    onError(error);
    return NO_WORKSPACE;
  }
}

function logWorkspaceFailed(error: unknown): void {
  getLogger().warn({ err: error }, 'conversation.workspace.failed');
}
