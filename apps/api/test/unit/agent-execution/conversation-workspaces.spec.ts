// The workspace in the chat base (_plans/chats-read-code.md, 1.2, 1.4): `withWorkspace` leaves the
// params exactly as they were when nothing is mounted, and otherwise adds the folders, the read
// confinement, a deduplicated union of the read tools into tool lists that exist (a missing `tools`
// stays missing) and the prompt line; `mountWorkspace` mounts nothing when none is wired, when the
// harness reads no extra directories, or when the mount throws (told to `onError`); the core
// implementation pins every need, prepares under the conversation id, names each folder with its
// branch and short sha (and the branch it fell back from), mounts nothing without touching the
// checkouts for a purpose with no `workspace` or none, and sweeps only this store's closed rows of
// purposes with a `workspace`, closed over a week ago.

import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConversationWorkspacesService } from '../../../src/agent-execution/core/conversations/workspaces.js';
import { FakeConversationStore } from '../../../src/agent-execution/core/ports/__fakes__/FakeConversationStore.js';
import { FakeConversationWorkspaces } from '../../../src/agent-execution/core/ports/__fakes__/FakeConversationWorkspaces.js';
import {
  type ConversationPurpose,
  registerConversationPurpose,
  resetConversationPurposes,
} from '../../../src/agent-execution/core/ports/ConversationPurposes.port.js';
import type { ConversationView } from '../../../src/agent-execution/core/ports/Conversations.port.js';
import {
  type MountedWorkspace,
  mountWorkspace,
  NO_WORKSPACE,
  registerConversationWorkspaces,
  resetConversationWorkspaces,
  type WorkspaceCheckouts,
  type WorkspaceNeed,
  withWorkspace,
  workspacesWired,
} from '../../../src/agent-execution/core/ports/ConversationWorkspaces.port.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

const SHA_A = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const SHA_B = 'ffeeddccbbaa99887766554433221100ffeeddcc';

function aView(over: Partial<ConversationView> = {}): ConversationView {
  return {
    id: 'conv-1',
    purpose: 'reads_code',
    type: 'note',
    ref: null,
    customerId: 'c-1',
    openedBy: 'auth0|ada',
    state: 'open',
    sessionKey: 'reads-code:conv-1',
    live: false,
    ...over,
  };
}

function aPurpose(
  id: string,
  keyPrefix: string,
  workspace?: (conv: ConversationView) => Promise<readonly WorkspaceNeed[]>,
): ConversationPurpose {
  return {
    id,
    keyPrefix,
    find: () => Promise.resolve(null),
    access: { open: 'any', read: 'any', write: 'any', join: 'any', others: null },
    turnText: (_conv, input) => Promise.resolve(input.text),
    ...(workspace !== undefined && { workspace }),
  };
}

// The engine as the implementation sees it: every call recorded; `main` is every repository's
// default branch, and a branch named in `missing` is not there.
class RecordingCheckouts implements WorkspaceCheckouts {
  readonly pinned: { repositoryId: string; branch?: string; fallback?: string }[] = [];
  readonly prepared: {
    id: string;
    pins: { repositoryId: string; sha: string; checkoutKey?: string }[];
  }[] = [];
  readonly released: string[] = [];
  readonly missing = new Set<string>();
  readonly failRelease = new Set<string>();

  pinBranch(
    repositoryId: string,
    branch?: string,
    fallback?: string,
  ): Promise<{ sha: string; branch: string; fellBack: boolean }> {
    this.pinned.push({
      repositoryId,
      ...(branch !== undefined && { branch }),
      ...(fallback !== undefined && { fallback }),
    });
    const sha = repositoryId === 'repo-a' ? SHA_A : SHA_B;
    if (branch !== undefined && !this.missing.has(branch)) {
      return Promise.resolve({ sha, branch, fellBack: false });
    }
    return Promise.resolve({ sha, branch: fallback ?? 'main', fellBack: branch !== undefined });
  }

  prepare(
    id: string,
    pins: readonly { repositoryId: string; sha: string; checkoutKey?: string }[],
  ): Promise<{
    dirs: { repositoryId: string; name: string; path: string; checkoutKey?: string }[];
  }> {
    this.prepared.push({ id, pins: [...pins] });
    return Promise.resolve({
      dirs: pins.map((pin) => {
        const suffix = pin.checkoutKey === undefined ? '' : `-${pin.checkoutKey}`;
        const name = pin.repositoryId.replace('repo-', 'name-') + suffix;
        return {
          repositoryId: pin.repositoryId,
          ...(pin.checkoutKey !== undefined && { checkoutKey: pin.checkoutKey }),
          name,
          path: `/data/worktrees/conversations/${id}/${name}`,
        };
      }),
    });
  }

  release(id: string): Promise<void> {
    this.released.push(id);
    if (this.failRelease.has(id)) return Promise.reject(new Error(`cannot remove ${id}`));
    return Promise.resolve();
  }
}

const MOUNTED: MountedWorkspace = {
  readDirs: ['/w/conv-1/name-a'],
  promptLine: 'Read-only checkouts …\nname-a: /w/conv-1/name-a @ main a1b2c3d',
};

afterEach(() => {
  resetConversationWorkspaces();
  resetConversationPurposes();
});

// The open params' fields `withWorkspace` reads, plus `cwd`, which it never touches.
interface Params {
  cwd?: string;
  additionalDirectories?: string[];
  confineReads?: boolean;
  tools?: string[];
  allowedTools?: string[];
  systemPromptAppend?: string;
}

const wrap = (params: Params, mounted: MountedWorkspace = MOUNTED): Params =>
  withWorkspace(params, mounted);

describe('withWorkspace', () => {
  it('returns the params untouched when nothing is mounted', () => {
    const params = {
      cwd: '/data/cr-assist/x',
      tools: [] as string[],
      allowedTools: [] as string[],
      systemPromptAppend: 'You answer about a change request.',
    };
    const out = wrap(params, NO_WORKSPACE);
    expect(out).toBe(params);
    expect(Object.keys(out).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'allowedTools',
      'cwd',
      'systemPromptAppend',
      'tools',
    ]);
  });

  it('adds the folders as additionalDirectories and confines reads', () => {
    const out = wrap({ cwd: '/c' }, MOUNTED);
    expect(out.additionalDirectories).toEqual(['/w/conv-1/name-a']);
    expect(out.confineReads).toBe(true);
    expect(out.cwd).toBe('/c');
  });

  it('adds Read, Grep and Glob to existing tool lists as a union without duplicates', () => {
    const out = wrap(
      {
        tools: ['Read', 'WebFetch'],
        allowedTools: ['Grep', 'mcp__rogo-cr__explain_cr'],
        additionalDirectories: ['/w/conv-1/name-a', '/attachments'],
      },
      { ...MOUNTED, readDirs: ['/w/conv-1/name-a', '/w/conv-1/name-b'] },
    );
    expect(out.tools).toEqual(['Read', 'WebFetch', 'Grep', 'Glob']);
    expect(out.allowedTools).toEqual(['Grep', 'mcp__rogo-cr__explain_cr', 'Read', 'Glob']);
    expect(out.additionalDirectories).toEqual([
      '/w/conv-1/name-a',
      '/attachments',
      '/w/conv-1/name-b',
    ]);
  });

  it('keeps an empty tool list a list (CR assist), and a missing one missing (the full preset)', () => {
    const listed = wrap({ tools: [] as string[], allowedTools: [] as string[] }, MOUNTED);
    expect(listed.tools).toEqual(['Read', 'Grep', 'Glob']);
    expect(listed.allowedTools).toEqual(['Read', 'Grep', 'Glob']);
    const preset = wrap({ systemPromptAppend: 'x' }, MOUNTED);
    expect('tools' in preset).toBe(false);
    expect('allowedTools' in preset).toBe(false);
  });

  it('appends the prompt line after a blank line, or alone where there was none', () => {
    expect(wrap({ systemPromptAppend: 'Base.' }, MOUNTED).systemPromptAppend).toBe(
      `Base.\n\n${String(MOUNTED.promptLine)}`,
    );
    expect(wrap({ systemPromptAppend: '' }, MOUNTED).systemPromptAppend).toBe(MOUNTED.promptLine);
    expect(wrap({}, MOUNTED).systemPromptAppend).toBe(MOUNTED.promptLine);
    expect(
      wrap({ systemPromptAppend: 'Base.' }, { ...MOUNTED, promptLine: null }).systemPromptAppend,
    ).toBe('Base.');
  });
});

describe('mountWorkspace', () => {
  it('mounts nothing when no workspace is wired', async () => {
    expect(workspacesWired()).toBe(false);
    expect(
      await mountWorkspace({ conversation: aView(), viewer: EVERYONE, readsDirectories: true }),
    ).toBe(NO_WORKSPACE);
  });

  it('mounts nothing, and never asks, when the harness reads no extra directories', async () => {
    const fake = new FakeConversationWorkspaces();
    fake.next = MOUNTED;
    registerConversationWorkspaces(fake);
    expect(
      await mountWorkspace({ conversation: aView(), viewer: EVERYONE, readsDirectories: false }),
    ).toBe(NO_WORKSPACE);
    expect(fake.mounts).toEqual([]);
    expect(
      await mountWorkspace({ conversation: aView(), viewer: EVERYONE, readsDirectories: true }),
    ).toBe(MOUNTED);
  });

  it('mounts nothing when the mount throws, and tells onError', async () => {
    const fake = new FakeConversationWorkspaces();
    fake.mountError = new Error('the bare is gone');
    registerConversationWorkspaces(fake);
    const onError = vi.fn();
    expect(
      await mountWorkspace(
        { conversation: aView(), viewer: EVERYONE, readsDirectories: true },
        onError,
      ),
    ).toBe(NO_WORKSPACE);
    expect(onError).toHaveBeenCalledWith(fake.mountError);
    // No onError: still nothing, never a throw.
    expect(
      await mountWorkspace({ conversation: aView(), viewer: EVERYONE, readsDirectories: true }),
    ).toBe(NO_WORKSPACE);
  });

  it('mounts nothing for a purpose without workspace, the checkouts untouched', async () => {
    const checkouts = new RecordingCheckouts();
    registerConversationPurpose(aPurpose('reads_code', 'reads-code'));
    registerConversationWorkspaces(
      new ConversationWorkspacesService({
        checkouts,
        store: () => new FakeConversationStore(),
        logger: pino({ level: 'silent' }),
      }),
    );
    expect(
      await mountWorkspace({ conversation: aView(), viewer: EVERYONE, readsDirectories: true }),
    ).toBe(NO_WORKSPACE);
    expect(checkouts.pinned).toEqual([]);
    expect(checkouts.prepared).toEqual([]);
  });
});

describe('ConversationWorkspacesService', () => {
  let checkouts: RecordingCheckouts;
  let store: FakeConversationStore;
  let service: ConversationWorkspacesService;
  let logger: pino.Logger;
  const now = new Date('2026-10-20T12:00:00.000Z');

  beforeEach(() => {
    checkouts = new RecordingCheckouts();
    store = new FakeConversationStore();
    logger = pino({ level: 'silent' });
    service = new ConversationWorkspacesService({
      checkouts,
      store: () => store,
      logger,
      now: () => now,
    });
  });

  it('reads existing live folders in place, dropping a nested worktree regardless of need order', async () => {
    registerConversationPurpose(
      aPurpose('reads_code', 'reads-code', () =>
        Promise.resolve([
          { kind: 'folder', name: 'CR worktree', path: '/src/repo-worktrees/cr-18' },
          { kind: 'folder', name: 'all worktrees', path: '/src/repo-worktrees' },
          { kind: 'folder', name: 'duplicate', path: '/src/repo-worktrees' },
          { kind: 'folder', name: 'sibling', path: '/src/repo-worktrees-other' },
        ]),
      ),
    );
    const mounted = await service.mount({
      conversation: aView(),
      viewer: EVERYONE,
      readsDirectories: true,
    });
    expect(mounted.readDirs).toEqual(['/src/repo-worktrees', '/src/repo-worktrees-other']);
    expect(mounted.promptLine).toContain(
      'live: the files as they are now, uncommitted work included',
    );
    expect(mounted.promptLine).toContain('two reads may differ; no live read is a snapshot');
    expect(checkouts.pinned).toEqual([]);
    expect(checkouts.prepared).toEqual([{ id: 'conv-1', pins: [] }]);
    await service.release('conv-1');
    expect(checkouts.released).toEqual(['conv-1']);
  });

  it('keeps feature, target and default checkouts of one repository, including a missing feature branch', async () => {
    checkouts.missing.add('rogo/cr-18');
    registerConversationPurpose(
      aPurpose('reads_code', 'reads-code', () =>
        Promise.resolve([
          {
            repositoryId: 'repo-a',
            checkoutKey: 'feature',
            branch: 'rogo/cr-18',
            fallbackBranch: 'develop',
          },
          { repositoryId: 'repo-a', checkoutKey: 'target', branch: 'develop' },
          { repositoryId: 'repo-a', branch: 'main' },
          { repositoryId: 'repo-a', checkoutKey: 'target', branch: 'other' },
        ]),
      ),
    );
    const mounted = await service.mount({
      conversation: aView(),
      viewer: EVERYONE,
      readsDirectories: true,
    });
    expect(checkouts.pinned).toEqual([
      { repositoryId: 'repo-a', branch: 'rogo/cr-18', fallback: 'develop' },
      { repositoryId: 'repo-a', branch: 'develop' },
      { repositoryId: 'repo-a', branch: 'main' },
    ]);
    expect(checkouts.prepared[0]?.pins).toEqual([
      { repositoryId: 'repo-a', checkoutKey: 'feature', sha: SHA_A },
      { repositoryId: 'repo-a', checkoutKey: 'target', sha: SHA_A },
      { repositoryId: 'repo-a', sha: SHA_A },
    ]);
    expect(mounted.readDirs).toEqual([
      '/data/worktrees/conversations/conv-1/name-a-feature',
      '/data/worktrees/conversations/conv-1/name-a-target',
      '/data/worktrees/conversations/conv-1/name-a',
    ]);
    expect(mounted.promptLine).toContain(
      'name-a-feature: /data/worktrees/conversations/conv-1/name-a-feature @ develop a1b2c3d (fell back from rogo/cr-18)',
    );
    expect(mounted.promptLine).toContain(
      'name-a-target: /data/worktrees/conversations/conv-1/name-a-target @ develop',
    );
    expect(mounted.promptLine).toContain(
      'name-a: /data/worktrees/conversations/conv-1/name-a @ main',
    );
  });

  it('pins every need, prepares them under the conversation id, and names each folder', async () => {
    const workspace = vi.fn((_conv: ConversationView) =>
      Promise.resolve<readonly WorkspaceNeed[]>([
        { repositoryId: 'repo-a' },
        { repositoryId: 'repo-b', branch: 'rogo/cr-7-fix', fallbackBranch: 'develop' },
        // The same repository twice: pinned once, the first need wins.
        { repositoryId: 'repo-a', branch: 'other' },
      ]),
    );
    registerConversationPurpose(aPurpose('reads_code', 'reads-code', workspace));
    checkouts.missing.add('rogo/cr-7-fix');

    const mounted = await service.mount({
      conversation: aView(),
      viewer: EVERYONE,
      readsDirectories: true,
    });

    expect(workspace).toHaveBeenCalledWith(aView(), EVERYONE);
    expect(checkouts.pinned).toEqual([
      { repositoryId: 'repo-a' },
      { repositoryId: 'repo-b', branch: 'rogo/cr-7-fix', fallback: 'develop' },
    ]);
    expect(checkouts.prepared).toEqual([
      {
        id: 'conv-1',
        pins: [
          { repositoryId: 'repo-a', sha: SHA_A },
          { repositoryId: 'repo-b', sha: SHA_B },
        ],
      },
    ]);
    expect(mounted.readDirs).toEqual([
      '/data/worktrees/conversations/conv-1/name-a',
      '/data/worktrees/conversations/conv-1/name-b',
    ]);
    const lines = String(mounted.promptLine).split('\n');
    expect(lines[0]).toMatch(/read-only/i);
    expect(lines.slice(1)).toEqual([
      'name-a: /data/worktrees/conversations/conv-1/name-a @ main a1b2c3d',
      'name-b: /data/worktrees/conversations/conv-1/name-b @ develop ffeeddc (fell back from rogo/cr-7-fix)',
    ]);
  });

  it('mounts nothing for a purpose that needs no code now, the checkouts untouched', async () => {
    registerConversationPurpose(aPurpose('reads_code', 'reads-code', () => Promise.resolve([])));
    expect(
      await service.mount({ conversation: aView(), viewer: EVERYONE, readsDirectories: true }),
    ).toBe(NO_WORKSPACE);
    expect(checkouts.pinned).toEqual([]);
    expect(checkouts.prepared).toEqual([]);
  });

  it('finds the purpose by the key where the view names none registered', async () => {
    registerConversationPurpose(
      aPurpose('reads_code', 'reads-code', () => Promise.resolve([{ repositoryId: 'repo-a' }])),
    );
    const mounted = await service.mount({
      conversation: aView({ purpose: 'unregistered' }),
      viewer: EVERYONE,
      readsDirectories: true,
    });
    expect(mounted.readDirs).toEqual(['/data/worktrees/conversations/conv-1/name-a']);
  });

  it('releases by the conversation id', async () => {
    await service.release('conv-9');
    expect(checkouts.released).toEqual(['conv-9']);
  });

  it('sweeps only the closed rows of purposes with a workspace, closed over a week ago', async () => {
    registerConversationPurpose(
      aPurpose('reads_code', 'reads-code', () => Promise.resolve([{ repositoryId: 'repo-a' }])),
    );
    registerConversationPurpose(aPurpose('no_code', 'no-code'));
    const row = async (id: string, purpose: string, closedAt: Date | null): Promise<void> => {
      await store.create({
        id,
        purpose,
        type: 'note',
        ref: null,
        customerId: 'c-1',
        openedBy: 'auth0|ada',
        activityType: null,
        agentId: null,
        sessionKey: null,
      });
      if (closedAt !== null) await store.close(id, closedAt);
    };
    const eightDaysAgo = new Date(now.getTime() - 8 * 24 * 3_600_000);
    await row('old-closed', 'reads_code', eightDaysAgo);
    await row('old-closed-failing', 'reads_code', eightDaysAgo);
    await row('recently-closed', 'reads_code', new Date(now.getTime() - 24 * 3_600_000));
    await row('still-open', 'reads_code', null);
    await row('no-workspace', 'no_code', eightDaysAgo);
    checkouts.failRelease.add('old-closed-failing');
    const warn = vi.spyOn(logger, 'warn');

    expect(await service.sweep()).toBe(1);
    expect(checkouts.released.toSorted((a, b) => a.localeCompare(b))).toEqual([
      'old-closed',
      'old-closed-failing',
    ]);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'old-closed-failing' }),
      'conversation.workspace.sweep_failed',
    );
  });

  it('sweeps nothing, and reads no store, when no purpose defines a workspace', async () => {
    registerConversationPurpose(aPurpose('no_code', 'no-code'));
    const closedSince = vi.spyOn(store, 'closedSince');
    expect(await service.sweep()).toBe(0);
    expect(closedSince).not.toHaveBeenCalled();
  });
});
