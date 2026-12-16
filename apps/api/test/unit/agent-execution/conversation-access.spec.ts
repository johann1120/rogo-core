// `ConversationAccess` (_plans/mvp-rework/12-authorize-by-permissions.md, A2): each purpose's row of
// the table — open, write, read, join — for a Viewer, a Requester, an Engineer, an Admin and a super
// admin of the conversation's customer (`FakeGrants`), and a stranger who holds nothing there. Under
// `EveryoneGrants` every row gives today's answer. A refusal says nothing of what is there; an
// unreadable grants store refuses (`UNAVAILABLE`), and a missing conversation is `NOT_FOUND`.
//
// The rules are the purposes' own declared constants (`TARGET_CHAT_ACCESS`, …), on test purposes
// whose `find` answers the views below.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  ConversationAccessService,
  personOfBy,
} from '../../../src/agent-execution/core/conversations/access.js';
import { CR_STEP_ACCESS } from '../../../src/agent-execution/core/conversations/purposes/cr-step.js';
import {
  type ConversationPurpose,
  type PurposeAccess,
  registerConversationPurpose,
  resetConversationPurposes,
} from '../../../src/agent-execution/core/ports/ConversationPurposes.port.js';
import type {
  Conversations,
  ConversationView,
} from '../../../src/agent-execution/core/ports/Conversations.port.js';
import { CR_INTAKE_ACCESS } from '../../../src/change-requests/core/cr-intake/purpose.js';
import { RUN_CHAT_ACCESS } from '../../../src/change-requests/core/step-in/chat-common.js';
import { EveryoneGrants } from '../../../src/organization/core/grants/EveryoneGrants.js';
import { FakeGrants } from '../../../src/organization/core/ports/__fakes__/FakeGrants.js';
import type { Grants } from '../../../src/organization/core/ports/Grants.port.js';
import { RUN_CONVERSATION_ACCESS } from '../../../src/run-insights/core/run-analysis/conversations/purpose.js';
import type { PersonActor } from '../../../src/shared/core/domain/actor.js';
import type { Role } from '../../../src/shared/core/domain/permission.js';
import { TARGET_CHAT_ACCESS } from '../../../src/work-tracking/core/target-chat/purpose.js';

const CUSTOMER = '00000000-0000-4000-8000-0000000000c1';
const ELSEWHERE = '00000000-0000-4000-8000-0000000000c2';
const OPENER = 'auth0|opener';

const ROLES: readonly Role[] = ['viewer', 'requester', 'engineer', 'admin', 'super_admin'];
const who = (role: Role | 'stranger'): PersonActor => ({ kind: 'person', sub: `auth0|${role}` });

// The purposes of 12's table, each with its declared rules and a key prefix of its own.
const PURPOSES: readonly { id: string; type: string | null; access: PurposeAccess }[] = [
  { id: 'cr_intake', type: 'work_item', access: CR_INTAKE_ACCESS },
  { id: 'target_chat', type: 'form', access: TARGET_CHAT_ACCESS },
  { id: 'target_chat_mc', type: 'merge_conflict', access: TARGET_CHAT_ACCESS },
  { id: 'cr_step', type: null, access: CR_STEP_ACCESS },
  { id: 'run_conversation', type: 'run_record', access: RUN_CONVERSATION_ACCESS },
  { id: 'headless_run', type: 'activity_record', access: RUN_CHAT_ACCESS },
  { id: 'run_copy', type: 'activity_record', access: RUN_CHAT_ACCESS },
];

function viewOf(
  purpose: string,
  type: string | null,
  over: Partial<ConversationView> = {},
): ConversationView {
  return {
    id: `${purpose}-1`,
    purpose,
    type,
    ref: null,
    customerId: CUSTOMER,
    openedBy: OPENER,
    state: 'open',
    sessionKey: `${purpose}:${purpose}-1`,
    live: false,
    ...over,
  };
}

const views = new Map<string, ConversationView>();

function register(): void {
  for (const { id, type, access } of PURPOSES) {
    const view = viewOf(id, type);
    views.set(view.id, view);
    const purpose: ConversationPurpose = {
      id,
      keyPrefix: id,
      find: (convId) => Promise.resolve(views.get(convId) ?? null),
      access,
      turnText: (_conv, input) => Promise.resolve(input.text),
    };
    registerConversationPurpose(purpose);
  }
}

function service(grants: Grants): ConversationAccessService {
  const conversations = {
    find: (id: string) => Promise.resolve(views.get(id) ?? null),
  } as unknown as Conversations;
  return new ConversationAccessService({
    conversations: () => conversations,
    grants: () => grants,
  });
}

function rolesOn(customerId: string): FakeGrants {
  const grants = new FakeGrants();
  for (const role of ROLES)
    grants.grant(who(role).sub, role, role === 'super_admin' ? '*' : customerId);
  grants.grant(OPENER, 'requester', customerId);
  return grants;
}

// What each role may do, per purpose: the table's lowest role per column.
const EXPECTED = new Map<string, Record<'open' | 'write' | 'read' | 'join', Role>>(
  Object.entries({
    cr_intake: { open: 'requester', write: 'requester', read: 'viewer', join: 'viewer' },
    target_chat: { open: 'requester', write: 'requester', read: 'viewer', join: 'viewer' },
    target_chat_mc: { open: 'engineer', write: 'engineer', read: 'viewer', join: 'viewer' },
    cr_step: { open: 'engineer', write: 'engineer', read: 'viewer', join: 'viewer' },
    run_conversation: { open: 'requester', write: 'requester', read: 'viewer', join: 'viewer' },
    headless_run: { open: 'engineer', write: 'engineer', read: 'viewer', join: 'viewer' },
    run_copy: { open: 'engineer', write: 'engineer', read: 'viewer', join: 'viewer' },
  }),
);

const atLeast = (role: Role, lowest: Role): boolean => ROLES.indexOf(role) >= ROLES.indexOf(lowest);

describe('ConversationAccess (12 A2)', () => {
  beforeEach(() => {
    views.clear();
    register();
  });

  afterEach(() => {
    resetConversationPurposes();
  });

  describe('each purpose row, by role (FakeGrants on the conversation’s customer)', () => {
    for (const { id, type } of PURPOSES) {
      it(`${id}: open, read and join by the table; write by the table, the opener alone for target chat`, async () => {
        const access = service(rolesOn(CUSTOMER));
        const view = views.get(`${id}-1`);
        if (view === undefined) throw new Error('no view');
        const expected = EXPECTED.get(id);
        if (expected === undefined) throw new Error('no expectation');
        const openerRules = id.startsWith('target_chat');
        for (const role of ROLES) {
          const person = who(role);
          const opened = await access.canOpen(person, id, { type, customerId: CUSTOMER });
          expect(opened.ok, `${id} open by ${role}`).toBe(atLeast(role, expected.open));
          const read = await access.canRead(person, view.id);
          expect(read.ok, `${id} read by ${role}`).toBe(atLeast(role, expected.read));
          const joined = await access.canJoinRoom(person, view.sessionKey);
          // Target chat's room: its opener alone until C1.
          expect(joined.ok, `${id} join by ${role}`).toBe(
            openerRules ? false : atLeast(role, expected.join),
          );
          const wrote = await access.canWrite(person, view.id);
          expect(wrote.ok, `${id} write by ${role}`).toBe(
            openerRules ? false : atLeast(role, expected.write),
          );
          if (!wrote.ok) {
            expect(wrote.code).toBe(openerRules ? 'NOT_OPENER' : 'FORBIDDEN');
          }
        }
        // A stranger holds nothing here: every column refused, and the refusal names nothing.
        const stranger = who('stranger');
        const refused = await access.canRead(stranger, view.id);
        expect(refused).toEqual({
          ok: false,
          code: 'NOT_FOUND',
          says: 'Not found.',
        });
      });
    }

    it('target chat: its opener writes and joins while holding the edit permission; not once revoked', async () => {
      const grants = rolesOn(CUSTOMER);
      const access = service(grants);
      const opener: PersonActor = { kind: 'person', sub: OPENER };
      const form = views.get('target_chat-1');
      const conflict = views.get('target_chat_mc-1');
      if (form === undefined || conflict === undefined) throw new Error('no view');
      expect(await access.canWrite(opener, form.id)).toEqual({ ok: true });
      expect(await access.canJoinRoom(opener, form.sessionKey)).toEqual({ ok: true });
      // A merge conflict's chat needs Engineer work; the opener is a Requester.
      expect(await access.canWrite(opener, conflict.id)).toMatchObject({ code: 'FORBIDDEN' });
      grants.revokeAll(OPENER);
      expect(await access.canWrite(opener, form.id)).toMatchObject({
        ok: false,
        code: 'NOT_FOUND',
      });
    });

    it('a role on another customer reads nothing here; a super admin reads everywhere', async () => {
      const access = service(rolesOn(ELSEWHERE));
      const view = views.get('cr_intake-1');
      if (view === undefined) throw new Error('no view');
      expect(await access.canRead(who('admin'), view.id)).toMatchObject({ code: 'NOT_FOUND' });
      expect(await access.canRead(who('super_admin'), view.id)).toEqual({ ok: true });
    });

    it('an operator’s run conversation of no customer opens with rogo.view only', async () => {
      const access = service(rolesOn(CUSTOMER));
      const scope = { type: 'run_record', customerId: null };
      expect(await access.canOpen(who('admin'), 'run_conversation', scope)).toMatchObject({
        code: 'FORBIDDEN',
      });
      expect(await access.canOpen(who('super_admin'), 'run_conversation', scope)).toEqual({
        ok: true,
      });
    });
  });

  describe('today’s answers under EveryoneGrants', () => {
    it('any person opens, reads, joins and writes; target chat only its opener writes and joins', async () => {
      const access = service(new EveryoneGrants());
      const anyone = who('stranger');
      for (const { id, type } of PURPOSES) {
        const view = views.get(`${id}-1`);
        if (view === undefined) throw new Error('no view');
        const target = id.startsWith('target_chat');
        expect((await access.canOpen(anyone, id, { type, customerId: CUSTOMER })).ok).toBe(true);
        expect((await access.canRead(anyone, view.id)).ok).toBe(true);
        expect((await access.canJoinRoom(anyone, view.sessionKey)).ok).toBe(!target);
        expect(await access.canWrite(anyone, view.id)).toEqual(
          target
            ? { ok: false, code: 'NOT_OPENER', says: 'Only its opener talks in a conversation.' }
            : { ok: true },
        );
        expect((await access.canSteer(anyone, view.sessionKey)).ok).toBe(!target);
      }
    });
  });

  describe('the edges', () => {
    it('a closed conversation is CLOSED to a writer, still readable; a missing one NOT_FOUND', async () => {
      const access = service(new EveryoneGrants());
      views.set('cr_intake-1', viewOf('cr_intake', 'work_item', { state: 'closed' }));
      const anyone = who('stranger');
      expect(await access.canWrite(anyone, 'cr_intake-1')).toMatchObject({ code: 'CLOSED' });
      expect(await access.canRead(anyone, 'cr_intake-1')).toEqual({ ok: true });
      expect(await access.canRead(anyone, 'nope')).toEqual({
        ok: false,
        code: 'NOT_FOUND',
        says: 'Not found.',
      });
      expect(await access.canJoinRoom(anyone, 'cr_intake:nope')).toMatchObject({
        code: 'NOT_FOUND',
      });
    });

    it('fails closed: an unreadable grants store is UNAVAILABLE', async () => {
      const grants = rolesOn(CUSTOMER);
      grants.failWith();
      const access = service(grants);
      expect(await access.canRead(who('admin'), 'cr_intake-1')).toMatchObject({
        ok: false,
        code: 'UNAVAILABLE',
      });
    });

    it('reads the grants fresh on every call', async () => {
      const grants = rolesOn(CUSTOMER);
      const access = service(grants);
      await access.canRead(who('viewer'), 'cr_intake-1');
      await access.canRead(who('viewer'), 'cr_intake-1');
      expect(grants.asked.filter((q) => q.sub === who('viewer').sub)).toHaveLength(2);
    });

    it('a ticket’s step names no customer: its rules are asked on the one its purpose names', async () => {
      const grants = rolesOn(CUSTOMER);
      const access = service(grants);
      views.set('cr_step-1', viewOf('cr_step', null, { customerId: null }));
      for (const role of ['engineer', 'super_admin'] as const) {
        expect(await access.canWrite(who(role), 'cr_step-1')).toMatchObject({ code: 'NOT_FOUND' });
      }
    });

    it('steps in with cr.process', async () => {
      const access = service(rolesOn(CUSTOMER));
      const key = 'headless_run:headless_run-1';
      expect(await access.canStepIn(who('engineer'), key)).toEqual({ ok: true });
      expect(await access.canStepIn(who('requester'), key)).toMatchObject({ code: 'FORBIDDEN' });
    });

    it('names a person by a `by`: never a System, a step, a service or a via id', () => {
      expect(personOfBy('auth0|ada')).toEqual({ kind: 'person', sub: 'auth0|ada' });
      for (const by of ['system:dispatcher', 'step:rec-1', 'service:retro', 'via:x:auth0|ada']) {
        expect(personOfBy(by)).toBeNull();
      }
    });
  });
});
