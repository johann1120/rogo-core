// A review follow-up is filed once per change request, gate step and ref
// (design-review-convergence 8.5): `WorkItemReviewFollowUps` keys each proposal
// `review/<cr>/<step>/<ref>`, and the real `WorkItemProposalsService.propose` answers a key it has
// seen with the proposal it already holds. Over the in-memory proposal store, which keeps what
// Postgres keeps (one proposal per System and key).
//
// The ref is an out-of-scope finding's id — from round 2 of a cycling gate on, with its round
// (`c2.r2`); a concern an earlier round already raised is not filed again
// (`review-protocol/follow-ups.spec.ts`). A past CR's follow-ups keep their thread refs (`T2`).
//
// CR-12: the model-written title and summary never change that. A key stored first keeps its first
// draft, however a later run enriched it; a crash between proposes, during enrichment or after a
// write whose answer was lost is recovered by filing again under the same keys.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  registerChangeRequestGateway,
  resetChangeRequestGateway,
} from '../../../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import type { ReviewFollowUp } from '../../../../src/change-requests/core/ports/ReviewFollowUps.port.js';
import {
  type FollowUpSummaryAnswer,
  followUpKey,
  legacyDraft,
  REVIEW_FOLLOW_UPS_SYSTEM_ID,
  type Summarise,
  WorkItemReviewFollowUps,
  type WorkItemReviewFollowUpsDeps,
} from '../../../../src/change-requests/core/review-protocol/follow-ups.js';
import {
  registerOrgDirectory,
  resetOrgDirectory,
} from '../../../../src/organization/core/ports/OrgDirectory.port.js';
import { InMemorySignalOutbox } from '../../../../src/platform/core/agent-signals/__fakes__/InMemorySignalOutbox.js';
import { FakeWorkItemProposalStore } from '../../../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemProposalStore.js';
import { WorkItemProposalsService } from '../../../../src/work-tracking/core/work-items/proposals.js';
import { EVERYONE } from '../../../_helpers/tool-call.js';

const CUSTOMER = '00000000-0000-4000-8000-0000000000c1';
const CR = 'cr-1';

const FOLLOW_UP: ReviewFollowUp = {
  changeRequestId: CR,
  stepId: 'default-cr-3',
  ref: 'T2',
  raisedBy: 'design_review_l2',
  obligationId: null,
  anchor: 'risks#audit',
  text: 'The audit log has no retention.',
  toHold: 'State a retention period.',
};

let store: FakeWorkItemProposalStore;
let warned: string[];

beforeEach(() => {
  store = new FakeWorkItemProposalStore(new InMemorySignalOutbox());
  warned = [];
  registerChangeRequestGateway({
    summaries: () => Promise.resolve([{ id: CR, repositoryId: 'repo-1' }]),
  } as never);
  registerOrgDirectory({
    customer: (id: string) =>
      Promise.resolve(
        id === CUSTOMER
          ? { id, clientId: '00000000-0000-4000-8000-0000000000c2', name: 'Customer' }
          : null,
      ),
    repositoriesOfCustomer: () =>
      Promise.resolve([
        {
          id: 'repo-1',
          projectId: '00000000-0000-4000-8000-0000000000c3',
          name: 'r',
          defaultBranch: 'main',
        },
      ]),
  } as never);
});

afterEach(() => {
  resetChangeRequestGateway();
  resetOrgDirectory();
});

// A deterministic model: every finding gets this title and summary.
const summaryOf =
  (title: string): WorkItemReviewFollowUpsDeps['summariser'] =>
  () =>
    Promise.resolve(() =>
      Promise.resolve({
        ok: true,
        value: { title, summary: 'The audit log keeps rows forever. Set a retention period.' },
      }),
    );

function service(): WorkItemProposalsService {
  return new WorkItemProposalsService({ store, linkOf: (id) => `http://web.test/${id}` });
}

function followUps(over: Partial<WorkItemReviewFollowUpsDeps> = {}): WorkItemReviewFollowUps {
  return new WorkItemReviewFollowUps({
    proposals: service(),
    customerOf: () => Promise.resolve(CUSTOMER),
    summariser: summaryOf('Audit log has no retention'),
    info: () => {
      // Not read here.
    },
    warn: (fields, message) => {
      warned.push(`${message} ${String(fields['error'])}`);
    },
    ...over,
  });
}

async function drafts(): Promise<Map<string, { id: string; title: string; description: string }>> {
  const rows = await store.ofChangeRequest(CUSTOMER, CR);
  return new Map(
    rows.map((row) => [
      row.key,
      { id: row.id, title: row.draft.title, description: row.draft.description },
    ]),
  );
}

const THREE: ReviewFollowUp[] = ['T2', 'T3', 'T4'].map((ref) => ({
  ...FOLLOW_UP,
  ref,
  text: `Finding ${ref} has no retention.`,
}));

async function proposalKeys(): Promise<string[]> {
  const rows = await store.ofChangeRequest(CUSTOMER, CR);
  return rows
    .filter(
      (row) => row.proposer.kind === 'system' && row.proposer.id === REVIEW_FOLLOW_UPS_SYSTEM_ID,
    )
    .map((row) => row.key);
}

describe('review follow-ups are filed once per ref', () => {
  it('filing the same ref again — a re-run, a retry — proposes nothing new', async () => {
    await followUps().file([FOLLOW_UP]);
    await followUps().file([FOLLOW_UP]);
    // The same key with other words (a re-run that phrased it differently) is still the one.
    await followUps().file([{ ...FOLLOW_UP, text: 'Audit rows are kept forever.' }]);

    expect(warned).toEqual([]);
    expect(await proposalKeys()).toEqual([followUpKey(FOLLOW_UP)]);
    expect(followUpKey(FOLLOW_UP)).toBe('review/cr-1/default-cr-3/T2');
  });

  it('another ref of the same step is its own proposal', async () => {
    await followUps().file([FOLLOW_UP, { ...FOLLOW_UP, ref: 'T3', text: 'Rename later.' }]);

    expect((await proposalKeys()).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'review/cr-1/default-cr-3/T2',
      'review/cr-1/default-cr-3/T3',
    ]);
  });
});

describe('the model-written title and summary keep one proposal per ref', () => {
  it('keeps the first stored draft when a later run enriches the same ref differently', async () => {
    await followUps().file([FOLLOW_UP]);
    const first = await drafts();
    await followUps({ summariser: summaryOf('Retention is missing from audit') }).file([FOLLOW_UP]);
    expect(await drafts()).toEqual(first);
    expect(first.get(followUpKey(FOLLOW_UP))?.title).toBe('Audit log has no retention');
    expect(warned).toEqual([]);
  });

  it("gives an old producer, filing today's draft, the stored enriched proposal unchanged", async () => {
    await followUps().file([FOLLOW_UP]);
    const enriched = await drafts();
    const old = followUps({
      summariser: () => Promise.resolve(() => Promise.resolve({ ok: false, reason: 'no_model' })),
    });
    await old.file([FOLLOW_UP]);
    expect(await drafts()).toEqual(enriched);
    // And the other way: a key an old producer filed keeps today's draft.
    await old.file([{ ...FOLLOW_UP, ref: 'T9' }]);
    await followUps().file([{ ...FOLLOW_UP, ref: 'T9' }]);
    const t9 = (await drafts()).get(followUpKey({ ...FOLLOW_UP, ref: 'T9' }));
    expect(t9?.title).toBe(legacyDraft({ ...FOLLOW_UP, ref: 'T9' }).title);
  });

  it('after a crash between proposes, a retry returns the stored ones unchanged and files the rest once', async () => {
    const real = service();
    let proposed = 0;
    // The process dies after the first propose: the rest never reach the store.
    await followUps({
      proposals: {
        propose: (system, input) => {
          proposed += 1;
          if (proposed > 1) return Promise.reject(new Error('crashed'));
          return real.propose(system, input, EVERYONE);
        },
      },
    }).file(THREE);
    const before = await drafts();
    expect([...before.keys()]).toEqual([followUpKey(THREE[0] ?? FOLLOW_UP)]);

    warned = [];
    await followUps({ summariser: summaryOf('Another wording entirely') }).file(THREE);
    const after = await drafts();
    expect([...after.keys()].toSorted((a, b) => a.localeCompare(b))).toEqual(
      THREE.map((f) => followUpKey(f)),
    );
    expect(after.get(followUpKey(THREE[0] ?? FOLLOW_UP))).toEqual(
      before.get(followUpKey(THREE[0] ?? FOLLOW_UP)),
    );
    expect(warned).toEqual([]);
  });

  it('an interruption during enrichment leaves no proposal, and filing again proposes the whole batch', async () => {
    vi.useFakeTimers();
    try {
      // The summariser never answers and the process goes away before the deadline.
      void followUps({
        summariser: () =>
          new Promise<Summarise>(() => {
            // Never settles.
          }),
      }).file(THREE);
      await vi.advanceTimersByTimeAsync(5000);
      expect(await drafts()).toEqual(new Map());
      vi.clearAllTimers();
    } finally {
      vi.useRealTimers();
    }
    await followUps().file(THREE);
    expect((await drafts()).size).toBe(3);
  });

  it('a write whose answer was lost is reconciled by proposing the same key again', async () => {
    const real = service();
    await followUps({
      proposals: {
        propose: async (system, input) => {
          await real.propose(system, input, EVERYONE);
          throw new Error('the answer was lost');
        },
      },
    }).file([FOLLOW_UP]);
    expect(warned).toEqual(['review_follow_up.not_filed undefined']);
    const stored = await drafts();
    warned = [];
    await followUps().file([FOLLOW_UP]);
    expect(await drafts()).toEqual(stored);
    expect(warned).toEqual([]);
  });

  it('files every finding when no enrichment answers, the Ask bookkeeping not needed to recover', async () => {
    const answer: FollowUpSummaryAnswer = { ok: false, reason: 'failed' };
    await followUps({ summariser: () => Promise.resolve(() => Promise.resolve(answer)) }).file(
      THREE,
    );
    const stored = await drafts();
    expect([...stored.values()].map((d) => d.title)).toEqual(
      THREE.map((f) => legacyDraft(f).title),
    );
  });
});
