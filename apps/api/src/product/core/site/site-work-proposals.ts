import type {
  SiteControl,
  SiteWorkProposal,
  SiteWorkProposalAcceptBody,
  SiteWorkProposalDeclineBody,
  SiteWorkProposalRetryBody,
} from '@rogo/site-api';
import type { IOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { PersonActor } from '../../../shared/core/domain/actor.js';
import type { PlaceEvents } from '../../../shared/core/ports/PlaceEvents.port.js';
import {
  ProposalRefusedError,
  type WorkItemProposal,
  type WorkItemProposals,
} from '../../../work-tracking/core/ports/WorkItemProposals.port.js';
import type { IProductReceipts } from '../ports/ProductReceipts.port.js';
import type { ProposalTicketFacts } from '../tickets/ticket-proposal-facts.js';
import { ControlRefused } from './request-controls.js';
import { type SiteScopePlace, siteProjectsAt } from './site-scope.js';
import { type SiteWriter, siteOpId } from './site-writes.js';

export const WORK_PROPOSAL_REASONS = {
  decided: 'It is decided already.',
  nothingToFile: 'Nothing is waiting to be filed again.',
  outsideProduct: 'That project is not one of this product’s.',
} as const;

export interface SiteWorkProposalsDeps {
  readonly proposals: () => Pick<
    WorkItemProposals,
    'list' | 'get' | 'accept' | 'decline' | 'fileIt' | 'customerOf'
  >;
  readonly tickets: () => { of(proposalId: string): Promise<ProposalTicketFacts | null> };
  readonly org: () => Pick<IOrgDirectory, 'products'>;
  readonly receipts: IProductReceipts;
  readonly events: () => PlaceEvents;
}

type Act = 'accept' | 'decline' | 'file';

const offered: SiteControl = { offered: true };
const refused = (reason: string): SiteControl => ({ offered: false, reason });

export function policyAcceptKey(proposalId: string): string {
  return `policy:accept:${proposalId}`;
}

function destinationOf(proposal: WorkItemProposal): string | null {
  return proposal.projectId ?? proposal.fileInProjectId;
}

function offersOf(proposal: WorkItemProposal) {
  const pending = proposal.status === 'pending';
  const unfiled =
    proposal.status === 'accepted' && proposal.workItemId === null && proposal.filingError !== null;
  return {
    accept: pending ? offered : refused(WORK_PROPOSAL_REASONS.decided),
    decline: pending ? offered : refused(WORK_PROPOSAL_REASONS.decided),
    retry: unfiled ? offered : refused(WORK_PROPOSAL_REASONS.nothingToFile),
  };
}

function refusalOf(error: unknown): ControlRefused | null {
  if (!(error instanceof ProposalRefusedError)) return null;
  if (error.refusal === 'NOT_FOUND') return new ControlRefused('not_found');
  const message =
    error.refusal === 'NOT_ACCEPTED'
      ? WORK_PROPOSAL_REASONS.nothingToFile
      : WORK_PROPOSAL_REASONS.decided;
  return new ControlRefused('not_offered', message);
}

export class SiteWorkProposals {
  constructor(private readonly deps: SiteWorkProposalsDeps) {}

  async list(place: SiteScopePlace, viewer: Viewer): Promise<SiteWorkProposal[]> {
    const projects = new Set(await siteProjectsAt(this.deps.org(), place));
    const listed = await Promise.all(
      (['pending', 'accepted', 'declined'] as const).map((status) =>
        this.deps.proposals().list(place.customerId, status, viewer),
      ),
    );
    const mine = listed
      .flat()
      .map((entry) => entry.proposal)
      .filter((proposal) => {
        const destination = destinationOf(proposal);
        return destination !== null && projects.has(destination);
      });
    const ordered = mine.toSorted((a, b) => {
      const pendingFirst = Number(b.status === 'pending') - Number(a.status === 'pending');
      return pendingFirst === 0 ? b.createdAt.getTime() - a.createdAt.getTime() : pendingFirst;
    });
    return Promise.all(ordered.map((proposal) => this.view(place.customerId, proposal)));
  }

  async accept(
    place: SiteScopePlace,
    writer: SiteWriter,
    id: string,
    body: SiteWorkProposalAcceptBody,
    viewer: Viewer,
  ): Promise<SiteWorkProposal> {
    return this.act(
      place,
      writer,
      id,
      'accept',
      body.opId,
      body,
      async (proposal) => {
        const projects = new Set(await siteProjectsAt(this.deps.org(), place));
        if (body.projectId !== undefined && !projects.has(body.projectId))
          throw new ControlRefused('not_offered', WORK_PROPOSAL_REASONS.outsideProduct);
        await this.deps.proposals().accept(
          writer.actor,
          place.customerId,
          proposal.id,
          {
            ...(body.projectId !== undefined && { projectId: body.projectId }),
          },
          viewer,
        );
      },
      viewer,
    );
  }

  async decline(
    place: SiteScopePlace,
    writer: SiteWriter,
    id: string,
    body: SiteWorkProposalDeclineBody,
    viewer: Viewer,
  ): Promise<SiteWorkProposal> {
    return this.act(
      place,
      writer,
      id,
      'decline',
      body.opId,
      body,
      async (proposal) => {
        await this.deps
          .proposals()
          .decline(writer.actor, place.customerId, proposal.id, viewer, body.reason);
      },
      viewer,
    );
  }

  async retry(
    place: SiteScopePlace,
    writer: SiteWriter,
    id: string,
    body: SiteWorkProposalRetryBody,
    viewer: Viewer,
  ): Promise<SiteWorkProposal> {
    return this.act(
      place,
      writer,
      id,
      'file',
      body.opId,
      body,
      async (proposal) => {
        if (!offersOf(proposal).retry.offered)
          throw new ControlRefused('not_offered', WORK_PROPOSAL_REASONS.nothingToFile);
        await this.deps.proposals().fileIt(writer.actor, place.customerId, proposal.id, viewer);
      },
      viewer,
    );
  }

  async acceptAs(
    by: PersonActor,
    customerId: string,
    proposalId: string,
    projectIds: ReadonlySet<string>,
    viewer: Viewer,
  ): Promise<boolean> {
    const proposal = await this.deps.proposals().get(customerId, proposalId, viewer);
    const destination = destinationOf(proposal.proposal);
    if (proposal.proposal.status !== 'pending' || destination === null) return false;
    if (!projectIds.has(destination)) return false;
    try {
      await this.deps.proposals().accept(by, customerId, proposalId, {}, viewer);
    } catch (error) {
      if (refusalOf(error) !== null) return false;
      throw error;
    }
    this.changed(customerId, proposal.proposal, 'work_proposal.changed');
    return true;
  }

  async labelOf(place: SiteScopePlace, id: string, viewer: Viewer): Promise<string | null> {
    try {
      const proposal = await this.visible(place, id, viewer);
      return `Proposal “${proposal.draft.title}”`;
    } catch (error) {
      if (error instanceof ControlRefused) return null;
      throw error;
    }
  }

  async announce(
    customerId: string,
    proposalId: string,
    type: 'work_proposal.created' | 'work_proposal.changed',
    viewer: Viewer,
  ): Promise<void> {
    const { proposal } = await this.deps.proposals().get(customerId, proposalId, viewer);
    this.changed(customerId, proposal, type);
  }

  private async act(
    place: SiteScopePlace,
    writer: SiteWriter,
    id: string,
    act: Act,
    opId: string,
    body: object,
    run: (proposal: WorkItemProposal) => Promise<void>,
    viewer: Viewer,
  ): Promise<SiteWorkProposal> {
    const { customerId } = place;
    const receipt = {
      customerId,
      opId: siteOpId(writer, opId),
      by: writer.actor.sub,
      context: { act: `work_proposal.${act}`, productId: place.productId, id, body },
    };
    const replay = (await this.deps.receipts.get(customerId, receipt.opId)) !== null;
    const proposal = await this.visible(place, id, viewer);
    if (replay) {
      await this.deps.receipts.remember(receipt, null);
      return this.view(customerId, proposal);
    }
    try {
      await run(proposal);
    } catch (error) {
      throw refusalOf(error) ?? error;
    }
    const { proposal: after } = await this.deps.proposals().get(customerId, id, viewer);
    this.changed(customerId, after, 'work_proposal.changed');
    await this.deps.receipts.remember(receipt, true);
    return this.view(customerId, after);
  }

  private async visible(
    place: SiteScopePlace,
    id: string,
    viewer: Viewer,
  ): Promise<WorkItemProposal> {
    if ((await this.deps.proposals().customerOf(id)) !== place.customerId)
      throw new ControlRefused('not_found');
    const { proposal } = await this.deps.proposals().get(place.customerId, id, viewer);
    const projects = new Set(await siteProjectsAt(this.deps.org(), place));
    const destination = destinationOf(proposal);
    if (destination === null || !projects.has(destination)) throw new ControlRefused('not_found');
    return proposal;
  }

  private changed(
    customerId: string,
    proposal: WorkItemProposal,
    type: 'work_proposal.created' | 'work_proposal.changed',
  ): void {
    const destination = destinationOf(proposal);
    if (destination === null) return;
    this.deps.events().raise({
      customerId,
      productId: null,
      projectIds: [destination],
      permission: 'work.control',
      event: { type, id: proposal.id },
    });
  }

  private async view(customerId: string, proposal: WorkItemProposal): Promise<SiteWorkProposal> {
    const [facts, byPolicy] = await Promise.all([
      this.deps.tickets().of(proposal.id),
      this.deps.receipts.get(customerId, policyAcceptKey(proposal.id)),
    ]);
    return {
      id: proposal.id,
      status: proposal.status,
      kind: proposal.kind,
      title: proposal.draft.title,
      summary: facts?.summary ?? null,
      ticket: facts?.ticket ?? null,
      projectId: destinationOf(proposal) ?? '',
      proposedAt: proposal.createdAt.toISOString(),
      decidedAt: proposal.decidedAt?.toISOString() ?? null,
      byPolicy: byPolicy !== null,
      workItem:
        proposal.workItemId === null
          ? null
          : { id: proposal.workItemId, number: proposal.workItemRef ?? '' },
      filingFailed: proposal.filingError !== null,
      ...offersOf(proposal),
    };
  }
}

let implementation: SiteWorkProposals | undefined;

export function registerSiteWorkProposals(service: SiteWorkProposals): void {
  implementation = service;
}

export function getSiteWorkProposals(): SiteWorkProposals {
  if (!implementation) throw new Error('SiteWorkProposals not wired');
  return implementation;
}

export function resetSiteWorkProposals(): void {
  implementation = undefined;
}
