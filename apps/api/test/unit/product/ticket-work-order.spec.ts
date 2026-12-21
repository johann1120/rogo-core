import { describe, expect, it } from 'vitest';
import { FakeTicketWork } from '../../../src/product/core/ports/__fakes__/FakeTicketWork.js';
import type { TicketBoardConnection } from '../../../src/product/core/ports/TicketBoardConnections.port.js';
import type { TicketWorkLink } from '../../../src/product/core/ports/TicketWorkLinks.port.js';
import { TicketWorkOrdering } from '../../../src/product/core/tickets/ticket-work-order.js';
import type {
  ProposeOperation,
  TicketTriageRecord,
} from '../../../src/product/core/tickets/triage-record.js';

const SYSTEM = 'system-1';
const CUSTOMER = 'customer-1';
const AT = new Date('2026-12-21T10:00:00Z');

function proposeOp(id: string, title: string, comesAfter: string[] = []): ProposeOperation {
  return {
    id,
    status: 'planned',
    kind: 'propose',
    devItem: { createdBy: `create-${id}` },
    projectId: `project-${id}`,
    workKind: 'request',
    title,
    description: title,
    expected: null,
    steps: null,
    rationale: 'From the ticket.',
    proposalId: null,
    comesAfter,
  };
}

function harness() {
  const work = new FakeTicketWork();
  work.proposers.set(SYSTEM, { id: SYSTEM, active: true, proposalsCustomerId: CUSTOMER });
  const links = new Map<string, TicketWorkLink>();
  let record: TicketTriageRecord | null = null;
  const ordering = new TicketWorkOrdering({
    links: { byProposal: (id) => Promise.resolve(links.get(id) ?? null) },
    store: { get: () => Promise.resolve(record) },
    connections: {
      get: (id) =>
        Promise.resolve(
          id === 'conn-1'
            ? ({ id, systemId: SYSTEM, customerId: CUSTOMER } as TicketBoardConnection)
            : null,
        ),
    },
    work,
  });
  async function filed(pipeline: ProposeOperation, visuals: ProposeOperation) {
    const proposals = [];
    for (const operation of [pipeline, visuals]) {
      const proposal = await work.propose({
        systemId: SYSTEM,
        key: operation.id,
        projectId: operation.projectId,
        kind: 'request',
        title: operation.title,
        description: operation.description,
        expected: null,
        steps: null,
        rationale: operation.rationale,
      });
      links.set(proposal.id, {
        connectionId: 'conn-1',
        key: `monday:conn-1:${operation.id}`,
        createdAt: AT,
        attemptedAt: null,
        parentItemId: null,
        groupId: 'new',
        moduleItemId: '33',
        ticketId: '612',
        devItemId: operation.id,
        proposalId: proposal.id,
        decision: 'pending',
        workItemId: null,
        mirroredStatus: null,
        linkPosted: false,
        needsOperator: false,
        open: true,
      });
      proposals.push(proposal.id);
    }
    const [pipelineId = '', visualsId = ''] = proposals;
    record = {
      connectionId: 'conn-1',
      ticketId: '612',
      createdAt: AT,
      updatedAt: AT,
      state: 'triaged',
      outcome: 'triaged',
      round: 1,
      plannedAt: AT,
      questionRounds: [],
      lastReplyAt: null,
      devItems: [],
      operations: [
        { ...pipeline, status: 'done', proposalId: pipelineId },
        { ...visuals, status: 'done', proposalId: visualsId },
      ],
    };
    return { pipelineId, visualsId };
  }
  return { work, ordering, filed };
}

describe('TicketWorkOrdering', () => {
  it('writes the order once both proposals of the ticket are accepted, not before', async () => {
    const h = harness();
    const { pipelineId, visualsId } = await h.filed(
      proposeOp('pipe', 'Raise the question limit'),
      proposeOp('vis', 'Compact question grid', ['pipe']),
    );
    h.work.decide(visualsId, 'accepted', 'wi-visuals');
    expect(await h.ordering.proposalDecided(visualsId)).toBe(0);
    expect(h.work.orders).toEqual([]);

    h.work.decide(pipelineId, 'accepted', 'wi-pipeline');
    expect(await h.ordering.proposalDecided(pipelineId)).toBe(1);
    expect(h.work.orders).toEqual([
      {
        systemId: SYSTEM,
        customerId: CUSTOMER,
        laterWorkItemId: 'wi-visuals',
        earlierWorkItemId: 'wi-pipeline',
        note: 'Monday ticket 612: "Raise the question limit" comes first.',
      },
    ]);
  });

  it('writes nothing for a declined part, a proposal Rogo did not file or one without an order', async () => {
    const h = harness();
    const { pipelineId, visualsId } = await h.filed(
      proposeOp('pipe', 'Raise the question limit'),
      proposeOp('vis', 'Compact question grid', ['pipe']),
    );
    h.work.decide(visualsId, 'accepted', 'wi-visuals');
    h.work.decide(pipelineId, 'declined');
    expect(await h.ordering.proposalDecided(pipelineId)).toBe(0);
    expect(await h.ordering.proposalDecided('unknown')).toBe(0);

    const plain = harness();
    const filed = await plain.filed(
      proposeOp('pipe', 'Raise the question limit'),
      proposeOp('vis', 'Compact question grid'),
    );
    plain.work.decide(filed.pipelineId, 'accepted', 'wi-1');
    plain.work.decide(filed.visualsId, 'accepted', 'wi-2');
    expect(await plain.ordering.proposalDecided(filed.visualsId)).toBe(0);
    expect(plain.work.orders).toEqual([]);
  });
});
