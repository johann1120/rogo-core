import path from 'node:path';
import type { AgentConfig, AgentResult } from '../../../../agent-execution/core/domain/agent.js';
import { harnessCapabilities } from '../../../../agent-execution/core/domain/execution-profile.js';
import {
  decideSeatResume,
  seatSessionKey,
} from '../../../../agent-execution/core/domain/session-anchor.js';
import type { SessionSeat } from '../../../../agent-execution/core/domain/session-seat.js';
import { findHostedSessionStore } from '../../../../agent-execution/core/ports/HostedSessionStore.port.js';
import { getLogger } from '../../../../logger.js';
import { resolveLinks } from '../../../../models/infrastructure/agents/subscriptions/links.js';
import { getGitService } from '../../../../shared/core/ports/GitService.port.js';
import { activityTypeDefinition } from '../../../core/activities/activity-types.js';
import { crDocsDirRel } from '../../../core/deliverables/index.js';
import {
  type FixBase,
  fixBaseStoreFor,
} from '../../../core/doer-flows/doer-review-and-do/fix-base-store.js';
import { isInterruption } from '../../../core/domain/cancellation.js';
import type { ExecuteActivityInput } from '../../../core/domain/inputs.js';
import { getArtifactPersister } from '../../../core/ports/ArtifactPersister.port.js';
import { deliveryExclusionOf } from '../../../core/review-protocol/delivered-tree.js';
import { getStructuredContract } from '../../../core/structured-contract/index.js';
import { isReviewRevision } from '../../../core/structured-contract/review-revision.js';
import { carriedOnSeat } from './step-in-attempt.js';

export const TREE_CHANGED_WITHOUT_REVISION =
  'The reviewer changed the work tree and submitted no revision. The tree was put back and nothing was decided.';

export class FixBaseMovedError extends Error {
  constructor(from: string, to: string | null) {
    super(
      `The branch moved from ${from.slice(0, 12)} to ${to?.slice(0, 12) ?? 'nothing'} since this delivery went under review, so its review cannot go on. Redo the step that delivered it.`,
    );
    this.name = 'FixBaseMovedError';
  }
}

export interface FixedTreeRun {
  readonly input: ExecuteActivityInput;
  readonly cr: {
    readonly id: string;
    readonly repositoryId: string;
    readonly crNumber: number;
    readonly slug: string;
  };
  readonly agentConfig: AgentConfig;
  readonly stepId: string;
  readonly recordId: string;
  readonly seat: SessionSeat | null;
}

interface FixedWorkspace {
  readonly changeRequestId: string;
  readonly repositoryId: string;
  readonly worktreePath: string;
  readonly crDocsDir: string;
}

export function fixesTree(input: Pick<ExecuteActivityInput, 'flowTurn'>): boolean {
  const turn = input.flowTurn;
  if (turn?.role !== 'review') return false;
  const id = activityTypeDefinition(turn.producer)?.structuredContract;
  return id != null && getStructuredContract(id).writesWorktree === true;
}

async function resumesSession(run: FixedTreeRun, cwd: string): Promise<boolean> {
  const { agentConfig } = run;
  const { harness, model } = agentConfig;
  if (model === null || agentConfig.mode !== 'headless') return false;
  const seat = (await carriedOnSeat(run.cr.id, run.stepId)) ?? run.seat;
  if (seat === null) return false;
  const anchor = await findHostedSessionStore()?.get(seatSessionKey(seat));
  const { links } = resolveLinks(agentConfig.subscriptionFallbacks ?? []);
  return decideSeatResume(
    anchor ?? null,
    { agentId: agentConfig.id, cwd, main: { harness, model }, fallbacks: links },
    (id) => harnessCapabilities(id).resumes,
  ).decision.resume;
}

async function alreadySubmitted(recordId: string): Promise<boolean> {
  const draft = await getArtifactPersister().readOutputData(recordId);
  return draft?.['submitted'] !== undefined;
}

async function workspaceOf(cr: FixedTreeRun['cr']): Promise<FixedWorkspace> {
  const worktreePath = await getGitService().resolveWorktreePath(cr.repositoryId, cr.id);
  return {
    changeRequestId: cr.id,
    repositoryId: cr.repositoryId,
    worktreePath,
    crDocsDir: path.join(worktreePath, crDocsDirRel(cr.crNumber, cr.slug)),
  };
}

async function workOf(workspace: FixedWorkspace): Promise<string> {
  return getGitService().snapshotWorkingTree(workspace.worktreePath, {
    exclude: await deliveryExclusionOf(workspace),
  });
}

async function baseOf(workspace: FixedWorkspace, deliveryId: string): Promise<FixBase> {
  const git = getGitService();
  const { repositoryId, changeRequestId, worktreePath } = workspace;
  const { head, tree, index } = await git.snapshotWorktree(repositoryId, changeRequestId);
  await git.snapshotDeliveredTree(worktreePath, changeRequestId, `fix-base-${deliveryId}`);
  return { deliveryId, head, tree, index, work: await workOf(workspace) };
}

export class FixedTree {
  private constructor(
    private readonly workspace: FixedWorkspace,
    private readonly base: FixBase,
  ) {}

  static async open(run: FixedTreeRun): Promise<FixedTree | null> {
    if (!fixesTree(run.input)) return null;
    const deliveryId = run.input.reviewed?.recordId;
    if (deliveryId === undefined) throw new Error('A fixing review names no delivery');
    const workspace = await workspaceOf(run.cr);
    const store = await fixBaseStoreFor(run.cr.id);
    const held = await store.held(deliveryId);
    const base = held ?? (await store.save(await baseOf(workspace, deliveryId)));
    const tree = new FixedTree(workspace, base);
    await tree.assertHead();
    const keeps =
      (await alreadySubmitted(run.recordId)) || (await resumesSession(run, workspace.worktreePath));
    if (!keeps) await tree.restore();
    return tree;
  }

  private async assertHead(): Promise<void> {
    const { repositoryId, changeRequestId } = this.workspace;
    const head = await getGitService().worktreeHead(repositoryId, changeRequestId);
    if (head !== this.base.head) throw new FixBaseMovedError(this.base.head, head);
  }

  private async changed(): Promise<boolean> {
    return (await workOf(this.workspace)) !== this.base.work;
  }

  async restore(): Promise<void> {
    await this.assertHead();
    if (!(await this.changed())) return;
    const { head, tree, index } = this.base;
    const { repositoryId, changeRequestId } = this.workspace;
    await getGitService().restoreWorktree(repositoryId, changeRequestId, { head, tree, index });
  }

  async around(
    signal: AbortSignal | undefined,
    execute: () => Promise<AgentResult>,
  ): Promise<AgentResult> {
    let ran: AgentResult;
    try {
      ran = await execute();
    } catch (error) {
      if (!isInterruption(error, signal)) await this.putBack();
      throw error;
    }
    return this.settled(ran);
  }

  private async putBack(): Promise<void> {
    await this.restore().catch((error: unknown) => {
      getLogger().warn({ err: error }, 'executor.fixed_tree.restore_failed');
    });
  }

  private async settled(ran: AgentResult): Promise<AgentResult> {
    if (ran.steppedIn !== undefined || ran.waiting?.ask !== undefined) return ran;
    if (ran.status !== 'success') {
      await this.putBack();
      return ran;
    }
    await this.assertHead();
    if (isReviewRevision(ran.outputData) || !(await this.changed())) return ran;
    await this.restore();
    return {
      status: 'failed',
      outputData: null,
      artifacts: [],
      errorMessage: TREE_CHANGED_WITHOUT_REVISION,
      ...(ran.session !== undefined && { session: ran.session }),
    };
  }
}
