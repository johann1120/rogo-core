// Proposed work items (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.3): the one way a
// bot starts work. A System or an editor's person proposes a draft; it is inert until a person
// accepts it on the Work items page. Rogo files it as that person, with the proposer as
// reporter. As `FindingDecisions` does for a finding, the accept is written before the filing, and
// an accept whose filing did not finish keeps no work item until a person files it again ("File
// it") — never on its own.
//
// A customer's System proposes into its own customer, as `work_item_create` files; an operations
// System (no customer) into the customer its row names (`proposesForCustomerId`, on the actor —
// this feature never reads identity). One proposal per System and key: a pending key answers that
// proposal, an accepted one answers it with its work item (a new change takes a new key), and a
// declined one is refused until a person reconsiders it. A person's keys and own list are scoped
// to the customer selected by the guard.
//
// A decision on a System proposal signals that System; person proposals write no hook signal. An
// accept and a decline write `work.signal.proposal_decided` to the signal outbox in the decision's
// transaction (the store writes the row built here), and the filing of an accept's work item —
// right after the accept, or later through File it — writes a second one naming the work item.
// One per cause: `proposal_decided:<proposalId>:<decision>`, and
// `proposal_decided:<proposalId>:accepted:<workItemId>` for the filing, so a filing finished twice
// signals once. Once a decision or a filing has written its row, `relay` publishes it — the
// work signals' relay, so the System hears of it now, not at the next sweep or boot; its failure
// is logged and costs the decision nothing (the sweep and boot publish what it left).

import { randomUUID } from 'node:crypto';

import {
  type ProposalProposerIdentity,
  schemaIssueList,
  type WorkItemInput,
  type WorkItemProblem,
  type WorkItemProposalDraft,
  type WorkItemProposalKind,
  type WorkItemProposalListStatus,
  type WorkItemProposalStatus,
  type WorkSignalDecision,
  type WorkSignalProposalCreatedData,
  type WorkSignalProposalDecidedData,
  type WorkSignalType,
  workItemInputSchema,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { getChangeRequestGateway } from '../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import { getActors } from '../../../organization/core/ports/Actors.port.js';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { NewSignal } from '../../../platform/core/agent-signals/SignalOutbox.port.js';
import { withRunContext } from '../../../run-context.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { PersonActor, ToolCaller } from '../../../shared/core/domain/actor.js';
import { authorOf } from '../../../shared/core/domain/tool-caller.js';
import { withOtherFields } from '../domain/other-fields.js';
import { filesNamedBy } from '../ports/Attachments.port.js';
import { getWorkItemCreator } from '../ports/WorkItemCreator.port.js';
import {
  type CapturedProposalIdea,
  type FiledProposal,
  type LinkedProposal,
  type ListedProposal,
  ProposalRefusedError,
  type ProposeInput,
  type WorkItemProposal,
  type WorkItemProposals,
} from '../ports/WorkItemProposals.port.js';
import { WorkItemProblemsError } from './errors.js';
import { kindRules } from './kinds.js';
import { logWorkItem } from './log.js';
import { getWorkItemLog } from './ports/WorkItemLog.port.js';
import type { WorkItemProposalStore } from './ports/WorkItemProposalStore.port.js';
import { holdFiles, holdFilesAgain, releaseFiles } from './proposal-files.js';
import { validateWorkItem } from './validation.js';
import { createProblems } from './work-item-service.js';

export interface WorkItemProposalsDeps {
  store: WorkItemProposalStore;
  // Composition supplies Product's capture command; work-tracking knows only this narrow seam.
  captureIdea?: (
    input: {
      customerId: string;
      projectId: string;
      title: string;
      body: string;
      fileIds: string[];
      opId: string;
      by: string;
    },
    viewer: Viewer,
  ) => Promise<CapturedProposalIdea>;
  // Immutable capture receipts make accepted ideas visible after refresh/restart, without writing on reads.
  capturedIdea?: (customerId: string, opId: string) => Promise<CapturedProposalIdea | null>;
  // Composition supplies Product's work creation for a proposal that names `fileInProjectId`: the
  // work item is created, linked to the project's product and its intake started. Calling it
  // again with the same `opId` answers the same work item.
  fileWork?: (
    input: {
      customerId: string;
      projectId: string;
      draft: WorkItemInput;
      opId: string;
      by: string;
    },
    viewer: Viewer,
  ) => Promise<{ id: string; displayNumber: string }>;
  // Where a person opens a proposal: `<WEB_ORIGIN>/work-item-proposals/<id>`.
  linkOf: (id: string) => string;
  // A filing that did not finish, for the log.
  warn?: (fields: Record<string, unknown>, message: string) => void;
  // Publishes the `work.signal.*` rows not yet published (the work signals' relay), after a
  // decision or a filing wrote one. Left out, the rows wait for the sweep or boot.
  relay?: () => Promise<unknown>;
  now?: () => Date;
  newId?: () => string;
}

// The draft as it is kept: a field its kind does not take moved into the description under
// "Other fields" (`withOtherFields`), the fields left unset dropped.
function draftOf(kind: WorkItemProposalKind, draft: WorkItemProposalDraft): WorkItemProposalDraft {
  const given = Object.fromEntries(
    Object.entries(draft).filter(([, value]) => value !== undefined),
  );
  return withOtherFields(kind, given) as WorkItemProposalDraft;
}

function problemsOfParse(error: { issues: readonly { path: PropertyKey[]; message: string }[] }) {
  return schemaIssueList(error, { root: '' }).map(({ path, message }) => ({
    field: path,
    message,
  }));
}

const PROPOSAL_DECIDED: WorkSignalType = 'work.signal.proposal_decided';
const PROPOSAL_CREATED: WorkSignalType = 'work.signal.proposal_created';

// A proposal's narrative line (run-logging 13.1): no work item yet, so the proposal names it; the
// filing's line is the work item's (`work_item.proposal.filed`).
function logProposal(proposal: WorkItemProposal, message: string): void {
  withRunContext({ customerId: proposal.customerId }, () => {
    getWorkItemLog().info(
      {
        proposalId: proposal.id,
        key: proposal.key,
        kind: proposal.kind,
        proposer: proposal.proposer.kind,
      },
      message,
    );
  });
}

// "Rogo ops bots · models".
function reporterOf(systemName: string, proposedBy: string | null): string {
  return (proposedBy === null ? systemName : `${systemName} · ${proposedBy}`).slice(0, 255);
}

export function proposalIdeaBody(proposal: WorkItemProposal): string {
  const rules = kindRules(proposal.kind);
  const labels = new Map(
    [
      ...rules.ownText,
      ...rules.settled,
      ...(rules.firstDoneWhen === null ? [] : [rules.firstDoneWhen]),
      { field: 'acceptanceCriteria', label: 'Done when' },
    ].map((field) => [field.field, field.label]),
  );
  const sections = Object.entries(proposal.draft)
    .filter(
      ([key, value]) =>
        key !== 'title' &&
        key !== 'description' &&
        key !== 'attachmentIds' &&
        value !== undefined &&
        value !== '',
    )
    .map(([key, value]) => `## ${labels.get(key) ?? key}\n\n${String(value)}`);
  return [proposal.draft.description, ...sections, `## Why\n\n${proposal.rationale}`].join('\n\n');
}

export class WorkItemProposalsService implements WorkItemProposals {
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(private readonly deps: WorkItemProposalsDeps) {
    this.now = deps.now ?? (() => new Date());
    this.newId = deps.newId ?? (() => randomUUID());
  }

  async propose(caller: ToolCaller, input: ProposeInput, viewer: Viewer): Promise<LinkedProposal> {
    const customerId = this.proposalsCustomerOf(caller);
    const proposer = authorOf(caller);
    const existing = await this.deps.store.byKey(proposer, customerId, input.key);
    if (existing !== null) return this.again(existing);
    const projectId =
      input.changeRequestId === undefined
        ? null
        : await this.projectOfChangeRequest(customerId, input.changeRequestId, viewer);
    if (input.changeRequestId !== undefined && projectId === null) {
      throw new ProposalRefusedError(
        'OUTSIDE_CUSTOMER',
        'The change request is not one of the customer’s.',
      );
    }
    const draft = draftOf(input.kind, input.draft);
    await this.checkDraft(customerId, input.kind, draft);
    if (input.fileInProjectId !== undefined) {
      await this.requireCustomerProject(customerId, [input.fileInProjectId]);
    }
    const fresh = {
      id: this.newId(),
      customerId,
      proposer,
      proposedBy: input.proposedBy ?? null,
      key: input.key,
      kind: input.kind,
      draft,
      rationale: input.rationale,
      changeRequestId: input.changeRequestId ?? null,
      fileInProjectId: input.fileInProjectId ?? null,
    };
    await holdFiles(fresh, viewer);
    const added = await this.deps.store.add(fresh, this.createdSignal(fresh));
    if (added !== null) {
      logProposal(added, 'work_item.proposal.proposed');
      await this.relayed();
      return this.linked(added);
    }
    await releaseFiles(fresh.id);
    // Another call proposed the key first.
    const raced = await this.deps.store.byKey(proposer, customerId, input.key);
    if (raced === null) throw new Error(`proposal ${input.key} vanished after a unique violation`);
    return this.again(raced);
  }

  async byKey(caller: ToolCaller, key: string): Promise<LinkedProposal | null> {
    const found = await this.deps.store.byKey(
      authorOf(caller),
      caller.kind === 'system' ? '' : this.proposalsCustomerOf(caller),
      key,
    );
    return found === null ? null : this.linked(found);
  }

  async listFor(
    caller: ToolCaller,
    query: { status?: WorkItemProposalStatus; limit: number },
  ): Promise<LinkedProposal[]> {
    const rows = await this.deps.store.ofProposer(
      authorOf(caller),
      caller.kind === 'system' ? '' : this.proposalsCustomerOf(caller),
      query,
    );
    return rows.map((row) => this.linked(row));
  }

  async ofChangeRequest(
    changeRequestId: string,
    viewer: Viewer,
  ): Promise<{ customerId: string | null; proposals: ListedProposal[] } | null> {
    const [summary] = await getChangeRequestGateway().summaries([changeRequestId], viewer);
    if (summary === undefined) return null;
    const customerId = await getOrgDirectory().customerOfRepository(summary.repositoryId);
    if (customerId === null) return { customerId, proposals: [] };
    const rows = await this.deps.store.ofChangeRequest(customerId, changeRequestId);
    return { customerId, proposals: await this.listed(rows, viewer) };
  }

  async list(
    customerId: string,
    status: WorkItemProposalListStatus,
    viewer: Viewer,
  ): Promise<ListedProposal[]> {
    const listed = await this.listed(await this.deps.store.ofCustomer(customerId, status), viewer);
    return status === 'open' ? listed.filter((row) => row.idea === undefined) : listed;
  }

  async get(customerId: string, id: string, viewer: Viewer): Promise<ListedProposal> {
    return this.listedOne(await this.ownedOrThrow(customerId, id), viewer);
  }

  async ofWorkItem(
    customerId: string,
    workItemId: string,
    viewer: Viewer,
  ): Promise<ListedProposal | null> {
    const proposal = await this.deps.store.byWorkItem(workItemId);
    if (proposal?.customerId !== customerId) return null;
    return this.listedOne(proposal, viewer);
  }

  async customerOf(id: string): Promise<string | null> {
    const proposal = await this.deps.store.get(id);
    return proposal?.customerId ?? null;
  }

  async accept(
    person: PersonActor,
    customerId: string,
    id: string,
    options: { projectId?: string },
    viewer: Viewer,
  ): Promise<FiledProposal> {
    const proposal = await this.ownedOrThrow(customerId, id);
    this.refuseUnlessPending(proposal);
    const projectIds = await this.acceptProjects(proposal, options.projectId, viewer);
    const capturesIdea = this.capturesIdea(proposal);
    const input = capturesIdea ? null : await this.workItemInputOf(proposal, projectIds, viewer);
    if (capturesIdea || proposal.fileInProjectId !== null) {
      await this.requireCustomerProject(customerId, projectIds);
    }
    const decidedAt = this.now();
    const accepted = await this.deps.store.accept(
      id,
      { decidedBy: person.sub, decidedAt, projectId: projectIds[0] ?? null },
      this.decidedSignal(proposal, 'accepted', null, decidedAt),
    );
    if (accepted === null) {
      // Another person decided it between the read and the write.
      this.refuseUnlessPending(await this.ownedOrThrow(customerId, id));
      throw new ProposalRefusedError('NOT_PENDING', 'The proposal was decided meanwhile.');
    }
    logProposal(accepted, 'work_item.proposal.accepted');
    // The accept's row is written; the filing's, when it landed. One relay publishes both.
    const filed =
      input === null
        ? await this.capture(accepted, person, viewer)
        : await this.file(accepted, input, person, viewer);
    await this.relayed();
    return filed;
  }

  async fileIt(
    person: PersonActor,
    customerId: string,
    id: string,
    viewer: Viewer,
  ): Promise<FiledProposal> {
    const proposal = await this.ownedOrThrow(customerId, id);
    if (proposal.status !== 'accepted') {
      throw new ProposalRefusedError('NOT_ACCEPTED', 'Only an accepted proposal is filed.');
    }
    if (this.capturesIdea(proposal) && proposal.workItemId === null)
      return this.capture(proposal, person, viewer);
    if (proposal.workItemId !== null) {
      return {
        proposal: await this.listedOne(proposal, viewer),
        workItem: { id: proposal.workItemId, displayNumber: proposal.workItemRef ?? '' },
        filingError: null,
      };
    }
    const input = await this.workItemInputOf(
      proposal,
      proposal.projectId === null ? [] : [proposal.projectId],
      viewer,
    );
    const filed = await this.file(proposal, input, person, viewer);
    if (filed.workItem !== null) await this.relayed();
    return filed;
  }

  async decline(
    person: PersonActor,
    customerId: string,
    id: string,
    viewer: Viewer,
    note?: string,
  ): Promise<ListedProposal> {
    const proposal = await this.ownedOrThrow(customerId, id);
    this.refuseUnlessPending(proposal);
    const decidedAt = this.now();
    const declined = await this.deps.store.decline(
      id,
      {
        decidedBy: person.sub,
        decidedAt,
        note: note === undefined || note.trim() === '' ? null : note.trim(),
      },
      this.decidedSignal(proposal, 'declined', null, decidedAt),
    );
    if (declined === null) {
      this.refuseUnlessPending(await this.ownedOrThrow(customerId, id));
      throw new ProposalRefusedError('NOT_PENDING', 'The proposal was decided meanwhile.');
    }
    logProposal(declined, 'work_item.proposal.declined');
    await this.released(id);
    await this.relayed();
    return this.listedOne(declined, viewer);
  }

  async reconsider(customerId: string, id: string, viewer: Viewer): Promise<ListedProposal> {
    const declined = await this.ownedOrThrow(customerId, id);
    if (declined.status === 'declined') await holdFilesAgain(declined);
    const pending = await this.deps.store.reconsider(id);
    if (pending === null) {
      throw new ProposalRefusedError('NOT_DECLINED', 'Only a declined proposal is reconsidered.');
    }
    logProposal(pending, 'work_item.proposal.reconsidered');
    return this.listedOne(pending, viewer);
  }

  // ── the parts ──

  // The relay after a row was written. Never throws: the decision stands, and the sweep and boot
  // publish what it did not.
  private async relayed(): Promise<void> {
    if (this.deps.relay === undefined) return;
    try {
      await this.deps.relay();
    } catch (error) {
      this.deps.warn?.({ err: error }, 'work_item_proposal.relay_failed');
    }
  }

  private async released(proposalId: string): Promise<void> {
    try {
      await releaseFiles(proposalId);
    } catch (error) {
      this.deps.warn?.({ proposalId, err: error }, 'work_item_proposal.files_release_failed');
    }
  }

  private proposalsCustomerOf(caller: ToolCaller): string {
    const customerId =
      caller.customerId ?? (caller.kind === 'system' ? caller.proposesForCustomerId : null) ?? null;
    if (customerId === null) {
      throw new ProposalRefusedError(
        'NO_PROPOSALS_CUSTOMER',
        caller.kind === 'system'
          ? `${caller.name} has no customer its proposals go to: set "Proposals go to" on the Systems page.`
          : 'Name a customer for this proposal.',
      );
    }
    return customerId;
  }

  // A key proposed before: pending or accepted, answered as it is; declined, refused.
  private again(existing: WorkItemProposal): LinkedProposal {
    if (existing.status === 'declined') {
      const why = existing.note === null ? '' : `: ${existing.note}`;
      throw new ProposalRefusedError(
        'DECLINED',
        `A person declined "${existing.key}"${why}. It is proposed again only once a person reconsiders it.`,
      );
    }
    return this.linked(existing);
  }

  private refuseUnlessPending(proposal: WorkItemProposal): void {
    if (proposal.status === 'accepted') {
      throw new ProposalRefusedError('ALREADY_ACCEPTED', 'The proposal was accepted already.');
    }
    if (proposal.status === 'declined') {
      throw new ProposalRefusedError(
        'NOT_PENDING',
        'The proposal was declined; reconsider it first.',
      );
    }
  }

  private async ownedOrThrow(customerId: string, id: string): Promise<WorkItemProposal> {
    const proposal = await this.deps.store.get(id);
    // Another customer's is not found, not forbidden: nothing crosses customers.
    if (proposal?.customerId !== customerId) {
      throw new ProposalRefusedError('NOT_FOUND', `No proposal ${id} for this customer.`);
    }
    return proposal;
  }

  // The project of the repository a change request of the customer is in; null when the change
  // request is not the customer's (or does not exist).
  private async projectOfChangeRequest(
    customerId: string,
    changeRequestId: string,
    viewer: Viewer,
  ): Promise<string | null> {
    const [summary] = await getChangeRequestGateway().summaries([changeRequestId], viewer);
    if (summary === undefined) return null;
    const repositories = await getOrgDirectory().repositoriesOfCustomer(customerId);
    return repositories.find((r) => r.id === summary.repositoryId)?.projectId ?? null;
  }

  private async projectsOfChangeRequest(
    customerId: string,
    changeRequestId: string | null,
    viewer: Viewer,
  ): Promise<string[]> {
    if (changeRequestId === null) return [];
    const projectId = await this.projectOfChangeRequest(customerId, changeRequestId, viewer);
    return projectId === null ? [] : [projectId];
  }

  // On propose: the draft as the form's input, project aside (a bot's draft names none).
  private async checkDraft(
    customerId: string,
    kind: WorkItemProposalKind,
    draft: WorkItemProposalDraft,
  ): Promise<void> {
    const customer = await getOrgDirectory().customer(customerId);
    if (customer === null) {
      throw new ProposalRefusedError(
        'NO_PROPOSALS_CUSTOMER',
        `The customer proposals go to (${customerId}) is not one Rogo knows.`,
      );
    }
    const parsed = workItemInputSchema.safeParse({
      ...draft,
      kind,
      customerId,
      clientId: customer.clientId,
      projectIds: [],
      status: 'todo',
    });
    const problems: WorkItemProblem[] = parsed.success
      ? validateWorkItem(parsed.data, kindRules(kind))
      : problemsOfParse(parsed.error);
    const kept = problems.filter((p) => p.field !== 'projectIds');
    if (kept.length > 0) throw new WorkItemProblemsError(kept);
  }

  // On accept and File it: the work item the draft is filed as, checked as a create is.
  private async workItemInputOf(
    proposal: WorkItemProposal,
    projectIds: string[],
    viewer: Viewer,
  ): Promise<WorkItemInput> {
    const customer = await getOrgDirectory().customer(proposal.customerId);
    const name = await this.proposerName(proposal.proposer);
    const parsed = workItemInputSchema.safeParse({
      ...proposal.draft,
      kind: proposal.kind,
      customerId: proposal.customerId,
      clientId: customer?.clientId,
      projectIds,
      status: 'todo',
      reporter:
        proposal.proposer.kind === 'person'
          ? proposal.proposer.sub
          : reporterOf(name, proposal.proposedBy),
    });
    if (!parsed.success) throw new WorkItemProblemsError(problemsOfParse(parsed.error));
    const problems = await createProblems(parsed.data, viewer);
    if (problems.length > 0) throw new WorkItemProblemsError(problems);
    return parsed.data;
  }

  // The project an accept files in: the person's pick, else the one the proposal names, else its
  // change request's.
  private async acceptProjects(
    proposal: WorkItemProposal,
    picked: string | undefined,
    viewer: Viewer,
  ): Promise<string[]> {
    if (picked !== undefined) return [picked];
    if (proposal.fileInProjectId !== null) return [proposal.fileInProjectId];
    return this.projectsOfChangeRequest(proposal.customerId, proposal.changeRequestId, viewer);
  }

  // A System's accepted proposal becomes a captured idea, unless the proposal names the project
  // it is filed in: that one is filed as a work item.
  private capturesIdea(proposal: WorkItemProposal): boolean {
    return (
      proposal.proposer.kind === 'system' &&
      proposal.fileInProjectId === null &&
      this.deps.captureIdea !== undefined
    );
  }

  // The work item an accepted proposal is filed as. One that names `fileInProjectId` goes through
  // the composition's `fileWork` under the proposal's own operation id and its acceptor, so a
  // filing asked for twice answers one work item.
  private async createWorkItem(
    proposal: WorkItemProposal,
    input: WorkItemInput,
    person: PersonActor,
    viewer: Viewer,
  ): Promise<{ id: string; displayNumber: string }> {
    const projectId = input.projectIds[0];
    if (
      proposal.fileInProjectId === null ||
      this.deps.fileWork === undefined ||
      projectId === undefined
    ) {
      return getWorkItemCreator().create(input, person, randomUUID(), viewer);
    }
    return this.deps.fileWork(
      {
        customerId: proposal.customerId,
        projectId,
        draft: input,
        opId: `proposal:${proposal.id}`,
        by: proposal.decidedBy ?? person.sub,
      },
      viewer,
    );
  }

  private async requireCustomerProject(customerId: string, projectIds: string[]): Promise<void> {
    const products = await getOrgDirectory().products(customerId);
    const projectId = projectIds[0];
    if (
      projectId === undefined ||
      !products.some((product) => product.projects.some((project) => project.id === projectId))
    ) {
      throw new WorkItemProblemsError([
        { field: 'projectIds', message: 'Pick a project in this customer.' },
      ]);
    }
  }

  private async capture(
    proposal: WorkItemProposal,
    person: PersonActor,
    viewer: Viewer,
  ): Promise<FiledProposal> {
    try {
      if (this.deps.captureIdea === undefined || proposal.projectId === null)
        throw new Error('Pick a project for the captured idea.');
      const captured = await this.deps.captureIdea(
        {
          customerId: proposal.customerId,
          projectId: proposal.projectId,
          title: proposal.draft.title,
          body: proposalIdeaBody(proposal),
          fileIds: filesNamedBy(proposal.draft),
          opId: proposal.id,
          by: proposal.decidedBy ?? person.sub,
        },
        viewer,
      );
      await this.released(proposal.id);
      const idea = { id: captured.id, title: captured.title };
      const listed = await this.listedOne(proposal, viewer);
      return {
        proposal: { ...listed, proposal: { ...listed.proposal, filingError: null }, idea },
        idea,
        workItem: null,
        filingError: null,
      };
    } catch (error) {
      const filingError = errorMessage(error);
      this.deps.warn?.(
        { proposalId: proposal.id, err: error },
        'work_item_proposal.capture_failed',
      );
      await this.deps.store.setFilingError(proposal.id, filingError);
      const current = await this.ownedOrThrow(proposal.customerId, proposal.id);
      return { proposal: await this.listedOne(current, viewer), workItem: null, filingError };
    }
  }

  // Files the accepted proposal's work item as the person. A failure leaves it accepted with no
  // work item and the reason on it: the page offers File it, and nothing files it again on its own.
  private async file(
    proposal: WorkItemProposal,
    input: WorkItemInput,
    person: PersonActor,
    viewer: Viewer,
  ): Promise<FiledProposal> {
    try {
      const created = await this.createWorkItem(proposal, input, person, viewer);
      const workItem = { id: created.id, ref: created.displayNumber };
      const linked = await this.deps.store.linkWorkItem(
        proposal.id,
        workItem,
        this.decidedSignal(proposal, 'accepted', workItem, this.now()),
      );
      logWorkItem(
        created.id,
        'work_item.proposal.filed',
        { proposalId: proposal.id },
        { customerId: proposal.customerId },
      );
      await this.released(proposal.id);
      const current = linked ?? (await this.deps.store.get(proposal.id)) ?? proposal;
      return {
        proposal: await this.listedOne(current, viewer),
        workItem: { id: created.id, displayNumber: created.displayNumber },
        filingError: null,
      };
    } catch (error) {
      this.deps.warn?.({ proposalId: proposal.id, err: error }, 'work_item_proposal.filing_failed');
      const filingError = errorMessage(error);
      // Kept on the proposal, so the page says it after a refresh too
      // (failures-always-visible 1.4); File it landing clears it.
      await this.deps.store.setFilingError(proposal.id, filingError);
      const current = (await this.deps.store.get(proposal.id)) ?? proposal;
      return { proposal: await this.listedOne(current, viewer), workItem: null, filingError };
    }
  }

  // The `work.signal.proposal_decided` row of a decision, or of an accept's filing: ids, the
  // decision and the work item's number — no draft text (rule.bot-hooks-signed-and-scoped).
  private createdSignal(proposal: {
    id: string;
    customerId: string;
    proposer: ProposalProposerIdentity;
    key: string;
    fileInProjectId: string | null;
  }): NewSignal | null {
    if (proposal.proposer.kind === 'person') return null;
    const id = this.newId();
    const causeKey = `proposal_created:${proposal.id}`;
    const data: WorkSignalProposalCreatedData = {
      signalId: id,
      customerId: proposal.customerId,
      causeKey,
      proposalId: proposal.id,
      proposalKey: proposal.key,
      fileInProjectId: proposal.fileInProjectId,
      systemId: proposal.proposer.id,
    };
    return {
      id,
      type: PROPOSAL_CREATED,
      subject: { kind: 'work_item_proposal', id: proposal.id },
      changeRequestId: null,
      customerId: proposal.customerId,
      causeKey,
      data,
      at: this.now(),
    };
  }

  private decidedSignal(
    proposal: WorkItemProposal,
    decision: WorkSignalDecision,
    workItem: { id: string; ref: string } | null,
    at: Date,
  ): NewSignal | null {
    if (proposal.proposer.kind === 'person') return null;
    const id = this.newId();
    const causeKey = [
      'proposal_decided',
      proposal.id,
      decision,
      ...(workItem === null ? [] : [workItem.id]),
    ].join(':');
    const data: WorkSignalProposalDecidedData = {
      signalId: id,
      customerId: proposal.customerId,
      causeKey,
      proposalId: proposal.id,
      proposalKey: proposal.key,
      decision,
      workItemId: workItem?.id ?? null,
      workItemNumber: workItem?.ref ?? null,
      systemId: proposal.proposer.id,
    };
    return {
      id,
      type: PROPOSAL_DECIDED,
      subject: { kind: 'work_item_proposal', id: proposal.id },
      changeRequestId: null,
      customerId: proposal.customerId,
      causeKey,
      data,
      at,
    };
  }

  private linked(proposal: WorkItemProposal): LinkedProposal {
    return { proposal, link: this.deps.linkOf(proposal.id) };
  }

  private async proposerName(proposer: ProposalProposerIdentity): Promise<string> {
    if (proposer.kind === 'person') return proposer.sub;
    const names = await getActors().names([proposer.id]);
    return names.get(proposer.id) ?? proposer.id;
  }

  private async listedOne(proposal: WorkItemProposal, viewer: Viewer): Promise<ListedProposal> {
    const [listed] = await this.listed([proposal], viewer);
    if (listed === undefined) throw new Error('listed() answers one per proposal');
    return listed;
  }

  // With the System's name and the change request's number, read once for the lot.
  private async listed(proposals: WorkItemProposal[], viewer: Viewer): Promise<ListedProposal[]> {
    if (proposals.length === 0) return [];
    const names = await getActors().names(
      proposals.flatMap((p) => (p.proposer.kind === 'system' ? [p.proposer.id] : [])),
    );
    const crIds = [
      ...new Set(proposals.flatMap((p) => (p.changeRequestId === null ? [] : [p.changeRequestId]))),
    ];
    const summaries =
      crIds.length === 0 ? [] : await getChangeRequestGateway().summaries(crIds, viewer);
    const refs = new Map(summaries.map((s) => [s.id, s.displayNumber]));
    return Promise.all(
      proposals.map(async (stored) => {
        const idea =
          stored.status === 'accepted' && this.capturesIdea(stored)
            ? ((await this.deps.capturedIdea?.(stored.customerId, stored.id)) ?? null)
            : null;
        const proposal = idea === null ? stored : { ...stored, filingError: null };
        return {
          ...(idea === null ? {} : { idea }),
          ...(this.capturesIdea(proposal) ? { captureAsIdea: true as const } : {}),
          ...this.linked(proposal),
          proposer:
            proposal.proposer.kind === 'person'
              ? proposal.proposer
              : {
                  ...proposal.proposer,
                  name: names.get(proposal.proposer.id) ?? proposal.proposer.id,
                },
          changeRequestRef:
            proposal.changeRequestId === null ? null : (refs.get(proposal.changeRequestId) ?? null),
        };
      }),
    );
  }
}
