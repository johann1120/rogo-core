// "Ask about this intake" and plain "Ask" (_plans/intake-reruns-and-ask-about-intake.md, 6.1 and
// 6.2), as the composition root registers them, over fakes:
//
// - plain Ask runs under the person's own customers — the ones their grants let them open an Ask on
//   (`askableCustomers` over the purpose's open rule): none is NO_CUSTOMER, one is that one, several
//   with none picked is PICK_CUSTOMER with the customers to pick from, and a picked one they may not
//   open on reads as not there (NOT_FOUND);
// - the intake start runs under the intake's customer, is named "B-20 intake 1", says what the
//   intake is and that the shape is the person's call, reads its repositories only while they are
//   the conversation's customer's, and logs under the intake's id; an intake that is not there is
//   NOT_FOUND; it is read under `work.view`;
// - the work item start ("Ask about this work item") runs under the work item's customer, is named
//   "RQ-22 <title>", says the work item may be groomed for as long as it lives, reads its projects'
//   repositories only while they are the conversation's customer's, and logs under its id; one that
//   is not there is NOT_FOUND; it is read under `work.view`.

import pino from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';
import { agentProfileFields } from '../../../prisma/seed-agents.js';
import { AskService } from '../../../src/agent-execution/core/assist/AskService.js';
import { AskRefusedError } from '../../../src/agent-execution/core/assist/errors.js';
import {
  askableCustomers,
  PLAIN_ASK_SUBJECT,
  type PlainAskCustomer,
  plainAskStart,
} from '../../../src/agent-execution/core/assist/plain.js';
import { assistAccess } from '../../../src/agent-execution/core/assist/purpose.js';
import { AskStarts } from '../../../src/agent-execution/core/assist/starts.js';
import { FakeConversationStore } from '../../../src/agent-execution/core/ports/__fakes__/FakeConversationStore.js';
import type { IConversationAccess } from '../../../src/agent-execution/core/ports/ConversationAccess.port.js';
import type { PermissionRule } from '../../../src/agent-execution/core/ports/ConversationPurposes.port.js';
import {
  type IntakeAskSubject,
  intakeAskStart,
  intakePromptLines,
} from '../../../src/change-requests/core/assist-starts/intake.js';
import { registerSettings } from '../../../src/platform/core/ports/Settings.port.js';
import type { Agent } from '../../../src/shared/core/domain/types.js';
import { FakeSettings } from '../../../src/shared/core/ports/__fakes__/FakeSettings.js';
import { mapAgent } from '../../../src/shared/infrastructure/data/prisma/mappers.js';
import {
  type WorkItemAskSubject,
  workItemAskStart,
  workItemPromptLines,
} from '../../../src/work-tracking/core/assist-starts/work-item.js';
import { RecordingSessionHost } from '../../_helpers/cr-intake-harness.js';
import { withSessionTestGrants } from '../../_helpers/session-grants.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

const ACME = '00000000-0000-4000-8000-0000000000c1';
const GLOBEX = '00000000-0000-4000-8000-0000000000c2';
const INITECH = '00000000-0000-4000-8000-0000000000c3';
const AGENT = '00000000-0000-4000-8000-000000000101';
const INTAKE = '00000000-0000-4000-8000-0000000000e1';
const WORK_ITEM = '00000000-0000-4000-8000-0000000000d1';
const REPO_A = '00000000-0000-4000-8000-0000000000f1';
const REPO_B = '00000000-0000-4000-8000-0000000000f2';
const ADA = 'auth0|ada';

function claudeAgent(): Agent {
  const created = new Date('2026-01-01T00:00:00.000Z');
  return mapAgent({
    id: AGENT,
    description: 'auto-session-claude-sonnet-5-5-medium',
    type: 'model',
    family: 'anthropic',
    ...agentProfileFields('auto-session-claude-sonnet-5-5-medium'),
    modelEntryId: null,
    modelEntry: null,
    configuration: { parameters: {} },
    isActive: true,
    createdAt: created,
    updatedAt: created,
  });
}

const ORG_CUSTOMERS: PlainAskCustomer[] = [
  { id: ACME, name: 'Acme' },
  { id: GLOBEX, name: 'Globex' },
  { id: INITECH, name: 'Initech' },
];

// Two clients, three customers: the org plain Ask reads.
const org = {
  clients: () => Promise.resolve([{ id: 'client-1' }, { id: 'client-2' }]),
  customers: (clientId: string) =>
    Promise.resolve(clientId === 'client-1' ? ORG_CUSTOMERS.slice(0, 2) : ORG_CUSTOMERS.slice(2)),
};

const ruleOf = (rule: unknown, type: string | null) =>
  (rule as Extract<PermissionRule, (scope: never) => unknown>)({ type, customerId: ACME });

withSessionTestGrants();

describe('Ask — the intake and plain starts', () => {
  let host: RecordingSessionHost;
  let store: FakeConversationStore;
  // The customers the person holds `work.edit` on (the purpose's open rule).
  let grants: Set<string>;
  let intake: IntakeAskSubject | null;
  let workItem: WorkItemAskSubject | null;
  let repositoryCustomers: Map<string, string>;
  let service: AskService;
  let n: number;
  const theWorkItem = (): WorkItemAskSubject => {
    if (workItem === null) throw new Error('no work item');
    return workItem;
  };
  const theIntake = (): IntakeAskSubject => {
    if (intake === null) throw new Error('no intake');
    return intake;
  };

  beforeEach(async () => {
    const confined = new FakeSettings();
    await confined.override('ask.access', 'confined');
    registerSettings(confined);
    host = new RecordingSessionHost();
    store = new FakeConversationStore();
    grants = new Set([ACME]);
    repositoryCustomers = new Map([
      [REPO_A, ACME],
      [REPO_B, GLOBEX],
    ]);
    intake = {
      customerId: ACME,
      workItemId: WORK_ITEM,
      workItemRef: 'B-20',
      number: 1,
      status: 'submitted',
      verdict: 'needs_epic',
      repositoryIds: [REPO_A, REPO_B],
    };
    workItem = {
      customerId: ACME,
      displayNumber: 'RQ-22',
      title: 'Export invoices',
      noun: 'Request',
      status: 'todo',
      repositoryIds: [REPO_A, REPO_B],
    };
    n = 0;
    const access = {
      canOpen: (_person: unknown, _purpose: string, scope: { customerId: string | null }) =>
        Promise.resolve(
          scope.customerId !== null && grants.has(scope.customerId)
            ? { ok: true as const }
            : { ok: false as const, code: 'FORBIDDEN' as const, says: 'No.' },
        ),
    } as unknown as IConversationAccess;
    const starts = new AskStarts([
      intakeAskStart({
        intakeOf: (id) => Promise.resolve(id === INTAKE ? intake : null),
        customerOfRepository: (id) => Promise.resolve(repositoryCustomers.get(id) ?? null),
      }),
      workItemAskStart({
        workItemOf: (id) => Promise.resolve(id === WORK_ITEM ? workItem : null),
        customerOfRepository: (id) => Promise.resolve(repositoryCustomers.get(id) ?? null),
      }),
      plainAskStart({ customersOf: (by) => askableCustomers(by, org, access, EVERYONE) }),
    ]);
    service = new AskService({
      store: () => store,
      host: () => host,
      access: () => access,
      starts,
      agentFor: () => Promise.resolve(AGENT),
      agentOf: (id) => Promise.resolve(id === AGENT ? claudeAgent() : null),
      folderOf: (id) => Promise.resolve(`/data/assist/${id}`),
      logger: pino({ level: 'silent' }),
      newId: () => {
        n += 1;
        return `conv-${String(n)}`;
      },
    });
  });

  describe('plain Ask (6.2, decision 3)', () => {
    it('with no customer the person may ask about, refuses NO_CUSTOMER', async () => {
      grants = new Set();
      await expect(service.open({ kind: 'ask' }, ADA)).rejects.toMatchObject({
        code: 'NO_CUSTOMER',
        status: 422,
      });
      expect(store.rows.size).toBe(0);
    });

    it('with one, runs under it — the only one their grants allow, of several in the org', async () => {
      const view = await service.open({ kind: 'ask' }, ADA);
      expect(view).toMatchObject({
        purpose: 'assist',
        type: 'ask',
        customerId: ACME,
        ref: { kind: 'ask', name: 'Ask', title: 'Ask' },
      });
      const { params } = host.lastOpen(view.sessionKey);
      expect(params.systemPromptAppend?.startsWith(PLAIN_ASK_SUBJECT.promptLines)).toBe(true);
      // No code.
      expect(await service.workspaceOf(view, EVERYONE)).toEqual([]);
    });

    it('with several and none picked, refuses PICK_CUSTOMER with the ones to pick from', async () => {
      grants = new Set([ACME, INITECH]);
      const refused = await service.open({ kind: 'ask' }, ADA).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(AskRefusedError);
      expect(refused).toMatchObject({
        code: 'PICK_CUSTOMER',
        status: 409,
        details: {
          customers: [
            { id: ACME, name: 'Acme' },
            { id: INITECH, name: 'Initech' },
          ],
        },
      });
      expect(store.rows.size).toBe(0);
    });

    it('with several, a picked one opens there; one per person and customer', async () => {
      grants = new Set([ACME, INITECH]);
      const initech = await service.open({ kind: 'ask', customerId: INITECH }, ADA);
      expect(initech.customerId).toBe(INITECH);
      const acme = await service.open({ kind: 'ask', customerId: ACME }, ADA);
      expect(acme.id).not.toBe(initech.id);
      expect((await service.open({ kind: 'ask', customerId: INITECH }, ADA)).id).toBe(initech.id);
    });

    it('a picked customer their grants do not allow reads as not there', async () => {
      await expect(service.open({ kind: 'ask', customerId: GLOBEX }, ADA)).rejects.toMatchObject({
        code: 'NOT_FOUND',
        status: 404,
      });
    });
  });

  describe('Ask about this intake (6.1)', () => {
    it('runs under the intake’s customer, named by its work item and number', async () => {
      const view = await service.open({ kind: 'intake', subjectId: INTAKE }, ADA);
      expect(view).toMatchObject({
        type: 'intake',
        customerId: ACME,
        ref: {
          kind: 'intake',
          subjectId: INTAKE,
          name: 'B-20 intake 1',
          title: 'Ask about B-20 intake 1',
          workItemId: WORK_ITEM,
          workItemRef: 'B-20',
          intakeNumber: 1,
        },
      });
      const { params } = host.lastOpen(view.sessionKey);
      expect(params.systemPromptAppend).toContain(intakePromptLines(theIntake(), INTAKE));
      expect(params.initialPrompt).toMatch(/B-20 intake 1\. Read it with explain_intake/);
    });

    it('says the shape is the person’s call, and what they decided', () => {
      const undecided = intakePromptLines(theIntake(), INTAKE);
      expect(undecided).toContain('the analyst suggests an Epic (verdict needs_epic)');
      expect(undecided).toContain('is the person’s call');
      expect(undecided).toContain('The person has not decided it yet.');
      expect(undecided).toContain('intake_decide_shape');
      const decided = intakePromptLines({ ...theIntake(), ownerShape: 'one' }, INTAKE);
      expect(decided).toContain('The person decided: one change request.');
    });

    it('reads its repositories, only those that are the conversation’s customer’s', async () => {
      const view = await service.open({ kind: 'intake', subjectId: INTAKE }, ADA);
      expect(await service.workspaceOf(view, EVERYONE)).toEqual([{ repositoryId: REPO_A }]);
      repositoryCustomers.set(REPO_A, GLOBEX);
      expect(await service.workspaceOf(view, EVERYONE)).toEqual([]);
    });

    it('an intake that is not there is NOT_FOUND; one whose customer they may not open on, FORBIDDEN', async () => {
      intake = null;
      await expect(service.open({ kind: 'intake', subjectId: INTAKE }, ADA)).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      intake = {
        customerId: GLOBEX,
        workItemId: WORK_ITEM,
        workItemRef: 'B-20',
        number: 1,
        status: 'drafting',
        verdict: null,
        repositoryIds: [],
      };
      await expect(service.open({ kind: 'intake', subjectId: INTAKE }, ADA)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    });

    it('is its own session beside plain Ask, and is read and joined under work.view', async () => {
      const ask = await service.open({ kind: 'ask' }, ADA);
      const about = await service.open({ kind: 'intake', subjectId: INTAKE }, ADA);
      expect(about.id).not.toBe(ask.id);
      expect(about.sessionKey).not.toBe(ask.sessionKey);
      const access = assistAccess(service.starts);
      expect(ruleOf(access.read, 'intake')).toBe('work.view');
      expect(ruleOf(access.join, 'intake')).toBe('work.view');
    });
  });

  describe('Ask about this work item', () => {
    it('runs under the work item’s customer, named by its number and title', async () => {
      const view = await service.open({ kind: 'work_item', subjectId: WORK_ITEM }, ADA);
      expect(view).toMatchObject({
        type: 'work_item',
        customerId: ACME,
        ref: {
          kind: 'work_item',
          subjectId: WORK_ITEM,
          name: 'RQ-22 Export invoices',
          title: 'Ask about RQ-22',
          workItemId: WORK_ITEM,
          workItemRef: 'RQ-22',
        },
      });
      const { params } = host.lastOpen(view.sessionKey);
      expect(params.systemPromptAppend).toContain(workItemPromptLines(theWorkItem(), WORK_ITEM));
      expect(params.initialPrompt).toMatch(/RQ-22\. Read it with explain_work_item/);
    });

    it('says it may be groomed for as long as it lives, each change asking first', () => {
      const lines = workItemPromptLines(theWorkItem(), WORK_ITEM);
      expect(lines).toContain('Request RQ-22 "Export invoices"');
      expect(lines).toContain('When the person opened you it was todo');
      expect(lines).toContain('groomed for as long as it lives');
      expect(lines).toContain('edit_work_item');
    });

    it('reads its repositories, only those that are the conversation’s customer’s', async () => {
      const view = await service.open({ kind: 'work_item', subjectId: WORK_ITEM }, ADA);
      expect(await service.workspaceOf(view, EVERYONE)).toEqual([{ repositoryId: REPO_A }]);
      repositoryCustomers.set(REPO_A, GLOBEX);
      expect(await service.workspaceOf(view, EVERYONE)).toEqual([]);
    });

    it('a work item that is not there is NOT_FOUND; one whose customer they may not open on, FORBIDDEN', async () => {
      workItem = null;
      await expect(
        service.open({ kind: 'work_item', subjectId: WORK_ITEM }, ADA),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      workItem = {
        customerId: GLOBEX,
        displayNumber: 'B-3',
        title: 'Crash',
        noun: 'Bug',
        status: 'todo',
        repositoryIds: [],
      };
      await expect(
        service.open({ kind: 'work_item', subjectId: WORK_ITEM }, ADA),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('is its own session beside the intake’s, and is read and joined under work.view', async () => {
      const aboutIntake = await service.open({ kind: 'intake', subjectId: INTAKE }, ADA);
      const about = await service.open({ kind: 'work_item', subjectId: WORK_ITEM }, ADA);
      expect(about.id).not.toBe(aboutIntake.id);
      expect((await service.open({ kind: 'work_item', subjectId: WORK_ITEM }, ADA)).id).toBe(
        about.id,
      );
      const access = assistAccess(service.starts);
      expect(ruleOf(access.read, 'work_item')).toBe('work.view');
      expect(ruleOf(access.join, 'work_item')).toBe('work.view');
    });
  });
});
