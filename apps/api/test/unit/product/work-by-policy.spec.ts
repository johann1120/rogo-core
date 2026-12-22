import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import type { WorkflowEvent } from '../../../src/change-requests/core/domain/workflow.js';
import {
  IntakeActionError,
  type IntakeFacts,
} from '../../../src/change-requests/core/ports/IntakeActions.port.js';
import { WorkPolicyConsumer } from '../../../src/infrastructure/work-policy-consumer.js';
import type { ProductWorkLink } from '../../../src/product/core/domain/types.js';
import { WorkByPolicy } from '../../../src/product/core/policy/work-by-policy.js';
import { FakeProductReceipts } from '../../../src/product/core/ports/__fakes__/FakeProductReceipts.js';
import { FakeProductWorkPolicy } from '../../../src/product/core/ports/__fakes__/FakeProductWorkPolicy.js';
import type {
  ChangeActOutcome,
  MemberChange,
} from '../../../src/product/core/ports/RequestWork.port.js';
import type {
  MemberFacts,
  RequestFacts,
} from '../../../src/product/core/site/request-control-rules.js';
import { pausedModes } from '../../../src/product/core/site/site-work-policy.js';
import { Viewer } from '../../../src/shared/core/domain/access-scope.js';
import type {
  ListedProposal,
  WorkItemProposal,
} from '../../../src/work-tracking/core/ports/WorkItemProposals.port.js';

const CUSTOMER = 'customer-1';
const PRODUCT = 'product-1';
const REQUEST = 'request-1';
const ITEM = 'item-1';
const OWNER = 'auth0|owner';
const INTAKE = 'intake-1';
const CR = 'cr-1';
const LINK: ProductWorkLink = {
  requestId: 'request-1',
  workItemId: 'item-1',
  customerId: 'customer-1',
  productId: 'product-1',
  projectId: 'project-1',
  areaIds: [],
  linkedAt: '2026-12-21T09:00:00.000Z',
  by: 'auth0|owner',
  version: 1,
};
const TICKET = 'ticket-1';
const PROPOSAL = 'proposal-1';

function proposalOf(change: Partial<WorkItemProposal> = {}): WorkItemProposal {
  return {
    id: PROPOSAL,
    customerId: CUSTOMER,
    status: 'pending',
    fileInProjectId: 'project-1',
    createdAt: new Date('2026-12-21T10:00:00.000Z'),
    ...change,
  } as WorkItemProposal;
}

function submitted(verdict: IntakeFacts['verdict'] = 'proceed'): MemberFacts {
  return {
    workItemId: ITEM,
    state: 'todo',
    intake: { id: INTAKE, status: 'submitted', verdict, submittedVersion: 3 },
    changes: [],
  };
}

function inReview(): MemberFacts {
  const change: MemberChange = {
    id: CR,
    lifecycle: 'waiting',
    built: true,
    reviewTicketId: TICKET,
    reviewOpenedAt: new Date('2026-12-21T12:00:00.000Z'),
    preview: null,
  };
  return { workItemId: ITEM, state: 'in_progress', intake: null, changes: [change] };
}

describe('WorkByPolicy', () => {
  let policy: FakeProductWorkPolicy;
  let receipts: FakeProductReceipts;
  let member: MemberFacts;
  let hold: RequestFacts['hold'];
  let access: Set<string>;
  let approve: Mock<(...args: unknown[]) => Promise<[]>>;
  let release: Mock<(...args: unknown[]) => Promise<ChangeActOutcome>>;
  let info: Mock<(...args: unknown[]) => void>;
  let warn: Mock<(...args: unknown[]) => void>;
  let linked: boolean;
  let proposal: WorkItemProposal;
  let acceptProposal: Mock<(...args: unknown[]) => Promise<boolean>>;

  const service = () =>
    new WorkByPolicy({
      policy,
      access: { holds: (by) => Promise.resolve(by !== null && access.has(by)) },
      requests: {
        facts: () => Promise.resolve({ requestId: REQUEST, members: [member], hold }),
      },
      links: {
        getAreas: () => Promise.resolve(linked ? LINK : null),
        ofProduct: () => Promise.resolve([LINK]),
      },
      intake: () => ({
        read: () =>
          Promise.resolve({
            id: INTAKE,
            workItemId: ITEM,
            status: member.intake?.status ?? 'reading',
            verdict: member.intake?.verdict ?? null,
          } as IntakeFacts),
        approve,
      }),
      changes: { release },
      ownerOfChange: (id) =>
        Promise.resolve(id === CR ? { customerId: CUSTOMER, workItemId: ITEM } : null),
      proposals: () => ({
        get: () => Promise.resolve(listed()),
        list: (_customerId, status) =>
          Promise.resolve(proposal.status === status ? [listed()] : []),
      }),
      acceptProposal,
      org: () => ({
        products: () =>
          Promise.resolve([
            { id: PRODUCT, projects: [{ id: 'project-1' }, { id: 'project-2' }] },
            { id: 'product-2', projects: [{ id: 'project-9' }] },
          ] as never),
      }),
      receipts,
      log: { info, warn },
    });

  const listed = () => ({ proposal, link: '' }) as ListedProposal;

  const turnOn = async (mode: 'accept' | 'start' | 'release', by = OWNER) => {
    const current = await policy.of(CUSTOMER, PRODUCT);
    await policy.set({
      customerId: CUSTOMER,
      productId: PRODUCT,
      version: current.version,
      accept: mode === 'accept' ? 'auto' : current.accept,
      start: mode === 'start' ? 'auto' : current.start,
      release: mode === 'release' ? 'auto' : current.release,
      by,
      at: new Date('2026-12-21T09:00:00.000Z'),
    });
  };

  beforeEach(() => {
    policy = new FakeProductWorkPolicy();
    receipts = new FakeProductReceipts();
    member = submitted();
    hold = null;
    access = new Set([OWNER]);
    linked = true;
    approve = vi.fn((..._args: unknown[]) => Promise.resolve([] as []));
    release = vi.fn((..._args: unknown[]) => Promise.resolve<ChangeActOutcome>({ done: true }));
    info = vi.fn();
    warn = vi.fn();
    proposal = proposalOf();
    acceptProposal = vi.fn((..._args: unknown[]) => Promise.resolve(true));
  });

  describe('accept: auto', () => {
    it('accepts a pending proposal filed in one of the product’s projects as the person who turned it on, once', async () => {
      await turnOn('accept');
      expect(await service().proposalCreated(CUSTOMER, PROPOSAL)).toBe('done');
      expect(acceptProposal).toHaveBeenCalledWith(
        { kind: 'person', sub: OWNER },
        CUSTOMER,
        PROPOSAL,
        new Set(['project-1', 'project-2']),
        expect.any(Viewer),
      );
      expect(await receipts.get(CUSTOMER, `policy:accept:${PROPOSAL}`)).not.toBeNull();
      expect(info).toHaveBeenCalledWith(
        expect.objectContaining({ byPolicy: true, mode: 'accept', proposalId: PROPOSAL }),
        'product.policy.accepted',
      );
      expect(await service().proposalCreated(CUSTOMER, PROPOSAL)).toBe('already_done');
      expect(acceptProposal).toHaveBeenCalledTimes(1);
    });

    it('leaves it to a person when accept is manual, the setter lost access, or it came before the policy', async () => {
      expect(await service().proposalCreated(CUSTOMER, PROPOSAL)).toBe('manual');
      await turnOn('accept');
      proposal = proposalOf({ createdAt: new Date('2026-12-21T08:00:00.000Z') });
      expect(await service().proposalCreated(CUSTOMER, PROPOSAL)).toBe('before_policy');
      proposal = proposalOf();
      access.clear();
      expect(await service().proposalCreated(CUSTOMER, PROPOSAL)).toBe('setter_without_access');
      expect(acceptProposal).not.toHaveBeenCalled();
    });

    it('ignores a decided proposal, one with no project, and one of another product', async () => {
      await turnOn('accept');
      proposal = proposalOf({ status: 'declined' });
      expect(await service().proposalCreated(CUSTOMER, PROPOSAL)).toBe('not_due');
      proposal = proposalOf({ fileInProjectId: null });
      expect(await service().proposalCreated(CUSTOMER, PROPOSAL)).toBe('not_due');
      proposal = proposalOf({ fileInProjectId: 'project-9' });
      expect(await service().proposalCreated(CUSTOMER, PROPOSAL)).toBe('manual');
      expect(acceptProposal).not.toHaveBeenCalled();
    });

    it('keeps a refused accept pending, and the sweep accepts it later', async () => {
      await turnOn('accept');
      acceptProposal.mockResolvedValueOnce(false);
      expect(await service().proposalCreated(CUSTOMER, PROPOSAL)).toBe('refused');
      expect(await receipts.get(CUSTOMER, `policy:accept:${PROPOSAL}`)).toBeNull();
      await service().sweep();
      expect(acceptProposal).toHaveBeenCalledTimes(2);
      expect(await receipts.get(CUSTOMER, `policy:accept:${PROPOSAL}`)).not.toBeNull();
    });
  });

  describe('start: auto', () => {
    it('approves a submitted proceed intake as the person who turned it on, once, recorded as by policy', async () => {
      await turnOn('start');
      expect(await service().intakeChanged(CUSTOMER, INTAKE)).toBe('done');
      expect(approve).toHaveBeenCalledWith(INTAKE, CUSTOMER, { version: 3 }, OWNER);
      const receipt = await receipts.get(CUSTOMER, `policy:start:${INTAKE}:3`);
      expect(receipt).not.toBeNull();
      expect(info).toHaveBeenCalledWith(
        expect.objectContaining({ byPolicy: true, mode: 'start', by: OWNER }),
        'product.policy.started',
      );
      expect(await service().intakeChanged(CUSTOMER, INTAKE)).toBe('already_done');
      expect(approve).toHaveBeenCalledTimes(1);
    });

    it('leaves it to a person when start is manual', async () => {
      expect(await service().intakeChanged(CUSTOMER, INTAKE)).toBe('manual');
      expect(approve).not.toHaveBeenCalled();
    });

    it.each([
      'needs_epic',
      'duplicate_of',
      'reject',
      'defer',
    ] as const)('leaves a %s verdict to a person', async (verdict) => {
      await turnOn('start');
      member = submitted(verdict);
      expect(await service().intakeChanged(CUSTOMER, INTAKE)).toBe('not_due');
      expect(approve).not.toHaveBeenCalled();
    });

    it('starts nothing on a draft, or while a submitted intake is being revised', async () => {
      await turnOn('start');
      member = {
        ...submitted(),
        intake: { id: INTAKE, status: 'drafting', verdict: null, submittedVersion: null },
      };
      expect(await service().intakeChanged(CUSTOMER, INTAKE)).toBe('not_due');
      member = {
        ...submitted(),
        intake: { id: INTAKE, status: 'drafting', verdict: 'proceed', submittedVersion: 3 },
      };
      expect(await service().intakeChanged(CUSTOMER, INTAKE)).toBe('not_due');
      expect(approve).not.toHaveBeenCalled();
    });

    it('does not start a request the product owner holds', async () => {
      await turnOn('start');
      hold = { heldBy: OWNER, heldAt: new Date('2026-12-21T10:00:00.000Z'), paused: [] };
      expect(await service().intakeChanged(CUSTOMER, INTAKE)).toBe('held');
      expect(approve).not.toHaveBeenCalled();
    });

    it('does nothing for a work item outside every product', async () => {
      await turnOn('start');
      linked = false;
      expect(await service().intakeChanged(CUSTOMER, INTAKE)).toBe('not_in_product');
    });

    it('waits for a person when the setter no longer holds work.control, and the settings say start is paused', async () => {
      await turnOn('start');
      access.clear();
      expect(await service().intakeChanged(CUSTOMER, INTAKE)).toBe('setter_without_access');
      expect(approve).not.toHaveBeenCalled();
      expect(info).toHaveBeenCalledWith(
        expect.objectContaining({ mode: 'start', by: OWNER }),
        'product.policy.paused',
      );
      const paused = await pausedModes(await policy.of(CUSTOMER, PRODUCT), {
        holds: (by) => Promise.resolve(by !== null && access.has(by)),
      });
      expect(paused).toEqual(['start']);
    });

    it('records nothing when the approval is refused, so the sweep tries again', async () => {
      await turnOn('start');
      approve.mockRejectedValueOnce(new IntakeActionError('STALE_VERSION', 409, 'moved'));
      expect(await service().intakeChanged(CUSTOMER, INTAKE)).toBe('refused');
      expect(await receipts.get(CUSTOMER, `policy:start:${INTAKE}:3`)).toBeNull();
      await service().sweep();
      expect(approve).toHaveBeenCalledTimes(2);
      expect(await receipts.get(CUSTOMER, `policy:start:${INTAKE}:3`)).not.toBeNull();
    });

    it('lets an unexpected failure through to its caller', async () => {
      await turnOn('start');
      approve.mockRejectedValueOnce(new Error('down'));
      await expect(service().intakeChanged(CUSTOMER, INTAKE)).rejects.toThrow('down');
    });
  });

  describe('release: auto', () => {
    beforeEach(() => {
      member = inReview();
    });

    it('approves the integration_review ticket as the person who turned it on, once', async () => {
      await turnOn('release');
      expect(await service().ticketOpened(CR)).toBe('done');
      expect(release).toHaveBeenCalledWith(CR, TICKET, OWNER);
      expect(info).toHaveBeenCalledWith(
        expect.objectContaining({ byPolicy: true, mode: 'release' }),
        'product.policy.released',
      );
      expect(await service().ticketOpened(CR)).toBe('already_done');
      expect(release).toHaveBeenCalledTimes(1);
    });

    it('leaves the release to a person when it is manual, held, or the setter lost access', async () => {
      expect(await service().ticketOpened(CR)).toBe('manual');
      await turnOn('release');
      hold = { heldBy: OWNER, heldAt: new Date('2026-12-21T10:00:00.000Z'), paused: [] };
      expect(await service().ticketOpened(CR)).toBe('held');
      hold = null;
      access.clear();
      expect(await service().ticketOpened(CR)).toBe('setter_without_access');
      expect(release).not.toHaveBeenCalled();
    });

    it('leaves a ticket opened before release was turned on to a person', async () => {
      await turnOn('release');
      const early: MemberChange = {
        id: CR,
        lifecycle: 'waiting',
        built: true,
        reviewTicketId: TICKET,
        reviewOpenedAt: new Date('2026-12-21T08:00:00.000Z'),
        preview: null,
      };
      member = { ...inReview(), changes: [early] };
      expect(await service().ticketOpened(CR)).toBe('before_policy');
      await service().sweep();
      expect(release).not.toHaveBeenCalled();
    });

    it('ignores a change request of no request, and one not in review', async () => {
      await turnOn('release');
      expect(await service().ticketOpened('cr-other')).toBe('not_in_product');
      member = submitted();
      expect(await service().ticketOpened(CR)).toBe('not_due');
    });

    it('records nothing when the ticket answer is refused', async () => {
      await turnOn('release');
      release.mockResolvedValueOnce({ done: false, reason: 'It cannot be done right now.' });
      expect(await service().ticketOpened(CR)).toBe('refused');
      expect(await receipts.get(CUSTOMER, `policy:release:${TICKET}`)).toBeNull();
    });

    it('releases on the sweep what no event announced', async () => {
      await turnOn('release');
      await service().sweep();
      expect(release).toHaveBeenCalledWith(CR, TICKET, OWNER);
    });
  });

  it('logs a failing item on the sweep and goes on', async () => {
    await turnOn('start');
    approve.mockRejectedValueOnce(new Error('down'));
    await service().sweep();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ workItemId: ITEM, mode: 'start' }),
      'product.policy.sweep_item_failed',
    );
  });
});

function event(type: string, data: Record<string, unknown> = {}): WorkflowEvent {
  return {
    eventId: 'event-1',
    type,
    changeRequestId: CR,
    correlationId: 'corr-1',
    data,
  } as unknown as WorkflowEvent;
}

const reason = (value: string) => ({ reason: value });
const proposalData = { customerId: CUSTOMER, proposalId: PROPOSAL };

describe('WorkPolicyConsumer', () => {
  it('hands an opened ticket and an intake signal to the policy, and nothing else', async () => {
    const intakeChanged = vi.fn(() => Promise.resolve('done' as const));
    const ticketOpened = vi.fn(() => Promise.resolve('done' as const));
    const proposalCreated = vi.fn(() => Promise.resolve('done' as const));
    const consumer = new WorkPolicyConsumer({
      policy: { intakeChanged, ticketOpened, proposalCreated },
      proposals: { announce: () => Promise.resolve() },
      logger: { warn: vi.fn() },
    });
    await consumer.consume(event('cr.changed', reason('ticket.opened')));
    await consumer.consume(event('cr.changed', reason('ticket.answered')));
    await consumer.consume(event('cr.state.changed'));
    await consumer.signal({
      customerId: CUSTOMER,
      subject: { type: 'intake', id: INTAKE },
      created: false,
    });
    await consumer.signal({
      customerId: CUSTOMER,
      subject: { type: 'work_item', id: ITEM },
      created: false,
    });
    expect(ticketOpened.mock.calls).toEqual([[CR]]);
    expect(intakeChanged.mock.calls).toEqual([[CUSTOMER, INTAKE]]);
  });

  it('logs a failure and never throws into the stream', async () => {
    const warn = vi.fn();
    const consumer = new WorkPolicyConsumer({
      policy: {
        intakeChanged: () => Promise.reject(new Error('down')),
        ticketOpened: () => Promise.reject(new Error('down')),
        proposalCreated: () => Promise.reject(new Error('down')),
      },
      proposals: { announce: () => Promise.resolve() },
      logger: { warn },
    });
    await consumer.consume(event('cr.changed', reason('ticket.opened')));
    await consumer.signal({
      customerId: CUSTOMER,
      subject: { type: 'intake', id: INTAKE },
      created: false,
    });
    await consumer.consume(event('work.signal.proposal_created', proposalData));
    expect(warn.mock.calls.map((call: unknown[]) => String(call[1]))).toEqual([
      'product.policy.release_failed',
      'product.policy.start_failed',
      'product.policy.accept_failed',
    ]);
  });

  it('announces a created or decided proposal to the site, and offers a created one to the policy', async () => {
    const announce = vi.fn((..._args: unknown[]) => Promise.resolve());
    const proposalCreated = vi.fn((..._args: unknown[]) => Promise.resolve('done' as const));
    const consumer = new WorkPolicyConsumer({
      policy: {
        intakeChanged: () => Promise.resolve('done'),
        ticketOpened: () => Promise.resolve('done'),
        proposalCreated,
      },
      proposals: { announce },
      logger: { warn: vi.fn() },
    });
    await consumer.consume(event('work.signal.proposal_created', proposalData));
    await consumer.consume(event('work.signal.proposal_decided', proposalData));
    await consumer.consume(event('work.signal.proposal_decided', { customerId: CUSTOMER }));
    expect(announce.mock.calls).toEqual([
      [CUSTOMER, PROPOSAL, 'work_proposal.created', expect.any(Viewer)],
      [CUSTOMER, PROPOSAL, 'work_proposal.changed', expect.any(Viewer)],
    ]);
    expect(proposalCreated.mock.calls).toEqual([[CUSTOMER, PROPOSAL]]);
  });
});
