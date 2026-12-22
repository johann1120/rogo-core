import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { Server } from 'socket.io';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAskService } from '../../src/agent-execution/core/assist/AskService.js';
import { ASSIST_FEATURE } from '../../src/agent-execution/core/assist/feature.js';
import { purposeJoinRule } from '../../src/agent-execution/core/conversations/access.js';
import { ConversationToolsetsService } from '../../src/agent-execution/core/conversations/toolsets.js';
import { getAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import type { SessionEvent } from '../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import { getConversationAccess } from '../../src/agent-execution/core/ports/ConversationAccess.port.js';
import { registerConversationToolsets } from '../../src/agent-execution/core/ports/ConversationToolsets.port.js';
import { registerSessionJoinRule } from '../../src/agent-execution/core/ports/SessionJoinRule.port.js';
import {
  AGENT_SESSION_EVENT,
  roomForTicket,
} from '../../src/agent-execution/infrastructure/agents/sessions/AgentSessionBridge.js';
import { createTicketJoinAuthorizer } from '../../src/agent-execution/infrastructure/agents/sessions/AgentSessionJoinAuthorizer.js';
import { FakePeopleStore } from '../../src/organization/core/ports/__fakes__/FakePeopleStore.js';
import { getGrants } from '../../src/organization/core/ports/Grants.port.js';
import {
  RecipientAccess,
  ROOM_REFUSED,
} from '../../src/shared/infrastructure/events/realtime/room-access.js';
import {
  AGENT_SESSION_JOIN,
  SocketIOAgentSessionTransport,
} from '../../src/shared/infrastructure/events/realtime/SocketIOAgentSessionTransport.js';
import { SocketIORealtimeBroadcaster } from '../../src/shared/infrastructure/events/realtime/SocketIORealtimeBroadcaster.js';
import { installRooms } from '../../src/shared/infrastructure/events/realtime/SocketIOServer.js';
import { sessionEvent, stamped } from '../_helpers/session-events.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const { clientId, customerId } = TEST_IDS;
const HOSTED_AGENT = '00000000-0000-4000-8000-000000000030';
const operator = { 'x-test-user': 'operator' };
const reader = { 'x-test-user': 'reader' };
const other = {
  customerId: randomUUID(),
  productId: randomUUID(),
  projectId: randomUUID(),
  repositoryId: randomUUID(),
};
type InContext = <T>(run: () => T) => T;
type Ack = { ok: true } | { ok: false; reason: string };
type Listener = (payload: unknown, ack?: (answer: Ack) => void) => void;

class FakeSocket {
  readonly rooms = new Set<string>();
  readonly emitted: { event: string; payload: unknown }[] = [];
  readonly connected = true;
  readonly data: { user: { sub: string } };
  private readonly listeners = new Map<string, Listener>();

  constructor(
    readonly id: string,
    sub: string,
  ) {
    this.data = { user: { sub } };
  }

  on(event: string, listener: Listener): this {
    this.listeners.set(event, listener);
    return this;
  }

  join(room: string): void {
    this.rooms.add(room);
  }

  leave(room: string): void {
    this.rooms.delete(room);
  }

  emit(event: string, payload: unknown): void {
    this.emitted.push({ event, payload });
  }

  ask(event: string, payload: unknown): Promise<Ack> {
    return new Promise((resolve, reject) => {
      const listener = this.listeners.get(event);
      if (listener === undefined) reject(new Error(`nothing listens for ${event}`));
      else listener(payload, resolve);
    });
  }

  heard(event: string): unknown[] {
    return this.emitted.filter((sent) => sent.event === event).map((sent) => sent.payload);
  }
}

class FakeIo {
  private readonly members = new Map<string, FakeSocket>();
  private readonly connections: ((socket: FakeSocket) => void)[] = [];
  readonly sockets = {
    sockets: this.members,
    adapter: {
      rooms: {
        get: (room: string): Set<string> =>
          new Set([...this.members.values()].filter((s) => s.rooms.has(room)).map((s) => s.id)),
      },
    },
  };

  on(_event: 'connection', handler: (socket: FakeSocket) => void): this {
    this.connections.push(handler);
    return this;
  }

  in(room: string) {
    return {
      socketsLeave: (left: string): void => {
        for (const socket of this.members.values()) if (socket.rooms.has(room)) socket.leave(left);
      },
    };
  }

  connect(sub: string): FakeSocket {
    const socket = new FakeSocket(randomUUID(), sub);
    this.members.set(socket.id, socket);
    for (const handler of this.connections) handler(socket);
    return socket;
  }
}

let h: TestHarness;
let people: FakePeopleStore;
let readerId: string;
let io: FakeIo;
let broadcaster: SocketIORealtimeBroadcaster;
let transport: SocketIOAgentSessionTransport;
let calls: InContext[];
let sessionLog: Map<string, SessionEvent[]>;

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

function said(sessionKey: string, text: string, seq: number): SessionEvent {
  return stamped(sessionEvent.text(text, `r-${String(seq)}`), {
    seq,
    id: `evt-${String(seq)}`,
    ticketId: sessionKey,
  }) as unknown as SessionEvent;
}

function say(sessionKey: string, text: string, seq: number): void {
  const event = said(sessionKey, text, seq);
  sessionLog.set(sessionKey, [...(sessionLog.get(sessionKey) ?? []), event]);
  transport.emit(roomForTicket(sessionKey), event);
}

const texts = (socket: FakeSocket): string[] =>
  (socket.heard(AGENT_SESSION_EVENT) as { kind: string; text?: string }[])
    .filter((event) => event.kind === 'agent.text')
    .map((event) => event.text ?? '');

async function askAbout(
  changeRequestId: string,
  who = operator,
): Promise<{ sessionKey: string; ended: InContext }> {
  const opened = await request(h.app)
    .post('/api/assist')
    .set(who)
    .send({ kind: 'cr', subjectId: changeRequestId });
  expect(opened.status, JSON.stringify(opened.body)).toBe(201);
  const { sessionKey } = opened.body.data as { sessionKey: string };
  await h.intake.sessions.untilOpen(sessionKey);
  await settle();
  const ended = calls.at(-1);
  if (ended === undefined) throw new Error('no session was opened');
  return { sessionKey, ended };
}

type Rooms = Record<'cr' | 'inFlight' | 'session', string>;

async function joinAll(socket: FakeSocket, of: { crId: string; customer: string; key: string }) {
  return {
    cr: await socket.ask('join:cr', { crId: of.crId }),
    inFlight: await socket.ask('join:in-flight', { customerId: of.customer }),
    session: await socket.ask(AGENT_SESSION_JOIN, { ticketId: of.key }),
  };
}

const roomsOf = (of: { crId: string; customer: string; key: string }): Rooms => ({
  cr: `cr:${of.crId}`,
  inFlight: `in-flight:${of.customer}`,
  session: roomForTicket(of.key),
});

const IN = { cr: { ok: true }, inFlight: { ok: true }, session: { ok: true } };

beforeEach(async () => {
  people = new FakePeopleStore();
  await people.bootstrap(['operator']);
  const person = await people.create({
    name: 'Reader',
    identities: [{ provider: 'auth0', subject: 'reader' }],
  });
  readerId = person.id;
  h = buildTestApp(people);
  const now = new Date();
  const base = { description: null, settings: {}, isActive: true, createdAt: now, updatedAt: now };
  h.store.customers.set(other.customerId, {
    ...base,
    id: other.customerId,
    clientId,
    name: 'Another customer',
  });
  h.store.products.set(other.productId, {
    ...base,
    id: other.productId,
    customerId: other.customerId,
    name: 'Another product',
  });
  h.store.projects.set(other.projectId, {
    ...base,
    id: other.projectId,
    productId: other.productId,
    name: 'Another project',
  });
  h.store.repositories.set(other.repositoryId, {
    ...base,
    id: other.repositoryId,
    projectId: other.projectId,
    name: 'Another repository',
    repoUrl: 'https://example.com/another.git',
    defaultBranch: 'main',
    clonePath: null,
  });
  for (const scopeId of [customerId, other.customerId]) {
    const assigned = await request(h.app).put('/api/activity-assignments').set(operator).send({
      activityType: 'assist',
      scopeLevel: 'customer',
      scopeId,
      agentId: HOSTED_AGENT,
    });
    expect(assigned.status, JSON.stringify(assigned.body)).toBe(200);
  }
  registerConversationToolsets(
    new ConversationToolsetsService({ access: getConversationAccess, log: getAgentSessionLog }),
  );
  registerSessionJoinRule(
    ASSIST_FEATURE,
    purposeJoinRule(
      ASSIST_FEATURE,
      async (id) => (await getAskService().conversationOf(id))?.state === 'open',
      'the conversation is closed',
    ),
  );
  calls = [];
  const open = h.intake.sessions.open.bind(h.intake.sessions);
  vi.spyOn(h.intake.sessions, 'open').mockImplementation((input) => {
    calls.push(AsyncLocalStorage.snapshot());
    return open(input);
  });

  io = new FakeIo();
  const recipients = new RecipientAccess({
    prefix: roomForTicket(''),
    check: createTicketJoinAuthorizer(),
  });
  installRooms(io as unknown as Server, recipients);
  broadcaster = new SocketIORealtimeBroadcaster(io as unknown as Server, recipients);
  transport = new SocketIOAgentSessionTransport(io as unknown as Server, recipients);
  transport.install();
  sessionLog = new Map();
  transport.setBacklogProvider((key, lastSeq) =>
    Promise.resolve((sessionLog.get(key) ?? []).filter((event) => event.seq > (lastSeq ?? 0))),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  resetAllPorts();
});

describe('who a live room delivers to', () => {
  it('reaches an entitled recipient from a call that already ended', async () => {
    const cr = await seedChangeRequest(h, { title: 'Own change', status: 'design' });
    const { sessionKey, ended } = await askAbout(cr.id);
    const of = { crId: cr.id, customer: customerId, key: sessionKey };
    const socket = io.connect('operator');
    expect(await joinAll(socket, of)).toEqual(IN);

    ended(() => {
      broadcaster.broadcastToCr(cr.id, 'cr.changed', { n: 1 });
      broadcaster.broadcastToCustomer(customerId, 'in-flight.changed', { n: 1 });
      say(sessionKey, 'after the call', 1);
    });

    await vi.waitFor(() => {
      expect(socket.heard('cr.changed')).toEqual([{ n: 1 }]);
      expect(socket.heard('in-flight.changed')).toEqual([{ n: 1 }]);
      expect(texts(socket)).toEqual(['after the call']);
    });
    expect(socket.heard(ROOM_REFUSED)).toEqual([]);
  });

  it('stops at the event after a grant is revoked, in every room', async () => {
    const cr = await seedChangeRequest(h, { title: 'Own change', status: 'design' });
    const grant = await people.give(readerId, 'engineer', { kind: 'customer', id: customerId });
    const { sessionKey } = await askAbout(cr.id, reader);
    const of = { crId: cr.id, customer: customerId, key: sessionKey };
    const rooms = roomsOf(of);
    const socket = io.connect('reader');
    expect(await joinAll(socket, of)).toEqual(IN);

    broadcaster.broadcastToCr(cr.id, 'cr.changed', { n: 1 });
    broadcaster.broadcastToCustomer(customerId, 'in-flight.changed', { n: 1 });
    say(sessionKey, 'first', 1);
    await vi.waitFor(() => {
      expect(socket.heard('cr.changed')).toHaveLength(1);
      expect(socket.heard('in-flight.changed')).toHaveLength(1);
      expect(texts(socket)).toEqual(['first']);
    });

    await people.remove(grant.id);
    broadcaster.broadcastToCr(cr.id, 'cr.changed', { n: 2 });
    broadcaster.broadcastToCustomer(customerId, 'in-flight.changed', { n: 2 });
    say(sessionKey, 'second', 2);

    await vi.waitFor(() => {
      expect(socket.heard(ROOM_REFUSED)).toHaveLength(3);
    });
    expect(new Set(socket.heard(ROOM_REFUSED))).toEqual(
      new Set([
        { room: rooms.cr, kind: 'cr', reason: 'denied' },
        { room: rooms.inFlight, kind: 'in-flight', reason: 'denied' },
        { room: rooms.session, kind: 'agent-session', reason: 'denied' },
      ]),
    );
    expect(socket.heard('cr.changed')).toEqual([{ n: 1 }]);
    expect(socket.heard('in-flight.changed')).toEqual([{ n: 1 }]);
    expect(texts(socket)).toEqual(['first']);
    expect([...socket.rooms]).toEqual([]);
  });

  it('never delivers another customer’s events to a person held to one customer', async () => {
    await people.give(readerId, 'engineer', { kind: 'customer', id: customerId });
    const own = await seedChangeRequest(h, { title: 'Own change', status: 'design' });
    const theirs = await seedChangeRequest(h, {
      repositoryId: other.repositoryId,
      title: 'Their change',
      status: 'design',
    });
    const ownAsk = await askAbout(own.id, reader);
    const theirAsk = await askAbout(theirs.id);
    const mine = { crId: own.id, customer: customerId, key: ownAsk.sessionKey };
    const notMine = { crId: theirs.id, customer: other.customerId, key: theirAsk.sessionKey };
    const socket = io.connect('reader');

    expect(await joinAll(socket, mine)).toEqual(IN);
    expect(await joinAll(socket, notMine)).toEqual({
      cr: { ok: false, reason: 'denied' },
      inFlight: { ok: false, reason: 'denied' },
      session: { ok: false, reason: 'unknown session' },
    });
    expect([...socket.rooms].toSorted((a, b) => a.localeCompare(b))).toEqual(
      Object.values(roomsOf(mine)).toSorted((a, b) => a.localeCompare(b)),
    );

    const foreign = roomsOf(notMine);
    for (const room of Object.values(foreign)) socket.join(room);
    broadcaster.broadcastToCr(theirs.id, 'cr.changed', { whose: 'theirs' });
    broadcaster.broadcastToCustomer(other.customerId, 'in-flight.changed', { whose: 'theirs' });
    say(theirAsk.sessionKey, 'theirs', 1);
    broadcaster.broadcastToCr(own.id, 'cr.changed', { whose: 'mine' });
    broadcaster.broadcastToCustomer(customerId, 'in-flight.changed', { whose: 'mine' });
    say(ownAsk.sessionKey, 'mine', 1);

    await vi.waitFor(() => {
      expect(socket.heard(ROOM_REFUSED)).toHaveLength(3);
      expect(texts(socket)).toEqual(['mine']);
    });
    expect(socket.heard('cr.changed')).toEqual([{ whose: 'mine' }]);
    expect(socket.heard('in-flight.changed')).toEqual([{ whose: 'mine' }]);
    for (const room of Object.values(foreign)) expect(socket.rooms.has(room)).toBe(false);
  });

  it('says unavailable when the check cannot be made, and takes the socket back with what it missed', async () => {
    const cr = await seedChangeRequest(h, { title: 'Own change', status: 'design' });
    await people.give(readerId, 'engineer', { kind: 'customer', id: customerId });
    const { sessionKey } = await askAbout(cr.id, reader);
    const of = { crId: cr.id, customer: customerId, key: sessionKey };
    const rooms = roomsOf(of);
    const socket = io.connect('reader');
    expect(await joinAll(socket, of)).toEqual(IN);
    say(sessionKey, 'first', 1);
    await vi.waitFor(() => {
      expect(texts(socket)).toEqual(['first']);
    });

    const read = vi.spyOn(getGrants(), 'read').mockRejectedValue(new Error('grants unreachable'));
    broadcaster.broadcastToCr(cr.id, 'cr.changed', { n: 1 });
    broadcaster.broadcastToCustomer(customerId, 'in-flight.changed', { n: 1 });
    say(sessionKey, 'missed', 2);
    await vi.waitFor(() => {
      expect(socket.heard(ROOM_REFUSED)).toHaveLength(3);
    });
    expect(new Set(socket.heard(ROOM_REFUSED))).toEqual(
      new Set([
        { room: rooms.cr, kind: 'cr', reason: 'unavailable' },
        { room: rooms.inFlight, kind: 'in-flight', reason: 'unavailable' },
        { room: rooms.session, kind: 'agent-session', reason: 'unavailable' },
      ]),
    );
    expect([...socket.rooms]).toEqual([]);
    expect(await joinAll(socket, of)).toEqual({
      cr: { ok: false, reason: 'unavailable' },
      inFlight: { ok: false, reason: 'unavailable' },
      session: { ok: false, reason: 'unknown session' },
    });

    read.mockRestore();
    expect(await socket.ask('join:cr', { crId: cr.id })).toEqual({ ok: true });
    expect(await socket.ask('join:in-flight', { customerId })).toEqual({ ok: true });
    expect(await socket.ask(AGENT_SESSION_JOIN, { ticketId: sessionKey, lastSeq: 1 })).toEqual({
      ok: true,
    });
    expect(texts(socket)).toEqual(['first', 'missed']);

    broadcaster.broadcastToCr(cr.id, 'cr.changed', { n: 2 });
    broadcaster.broadcastToCustomer(customerId, 'in-flight.changed', { n: 2 });
    say(sessionKey, 'after', 3);
    await vi.waitFor(() => {
      expect(socket.heard('cr.changed')).toEqual([{ n: 2 }]);
      expect(socket.heard('in-flight.changed')).toEqual([{ n: 2 }]);
      expect(texts(socket)).toEqual(['first', 'missed', 'after']);
    });
  });
});
