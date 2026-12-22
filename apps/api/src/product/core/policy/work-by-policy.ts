import type { Logger } from 'pino';
import {
  IntakeActionError,
  type IntakeActions,
} from '../../../change-requests/core/ports/IntakeActions.port.js';
import type { IOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import { type PersonActor, person } from '../../../shared/core/domain/actor.js';
import type {
  WorkItemProposal,
  WorkItemProposals,
} from '../../../work-tracking/core/ports/WorkItemProposals.port.js';
import type { IFeatureLinkStore } from '../ports/FeatureLinkStore.port.js';
import type { IProductReceipts } from '../ports/ProductReceipts.port.js';
import {
  modeOf,
  type ProductWorkPolicy,
  setterOf,
  type WorkPolicy,
  type WorkPolicyMode,
} from '../ports/ProductWorkPolicy.port.js';
import type { ChangeControls } from '../ports/RequestWork.port.js';
import { type MemberStage, stageOf } from '../site/request-control-rules.js';
import type { RequestControlPlace, RequestControls } from '../site/request-controls.js';
import type { SetterAccess } from './setter-access.js';

const ROGO = Viewer.rogo('ticket triage and work policy act on every product');

export type ByPolicyOutcome =
  | 'done'
  | 'already_done'
  | 'not_in_product'
  | 'manual'
  | 'held'
  | 'setter_without_access'
  | 'not_due'
  | 'before_policy'
  | 'refused';

export interface ChangeOwner {
  readonly customerId: string;
  readonly workItemId: string;
}

export interface WorkByPolicyDeps {
  readonly policy: Pick<ProductWorkPolicy, 'of' | 'withAuto'>;
  readonly access: Pick<SetterAccess, 'holds'>;
  readonly requests: Pick<RequestControls, 'facts'>;
  readonly links: Pick<IFeatureLinkStore, 'getAreas' | 'ofProduct'>;
  readonly intake: () => Pick<IntakeActions, 'read' | 'approve'>;
  readonly changes: Pick<ChangeControls, 'release'>;
  readonly ownerOfChange: (changeRequestId: string, viewer: Viewer) => Promise<ChangeOwner | null>;
  readonly proposals: () => Pick<WorkItemProposals, 'get' | 'list'>;
  readonly acceptProposal: (
    by: PersonActor,
    customerId: string,
    proposalId: string,
    projectIds: ReadonlySet<string>,
    viewer: Viewer,
  ) => Promise<boolean>;
  readonly org: () => Pick<IOrgDirectory, 'products'>;
  readonly receipts: IProductReceipts;
  readonly log: Pick<Logger, 'info' | 'warn'>;
}

interface Scope {
  readonly place: RequestControlPlace;
  readonly policy: WorkPolicy;
  readonly subject: Readonly<Record<string, string>>;
}

interface Due extends Scope {
  readonly requestId: string;
  readonly stage: MemberStage;
}

function openedSince(opened: Date | null, setAt: Date | null): boolean {
  return opened !== null && setAt !== null && opened.getTime() >= setAt.getTime();
}

const ACTED: ReadonlyMap<WorkPolicyMode, string> = new Map([
  ['accept', 'product.policy.accepted'],
  ['start', 'product.policy.started'],
  ['release', 'product.policy.released'],
]);

type Found = { readonly due: Due } | { readonly outcome: ByPolicyOutcome };

export class WorkByPolicy {
  constructor(private readonly deps: WorkByPolicyDeps) {}

  async intakeChanged(customerId: string, intakeId: string): Promise<ByPolicyOutcome> {
    const intake = await this.deps.intake().read(intakeId, customerId);
    if (intake.status !== 'submitted' || intake.verdict !== 'proceed') return 'not_due';
    return this.start(customerId, intake.workItemId);
  }

  async ticketOpened(changeRequestId: string): Promise<ByPolicyOutcome> {
    const owner = await this.deps.ownerOfChange(changeRequestId, ROGO);
    if (owner === null) return 'not_in_product';
    return this.release(owner.customerId, owner.workItemId, changeRequestId);
  }

  async start(customerId: string, workItemId: string): Promise<ByPolicyOutcome> {
    const found = await this.find(customerId, workItemId, 'start');
    if ('outcome' in found) return found.outcome;
    const { due } = found;
    const { stage } = due;
    if (stage.kind !== 'intake_submitted' || stage.verdict !== 'proceed') return 'not_due';
    return this.once(due, 'start', `${stage.intakeId}:${String(stage.version)}`, (by) =>
      this.approve(customerId, stage.intakeId, stage.version, by),
    );
  }

  async release(
    customerId: string,
    workItemId: string,
    changeRequestId?: string,
  ): Promise<ByPolicyOutcome> {
    const found = await this.find(customerId, workItemId, 'release');
    if ('outcome' in found) return found.outcome;
    const { due } = found;
    const { stage } = due;
    if (stage.kind !== 'review') return 'not_due';
    if (changeRequestId !== undefined && stage.change.id !== changeRequestId) return 'not_due';
    if (!openedSince(stage.change.reviewOpenedAt, due.policy.releaseSetAt)) return 'before_policy';
    return this.once(due, 'release', stage.ticketId, async (by) => {
      const outcome = await this.deps.changes.release(stage.change.id, stage.ticketId, by);
      return outcome.done;
    });
  }

  async proposalCreated(customerId: string, proposalId: string): Promise<ByPolicyOutcome> {
    const { proposal } = await this.deps.proposals().get(customerId, proposalId, ROGO);
    return this.accept(proposal);
  }

  private async accept(proposal: WorkItemProposal): Promise<ByPolicyOutcome> {
    if (proposal.status !== 'pending' || proposal.fileInProjectId === null) return 'not_due';
    const { customerId, fileInProjectId } = proposal;
    const products = await this.deps.org().products(customerId);
    const product = products.find((entry) =>
      entry.projects.some((project) => project.id === fileInProjectId),
    );
    if (product === undefined) return 'not_in_product';
    const policy = await this.deps.policy.of(customerId, product.id);
    if (modeOf(policy, 'accept') !== 'auto') return 'manual';
    if (proposal.createdAt.getTime() < (policy.acceptSetAt?.getTime() ?? Infinity))
      return 'before_policy';
    const projectIds = new Set(product.projects.map((project) => project.id));
    const scope = {
      place: { customerId, productId: product.id },
      policy,
      subject: { proposalId: proposal.id },
    };
    return this.once(scope, 'accept', proposal.id, (by) =>
      this.deps.acceptProposal(person(by), customerId, proposal.id, projectIds, ROGO),
    );
  }

  private async sweepAccepts(): Promise<void> {
    const seen = new Set<string>();
    for (const policy of await this.deps.policy.withAuto('accept')) {
      if (seen.has(policy.customerId)) continue;
      seen.add(policy.customerId);
      const pending = await this.deps.proposals().list(policy.customerId, 'pending', ROGO);
      for (const { proposal } of pending) {
        try {
          await this.accept(proposal);
        } catch (error) {
          this.deps.log.warn(
            {
              err: error,
              customerId: policy.customerId,
              productId: policy.productId,
              proposalId: proposal.id,
              mode: 'accept',
            },
            'product.policy.sweep_item_failed',
          );
        }
      }
    }
  }

  async sweep(): Promise<void> {
    await this.sweepAccepts();
    for (const mode of ['start', 'release'] as const) {
      for (const policy of await this.deps.policy.withAuto(mode)) {
        const links = await this.deps.links.ofProduct(policy.customerId, policy.productId, ROGO);
        for (const link of links) {
          try {
            await (mode === 'start'
              ? this.start(policy.customerId, link.workItemId)
              : this.release(policy.customerId, link.workItemId));
          } catch (error) {
            this.deps.log.warn(
              {
                err: error,
                customerId: policy.customerId,
                productId: policy.productId,
                workItemId: link.workItemId,
                mode,
              },
              'product.policy.sweep_item_failed',
            );
          }
        }
      }
    }
  }

  private async find(customerId: string, workItemId: string, mode: WorkPolicyMode): Promise<Found> {
    const link = await this.deps.links.getAreas(customerId, workItemId);
    if (link === null) return { outcome: 'not_in_product' };
    const place = { customerId, productId: link.productId };
    const policy = await this.deps.policy.of(customerId, link.productId);
    if (modeOf(policy, mode) !== 'auto') return { outcome: 'manual' };
    const facts = await this.deps.requests.facts(place, link.requestId, ROGO);
    const member = facts?.members.find((candidate) => candidate.workItemId === workItemId);
    if (facts === null || member === undefined) return { outcome: 'not_in_product' };
    if (facts.hold !== null) return { outcome: 'held' };
    return {
      due: {
        place,
        requestId: facts.requestId,
        policy,
        stage: stageOf(member),
        subject: { requestId: facts.requestId, workItemId },
      },
    };
  }

  private async once(
    scope: Scope,
    mode: WorkPolicyMode,
    key: string,
    run: (by: string) => Promise<boolean>,
  ): Promise<ByPolicyOutcome> {
    const { customerId, productId } = scope.place;
    const by = setterOf(scope.policy, mode);
    const context = { customerId, productId, ...scope.subject, mode, by };
    if (by === null || !(await this.deps.access.holds(by, customerId, productId))) {
      this.deps.log.info(context, 'product.policy.paused');
      return 'setter_without_access';
    }
    const opId = `policy:${mode}:${key}`;
    if ((await this.deps.receipts.get(customerId, opId)) !== null) return 'already_done';
    if (!(await run(by))) {
      this.deps.log.info(context, 'product.policy.refused');
      return 'refused';
    }
    await this.deps.receipts.remember(
      {
        customerId,
        opId,
        by,
        context: { act: mode, byPolicy: true, productId, ...scope.subject, key },
      },
      true,
    );
    this.deps.log.info({ ...context, byPolicy: true }, ACTED.get(mode) ?? 'product.policy.acted');
    return 'done';
  }

  private async approve(
    customerId: string,
    intakeId: string,
    version: number,
    by: string,
  ): Promise<boolean> {
    try {
      await this.deps.intake().approve(intakeId, customerId, { version }, by);
      return true;
    } catch (error) {
      if (error instanceof IntakeActionError && error.status < 500) return false;
      throw error;
    }
  }
}

let implementation: WorkByPolicy | undefined;

export function registerWorkByPolicy(service: WorkByPolicy): void {
  implementation = service;
}

export function getWorkByPolicy(): WorkByPolicy {
  if (!implementation) throw new Error('WorkByPolicy not wired');
  return implementation;
}

export function resetWorkByPolicy(): void {
  implementation = undefined;
}
