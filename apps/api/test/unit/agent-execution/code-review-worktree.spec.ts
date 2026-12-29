// Which worktree a VS Code session lands in, and why a CODE review is the one
// activity that gets Rogo's own.
//
// CR-8: the L3 code reviewer reported "no changes" while 441 lines of the
// developer's work sat uncommitted in the CR worktree. It was reading its own
// private checkout of the CR branch tip, which could not contain them —
// `phase_committer` is what commits the developer's edits and it runs AFTER
// the gate that review sits in (`step-tables.ts`: developer 1, gate 2,
// remote_ci 3, phase_committer 4).

import { describe, expect, it } from 'vitest';
import { ensureDevWorktree } from '../../../src/agent-execution/core/dev-workspace/ensureDevWorktree.js';
import { ROGO_VERDICT_SKILL_PATH } from '../../../src/agent-execution/core/domain/slash-commands.js';
import { ClaudeUserSessionLauncher } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeUserSessionLauncher.js';
import { reviewsWorkingTree } from '../../../src/change-requests/core/activities/activity-types.js';
import { FakeRequestFiles } from '../../../src/change-requests/core/ports/__fakes__/FakeRequestFiles.js';
import {
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import {
  type CrMaterializeInput,
  type ICrFolderExport,
  registerCrFolderExport,
  resetCrFolderExport,
} from '../../../src/change-requests/core/ports/CrFolderExport.port.js';
import {
  registerRequestFiles,
  resetRequestFiles,
} from '../../../src/change-requests/core/ports/RequestFiles.port.js';
import { FakeChangeRequestService } from '../../../src/shared/core/ports/__fakes__/FakeChangeRequestService.js';
import { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import {
  registerGitService,
  resetGitService,
} from '../../../src/shared/core/ports/GitService.port.js';

const REPO = 'repo-1';
const CR = 'cr-8';
const BRANCH = 'feature/cr-8-payments';

// The CR folder export, recording each folder it was asked to write from the store.
const unused = () => Promise.reject(new Error('not used by ensureDevWorktree'));

function recordingExport(): { port: ICrFolderExport; materialized: CrMaterializeInput[] } {
  const materialized: CrMaterializeInput[] = [];
  return {
    materialized,
    port: {
      delivery: unused,
      acknowledge: unused,
      written: unused,
      writeFiles: () => Promise.resolve(),
      materialize: (input) => {
        materialized.push(input);
        return Promise.resolve([]);
      },
    },
  };
}

async function open(workingTreeReview: boolean) {
  const store = createInMemoryStore();
  const git = new FakeGitService(store);
  registerGitService(git);
  store.changeRequests.set(CR, {
    id: CR,
    crNumber: 8,
    slug: 'payments',
    title: 'Payments',
  } as never);
  registerChangeRequestService(new FakeChangeRequestService(store));
  const folder = recordingExport();
  registerCrFolderExport(folder.port);
  registerRequestFiles(new FakeRequestFiles());
  await git.ensureBareClone(REPO, 'https://example.com/r.git');
  await git.createWorktree(REPO, CR, BRANCH, 'main');
  const ws = await ensureDevWorktree(
    REPO,
    CR,
    BRANCH,
    'johann',
    new ClaudeUserSessionLauncher(),
    null,
    workingTreeReview,
  );
  return { ws, store, git, materialized: folder.materialized };
}

function reset(): void {
  resetGitService();
  resetChangeRequestService();
  resetCrFolderExport();
  resetRequestFiles();
}

describe('reviewsWorkingTree', () => {
  it('is declared on every code-review level and nothing else', () => {
    expect(reviewsWorkingTree('code_review_l1')).toBe(true);
    expect(reviewsWorkingTree('code_review_l2')).toBe(true);
    expect(reviewsWorkingTree('code_review_l3')).toBe(true);
    // Same gate, same point in the phase, NOT a code review — the rule is
    // declared per activity, never derived from role or stage.
    expect(reviewsWorkingTree('local_verification')).toBe(false);
    expect(reviewsWorkingTree('design_review_l3')).toBe(false);
    expect(reviewsWorkingTree('developer')).toBe(false);
  });

  it('answers false for a type the registry does not know — the private tree is the safe one', () => {
    expect(reviewsWorkingTree('not_an_activity')).toBe(false);
  });
});

describe('ensureDevWorktree', () => {
  it('gives a working-tree review the CR worktree, on the CR branch', async () => {
    const { ws } = await open(true);
    try {
      expect(ws.path).toMatch(/\/worktrees\/cr-cr-8$/);
      expect(ws.path).not.toContain('johann');
      expect(ws.branch).toBe(BRANCH);
      // Nothing to fast-forward, and its dirtiness is the deliverable — so the
      // caller has no staleness to warn about.
      expect(ws.refresh.state).toBe('cr-worktree');
    } finally {
      reset();
    }
  });

  // Safe to write there: `<bare>/info/exclude` lists every provisioned path
  // and is shared by all worktrees of the bare, so `phase_committer`'s
  // whole-tree commit cannot sweep the tooling onto the CR branch.
  it('still provisions the delivery tooling into it, naming the CR branch', async () => {
    const { ws, git } = await open(true);
    try {
      expect(ws.path).toBeTruthy();
      const skill = await git.readFile(REPO, CR, ROGO_VERDICT_SKILL_PATH);
      expect(skill).toContain(`\`${BRANCH}\``);
      // The delivery is the file written in place, never a push
      // (_plans/cr-lands-as-one-commit.md D6).
      expect(skill).toContain('mv $ARGUMENTS/');
      expect(skill).not.toContain('git push');
    } finally {
      reset();
    }
  });

  it('gives every other step its own private worktree, as before', async () => {
    const { ws, materialized } = await open(false);
    try {
      expect(ws.path).toContain('johann');
      expect(ws.branch).toBe(`dev/johann/cr-${CR}`);
      expect(ws.refresh.state).not.toBe('cr-worktree');
      // Its CR folder is written from Rogo's store (it is never in git), over what is there.
      expect(materialized).toEqual([
        {
          changeRequestId: CR,
          worktreePath: ws.path,
          crDocsDir: '_rogo/change-requests/CR-8-payments',
          clear: false,
        },
      ]);
    } finally {
      reset();
    }
  });
});
