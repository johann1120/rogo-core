import { randomUUID } from 'node:crypto';
import { SITE_ROUTES, type SiteRouteName } from '@rogo/site-api';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { getSessionHost } from '../../src/agent-execution/core/ports/SessionHost.port.js';
import { routeAccess } from '../../src/platform/features/middleware/route-access.js';
import type { Role } from '../../src/shared/core/domain/permission.js';
import type { SiteFixture } from '../_helpers/site.js';
import { forbiddenIn } from '../_helpers/site-forbidden.js';
import {
  proofBase as base,
  PROOF_PNG as PNG,
  type ProofWorld,
  proofWorld,
} from '../_helpers/site-proof-world.js';
import { resetAllPorts, TEST_IDS } from './_setup.js';

const { productId, projectId } = TEST_IDS;
const ROLES = ['viewer', 'requester', 'product_owner'] as const;

let fixture: SiteFixture | undefined;

afterEach(async () => {
  await fixture?.h.intake.launcher.settled();
  fixture = undefined;
  resetAllPorts();
});

type World = ProofWorld;

async function world(role: Role): Promise<World> {
  const made = await proofWorld(role);
  fixture = made.f;
  return made;
}

async function talk(w: World): Promise<void> {
  const emit = (event: Record<string, unknown>) =>
    getSessionHost().emit(`assist:${w.conversationId}`, event as never);
  await emit({ kind: 'session.status', actor: 'system', status: 'thinking' });
  await emit({
    kind: 'tool.started',
    actor: 'agent',
    refId: 't1',
    toolName: 'Read',
    category: 'read',
    label: 'read apps/api/src/secret.ts',
    input: { file_path: 'apps/api/src/secret.ts' },
  });
  await emit({ kind: 'tool.ended', actor: 'agent', refId: 't1', outcome: 'ok', summary: 'x' });
  await emit({
    kind: 'permission.requested',
    actor: 'agent',
    refId: 'p1',
    toolName: 'Bash',
    input: { command: 'cat .env' },
    status: 'pending',
  });
  await emit({ kind: 'system.note', actor: 'system', level: 'info', text: 'model claude, $0.40' });
  await emit({
    kind: 'usage.tick',
    actor: 'system',
    scope: 'turn',
    inputTokens: 1200,
    outputTokens: 80,
    costUsd: 0.4,
  });
  await emit({
    kind: 'agent.text',
    actor: 'agent',
    refId: 'm1',
    state: 'done',
    text: 'The export is on the Orders page.\n\n```ts\nexportOrders()\n```',
  });
  await emit({ kind: 'session.status', actor: 'system', status: 'idle' });
}

type Call = (w: World) => request.Test;
const op = () => randomUUID();
const get =
  (path: (w: World) => string): Call =>
  (w) =>
    request(w.f.app).get(path(w)).set(w.headers);
const send =
  (
    method: 'post' | 'put' | 'patch',
    path: (w: World) => string,
    body: (w: World) => object = () => ({}),
  ): Call =>
  (w) =>
    // eslint-disable-next-line security/detect-object-injection -- method is one of three verbs.
    request(w.f.app)[method](path(w)).set(w.headers).send(body(w));
const talkAt = (w: World, rest = '') => `${base}/conversations/${w.conversationId}${rest}`;

const CALLS: Record<SiteRouteName, Call> = {
  me: get(() => '/site/v1/me'),
  rememberPlace: send(
    'put',
    () => '/site/v1/me/last-place',
    () => ({ productId, projectId: null }),
  ),
  conversationSettings: get(() => '/site/v1/me/settings/conversation'),
  saveConversationSettings: send(
    'put',
    () => '/site/v1/me/settings/conversation',
    () => ({
      placement: 'bar',
      panels: { nav: { open: false, width: 240 }, dock: { open: true, width: 420 } },
    }),
  ),
  workListSettings: get(() => `${base}/me/settings/work-list`),
  saveWorkListSettings: send(
    'put',
    () => `${base}/me/settings/work-list`,
    () => ({ areaIds: [], groupBy: 'none', status: 'line', owner: 'mine' }),
  ),
  areas: get(() => `${base}/areas`),
  components: get(() => `${base}/components`),
  requests: get(() => `${base}/requests`),
  request: get((w) => `${base}/requests/${w.itemId}`),
  similarRequests: get(() => `${base}/requests/similar?text=Export`),
  relatedRequests: send(
    'post',
    () => `${base}/requests/related`,
    (w) => ({ ids: [w.itemId] }),
  ),
  requestWorkflow: get((w) => `${base}/requests/${w.itemId}/workflow`),
  intakeReview: get((w) => `${base}/requests/${w.itemId}/review`),
  progressStations: get(() => `${base}/progress/stations`),
  events: get(() => `${base}/events?wait=0`),
  openConversation: send(
    'post',
    () => `${base}/conversations`,
    () => ({ subject: { kind: 'product' } }),
  ),
  conversation: get(() => `${base}/conversation`),
  conversations: get(() => `${base}/conversations`),
  sendConversationMessage: send(
    'post',
    (w) => talkAt(w, '/messages'),
    () => ({ clientId: 'c-1', text: 'Where is the export?' }),
  ),
  answerConversation: send(
    'post',
    (w) => talkAt(w, '/answers'),
    () => ({ questionsId: 'q-1', answers: [{ questionId: 'a', text: 'Yes' }] }),
  ),
  conversationEvents: get((w) => talkAt(w, '/events')),
  acceptProposal: send('post', (w) => talkAt(w, `/proposals/${randomUUID()}/accept`)),
  dismissProposal: send('post', (w) => talkAt(w, `/proposals/${randomUUID()}/dismiss`)),
  undoProposal: send('post', (w) => talkAt(w, `/proposals/${randomUUID()}/undo`)),
  closeConversation: send('post', (w) => talkAt(w, '/close')),
  stopConversation: send('post', (w) => talkAt(w, '/stop')),
  updateConversation: send(
    'patch',
    (w) => talkAt(w),
    () => ({ name: 'Mine', pinned: true }),
  ),
  threadFiles: get((w) => talkAt(w, '/files')),
  threadFile: get((w) => talkAt(w, `/files/${w.fileId}`)),
  nextConversation: send('post', () => `${base}/conversation/next`),
  createRequest: send(
    'post',
    () => `${base}/requests`,
    () => ({ opId: op(), kind: 'request', title: 'Print', text: 'Print the list', projectId }),
  ),
  editRequest: send(
    'patch',
    (w) => `${base}/requests/${w.itemId}`,
    () => ({
      opId: op(),
      version: 'outdated',
      title: 'Print',
      text: 'Print the list',
      areaIds: [],
    }),
  ),
  addNote: send(
    'post',
    (w) => `${base}/requests/${w.itemId}/notes`,
    () => ({ opId: op(), text: 'One more thing' }),
  ),
  addFile: (w) =>
    request(w.f.app)
      .post(`${base}/requests/${w.itemId}/files?name=more.png&contentType=image/png`)
      .set(w.headers)
      .set('content-type', 'application/octet-stream')
      .send(Buffer.concat([PNG, Buffer.from([9])])),
  orderRequest: send(
    'put',
    (w) => `${base}/requests/${w.secondId}/after`,
    (w) => ({ opId: op(), afterId: w.itemId }),
  ),
  questions: get((w) => `${base}/requests/${w.itemId}/questions`),
  answerQuestions: send(
    'post',
    (w) => `${base}/requests/${w.itemId}/questions/answers`,
    () => ({ opId: op(), version: 'v0', answers: [{ questionId: 'q', text: 'Yes' }] }),
  ),
  createArea: send(
    'post',
    () => `${base}/areas`,
    (w) => ({ opId: op(), name: 'Daily', parentId: w.parentAreaId }),
  ),
  renameArea: send(
    'patch',
    (w) => `${base}/areas/${w.areaId}`,
    (w) => ({ opId: op(), version: w.areaVersion, name: 'Billing' }),
  ),
  moveArea: send(
    'put',
    (w) => `${base}/areas/${w.areaId}/parent`,
    (w) => ({ opId: op(), version: w.areaVersion, parentId: w.otherAreaId }),
  ),
  archiveArea: send(
    'put',
    (w) => `${base}/areas/${w.areaId}/archive`,
    (w) => ({ opId: op(), version: w.areaVersion, archived: true }),
  ),
  uploadConversationFile: (w) =>
    request(w.f.app)
      .post(`${base}/conversation/files?name=notes.md&contentType=text/markdown`)
      .set(w.headers)
      .set('content-type', 'application/octet-stream')
      .send(Buffer.from('# Notes\n')),
  conversationFiles: get(() => `${base}/conversation/files`),
  file: get((w) => `${base}/files/${w.fileId}`),
  startRequest: send(
    'post',
    (w) => `${base}/requests/${w.itemId}/start`,
    () => ({ opId: op(), version: 'outdated' }),
  ),
  holdRequest: send(
    'post',
    (w) => `${base}/requests/${w.itemId}/hold`,
    () => ({ opId: op(), version: 'outdated' }),
  ),
  resumeRequest: send(
    'post',
    (w) => `${base}/requests/${w.itemId}/resume`,
    () => ({ opId: op(), version: 'outdated' }),
  ),
  cancelRequest: send(
    'post',
    (w) => `${base}/requests/${w.itemId}/cancel`,
    () => ({ opId: op(), version: 'outdated' }),
  ),
  releaseRequest: send(
    'post',
    (w) => `${base}/requests/${w.itemId}/release`,
    () => ({ opId: op(), version: 'outdated' }),
  ),
  closeRequest: send(
    'post',
    (w) => `${base}/requests/${w.itemId}/close`,
    () => ({ opId: op(), version: 'outdated' }),
  ),
  workPolicy: get(() => `${base}/work-policy`),
  saveWorkPolicy: send(
    'put',
    () => `${base}/work-policy`,
    () => ({ opId: op(), version: 99, accept: 'manual', start: 'manual', release: 'manual' }),
  ),
  workProposals: get(() => `${base}/work-proposals`),
  acceptWorkProposal: send(
    'post',
    () => `${base}/work-proposals/${randomUUID()}/accept`,
    () => ({ opId: op() }),
  ),
  declineWorkProposal: send(
    'post',
    () => `${base}/work-proposals/${randomUUID()}/decline`,
    () => ({ opId: op() }),
  ),
  retryWorkProposal: send(
    'post',
    () => `${base}/work-proposals/${randomUUID()}/file`,
    () => ({ opId: op() }),
  ),
};

const ANSWERS_NOTHING: ReadonlySet<SiteRouteName> = new Set(['file', 'threadFile']);
const AREA_CHANGES: ReadonlySet<SiteRouteName> = new Set(['renameArea', 'moveArea', 'archiveArea']);

interface Walked {
  name: string;
  status: number;
  found: string[];
}

async function walk(w: World, names: readonly SiteRouteName[], live: string): Promise<Walked[]> {
  const walked: Walked[] = [];
  for (const name of names) {
    // eslint-disable-next-line security/detect-object-injection -- name is a closed SiteRouteName.
    const reply = await CALLS[name](w);
    if (name === 'openConversation' && reply.status === 201) {
      w.conversationId = (reply.body as { data: { id: string } }).data.id;
      await talk(w);
    }
    const body: unknown = ANSWERS_NOTHING.has(name) ? {} : reply.body;
    if (AREA_CHANGES.has(name) && reply.status < 300)
      w.areaVersion = (reply.body as { data: { version: number } }).data.version;
    const allowedText = name === 'me' ? ['Other', 'https://other.example.com'] : [];
    walked.push({
      name: `${live}${name}`,
      status: reply.status,
      found: forbiddenIn(body, { planted: w.planted, allowedText }),
    });
  }
  return walked;
}

const READS = (Object.keys(SITE_ROUTES) as SiteRouteName[]).filter(
  // eslint-disable-next-line security/detect-object-injection -- name is a closed SiteRouteName.
  (name) => SITE_ROUTES[name].method === 'GET',
);
const ENDS_THE_CONVERSATION: SiteRouteName = 'nextConversation';
const WRITES = [
  ...(Object.keys(SITE_ROUTES) as SiteRouteName[]).filter(
    (name) => !READS.includes(name) && name !== ENDS_THE_CONVERSATION,
  ),
  ENDS_THE_CONVERSATION,
];

describe('nothing forbidden in any /site/v1 answer', () => {
  it.each(ROLES)('for a %s: first load, every write, then live', async (role) => {
    const w = await world(role);
    const first = await walk(w, READS, '');
    const writes = await walk(w, WRITES, '');
    const live = await walk(w, READS, 'live ');
    const all = [...first, ...writes, ...live];
    expect(all.map((row) => row.name).slice(0, READS.length + WRITES.length)).toEqual([
      ...READS,
      ...WRITES,
    ]);
    expect(
      all.filter((row) => row.status >= 500).map((row) => `${row.name} ${row.status}`),
    ).toEqual([]);
    expect(all.flatMap((row) => row.found.map((found) => `${row.name} ${found}`))).toEqual([]);
    const answered = new Set(
      all.filter((row) => row.status < 300).map((row) => row.name.replace(/^live /, '')),
    );
    const unread = READS.filter((name) => !answered.has(name));
    expect(unread).toEqual(UNREAD.get(role));
    if (role === 'product_owner')
      expect(
        WRITES.filter((name) => !answered.has(name)),
        'writes a product owner was refused',
      ).toEqual(EXPECTED_REFUSALS);
  });

  it('has a declared permission for every route of the contract', () => {
    const undeclared = Object.entries(SITE_ROUTES)
      .filter(([, route]) => routeAccess(route.method, `/site/v1${route.path}`) === undefined)
      .map(([name]) => name);
    expect(undeclared).toEqual([]);
  });

  it('finds a planted field name, pattern and value', () => {
    expect(forbiddenIn({ data: { repositoryId: 'r' } })).toHaveLength(1);
    expect(forbiddenIn({ data: { text: 'see apps/api/src/server.ts' } })).toHaveLength(1);
    expect(forbiddenIn({ data: [{ note: 'by claude' }] })).toHaveLength(1);
    expect(
      forbiddenIn({ data: { name: 'Other customer' } }, { planted: ['Other customer'] }),
    ).toEqual(['$.data.name: planted value Other customer']);
    expect(
      forbiddenIn({ data: { title: 'Export', status: { station: 'design_review' } } }),
    ).toEqual([]);
  });
});

const UNREAD = new Map<(typeof ROLES)[number], readonly SiteRouteName[]>([
  [
    'viewer',
    [
      'conversation',
      'conversationEvents',
      'questions',
      'workPolicy',
      'workProposals',
      'conversationFiles',
      'threadFiles',
      'threadFile',
    ],
  ],
  ['requester', ['workPolicy', 'workProposals', 'threadFile']],
  ['product_owner', ['threadFile']],
]);

const EXPECTED_REFUSALS: readonly SiteRouteName[] = [
  'answerConversation',
  'acceptProposal',
  'dismissProposal',
  'undoProposal',
  'closeConversation',
  'editRequest',
  'answerQuestions',
  'startRequest',
  'holdRequest',
  'resumeRequest',
  'cancelRequest',
  'releaseRequest',
  'closeRequest',
  'saveWorkPolicy',
  'acceptWorkProposal',
  'declineWorkProposal',
  'retryWorkProposal',
];
