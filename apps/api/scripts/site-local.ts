import { execFileSync } from 'node:child_process';
import { randomUUID, X509Certificate } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import * as fs from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { CATALOG_AGENT_IDS } from '../src/agent-execution/core/assignments/global-default-policy.js';
import { accessIssuer } from '../src/organization/core/ports/AccessTokens.port.js';
import { siteSubject } from '../src/shared/core/domain/site-subject.js';

const database = new URL(process.env['DATABASE_URL'] ?? '');
if (
  process.env['NODE_ENV'] === 'production' ||
  !['127.0.0.1', 'localhost'].includes(database.hostname) ||
  database.port !== '19303' ||
  !/^\/rogo_site_local_[a-z0-9_]+$/.test(database.pathname)
)
  throw new Error('Use a seeded rogo_site_local_* database in Core local on port 19303.');

const hosted = process.env['SITE_LOCAL_HOST'];
if (hosted && !/^[a-z]+[.]invalid$/.test(hosted))
  throw new Error('Use an isolated .invalid hostname');
const realModel = process.env['SITE_LOCAL_REAL_MODEL'] === '1';
if (realModel && !process.env['CLAUDE_CODE_OAUTH_TOKEN'])
  throw new Error('The real site fixture needs a Claude Code subscription login.');

process.umask(0o077);
const dir = await fs.mkdtemp(path.join(tmpdir(), 'site-'));
const file = (name: string) => path.join(dir, name);
const operator = 'auth0|site-local';
const settings = {
  ROGO_GRANTS: 'stored',
  ROGO_ALL_ACCESS_SUBJECTS: operator,
  SITE_PORT: process.env['SITE_LOCAL_PORT'] ?? '19313',
  SITE_HOST: '127.0.0.1',
  SITE_TLS_CERT_FILE: file('server.crt'),
  SITE_TLS_KEY_FILE: file('server.key'),
  SITE_TLS_CA_FILE: file('ca.crt'),
  SITE_ACCESS_KEYS_FILE: file('public.json'),
  AGENT_SESSION_SCRIPTED: realModel ? 'false' : 'true',
  DATA_DIR: dir,
  SOURCE_ROOT: file('source'),
  TEMPORAL_TASK_QUEUE: 'rogo-site-local',
};
Object.assign(process.env, settings);
execFileSync('/bin/bash', [path.join(import.meta.dirname, 'make-fixture-repo.sh')], {
  cwd: dir,
  stdio: 'pipe',
});

await fs.cp(file('fixtures/sample-repo.git'), file('fixtures/display.git'), { recursive: true });
const openssl = (...args: string[]) =>
  execFileSync('/usr/bin/openssl', args, { cwd: dir, stdio: 'pipe' });
async function prepareFiles(storage: Pick<typeof fs, 'writeFile' | 'mkdir'>) {
  const scripts = file('e2e-scripts/sessions');
  await storage.mkdir(scripts, { recursive: true });
  const put = async (name: string, content: string) => {
    if (path.basename(name) !== name) throw new Error('Invalid filename');
    await storage.writeFile(file(name), content, { flag: 'wx', mode: 0o600 });
  };
  openssl(
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '31',
    '-subj',
    '/CN=Core local',
    '-addext',
    'basicConstraints=critical,CA:TRUE',
    '-keyout',
    'ca.key',
    '-out',
    'ca.crt',
  );
  for (const name of ['server', 'client', 'unknown', 'rotated']) {
    const extensions =
      name === 'server'
        ? 'extendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1,DNS:host.docker.internal'
        : 'extendedKeyUsage=clientAuth';
    await put(`${name}.ext`, extensions);
    openssl(
      'req',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      `${name}.key`,
      '-out',
      `${name}.csr`,
      '-subj',
      `/CN=${name}`,
    );
    openssl(
      'x509',
      '-req',
      '-in',
      `${name}.csr`,
      '-CA',
      'ca.crt',
      '-CAkey',
      'ca.key',
      '-CAcreateserial',
      '-days',
      '30',
      '-extfile',
      `${name}.ext`,
      '-out',
      `${name}.crt`,
    );
  }
  const key = await generateKeyPair('RS256');
  const header = { alg: 'RS256', kid: randomUUID() };
  await put(
    'public.json',
    JSON.stringify({ keys: [{ ...(await exportJWK(key.publicKey)), ...header }] }),
  );
  const token = async (role: string, email: string, audience: string) => {
    const now = Math.floor(Date.now() / 1000);
    const jwt = await new SignJWT(role === 'missing' ? {} : { email })
      .setIssuer(accessIssuer('site-local'))
      .setAudience(audience)
      .setSubject(randomUUID())
      .setProtectedHeader(header)
      .setIssuedAt(now - 120)
      .setExpirationTime(role === 'expired' ? now - 60 : now + 30 * 86_400)
      .sign(key.privateKey);
    await put(`${role}.jwt`, jwt);
  };
  const script = async (input: Record<string, unknown>) => {
    const turns = [
      {
        on: 'open',
        steps: [
          {
            say: 'I can calculate monthly totals first and then show the statement.',
            chunks: 3,
            ms: 150,
          },
          {
            tool: 'mcp__site__site_make_file',
            input: {
              name: 'Requests',
              format: 'csv',
              content: 'title,status\nExport monthly statements,todo\n',
            },
          },
          { tool: 'mcp__product__product_work_create', input },
        ],
      },
    ];
    await storage.writeFile(path.join(scripts, 'assist.json'), JSON.stringify({ turns }));
  };
  return { token, script };
}
const files = await prepareFiles(fs);
const { env } = await import('../src/env.js');
const { getLogger } = await import('../src/logger.js');
const { wireInfrastructurePorts } = await import('../src/infrastructure/wiring.js');
const { getPeopleStore } = await import('../src/organization/core/ports/PeopleStore.port.js');
const { getSiteStore } = await import('../src/organization/core/ports/SiteStore.port.js');
const { getSiteWrites } = await import('../src/product/core/site/site-writes.js');
const { getForwardedQuestions } = await import(
  '../src/work-tracking/core/ports/ForwardedQuestions.port.js'
);
const { registerSimilarRequestJudge } = await import(
  '../src/product/core/ports/SimilarRequestJudge.port.js'
);
const { startSiteListener } = await import('../src/platform/infrastructure/site/site-listener.js');
const { buildSiteApp } = await import('../src/server.js');
const { getProductWorkService } = await import('../src/product/core/work/ProductWorkService.js');
const choices = new Map<string, string>();
const { prisma: db } = await wireInfrastructurePorts((draft) => {
  const repositoryId = draft.projectIds.map((id) => choices.get(id)).find((id) => id !== undefined);
  return Promise.resolve(
    repositoryId
      ? [{ repositoryId, functionalAreaId: 'arithmetic', reason: 'Calculate amounts' }]
      : [],
  );
});
const { registerHeadlessIntakeLauncher } = await import(
  '../src/change-requests/core/cr-intake/ports/HeadlessIntakeLauncher.port.js'
);
const { registerWorkSignal } = await import('../src/dispatch/core/ports/WorkSignal.port.js');
const { getRequestSignals } = await import(
  '../src/work-tracking/core/ports/RequestSignals.port.js'
);
const { getInFlightService } = await import('../src/dispatch/core/in-flight/InFlightService.js');
registerWorkSignal({
  async changed(customerId, subject, created = false) {
    getInFlightService().invalidate(customerId);
    await getRequestSignals().subject(customerId, subject, created);
  },
});
const { createServer: createHttpServer } = await import('node:http');
const { setupRealtime } = await import(
  '../src/shared/infrastructure/events/realtime/setupRealtime.js'
);
setupRealtime({
  httpServer: createHttpServer(),
  verifier: () => Promise.reject(new Error('Local site does not accept socket connections')),
  ping: { intervalMs: 25_000, timeoutMs: 20_000 },
});
registerHeadlessIntakeLauncher({
  launch: ({ intakeId }) => {
    getLogger().debug({ intakeId }, 'site_local.intake_held');
    return Promise.resolve();
  },
});
registerSimilarRequestJudge({
  pick: ({ candidates }) =>
    Promise.resolve(
      candidates.slice(0, 1).map(({ key }) => ({ key, reason: 'Another request about cards.' })),
    ),
});
const people = getPeopleStore();
await people.bootstrap([operator]);
const customerName = process.env['SITE_LOCAL_CUSTOMER'] ?? 'Example cards';
const client = await db.client.create({ data: { name: 'Local studio' } });
const customer = await db.customer.create({ data: { clientId: client.id, name: customerName } });
const customerId = customer.id;
const cert = await openAsBlob(file('client.crt'));
const site = await getSiteStore().add({
  customerId,
  certificate: new X509Certificate(await cert.text()).fingerprint256,
  accessTeam: 'site-local',
  accessAudience: randomUUID(),
  name: customerName,
  link: `https://${hosted ?? 'local.invalid'}`,
});
const { getAreaSynchronizationService } = await import(
  '../src/product/core/areas/AreaSynchronizationService.js'
);
await getAreaSynchronizationService()
  .settingWriter()
  .set({ level: 'customer', id: customerId }, 0, operator);
await db.activityAgent.create({
  data: {
    activityType: 'assist',
    scopeLevel: 'customer',
    scopeId: customerId,
    agentId: CATALOG_AGENT_IDS.runConversation,
  },
});
const roles = ['viewer', 'requester', 'owner'] as const;
const enrolled = await Promise.all(
  roles.map(async (role) => {
    const email = `${role}-${site.id}@example.invalid`;
    const person = await people.create({
      name: role,
      identities: [{ provider: 'cloudflare', subject: email }],
    });
    await files.token(role, email, site.accessAudience);
    if (role === 'requester') {
      await files.token('missing', email, site.accessAudience);
      await files.token('expired', email, site.accessAudience);
      await files.token('foreign', email, randomUUID());
    }
    return { role, id: person.id };
  }),
);
const requester = enrolled.find((p) => p.role === 'requester');
if (!requester) throw new Error('Missing requester');
const personId = requester.id;
const writer = {
  actor: {
    kind: 'person' as const,
    sub: siteSubject(site.id, personId),
    personId,
    site: { id: site.id, customerId },
  },
  personId,
  siteId: site.id,
};
async function assign(id: string, productId: string, role: 'requester' | 'viewer' | 'owner') {
  for (const grant of await people.grantsFor(id)) await people.remove(grant.id);
  await people.give(id, role === 'owner' ? 'product_owner' : role, {
    kind: 'product',
    id: productId,
  });
}
let count = 0;
async function seed() {
  count += 1;
  const { id: productId } = await db.product.create({
    data: {
      customerId,
      name:
        (count === 1 ? process.env['SITE_LOCAL_PRODUCT'] : undefined) ?? `Visuals ${String(count)}`,
    },
  });
  const scope = { customerId, productId };
  const place = { ...scope, projectIds: null };
  const project = await db.project.create({ data: { productId, name: 'Studio' } });
  const other = await db.project.create({ data: { productId, name: 'Mobile' } });
  const repository = await db.repository.create({
    data: {
      projectId: project.id,
      name: 'sample-repo',
      repoUrl: `file://${file('fixtures/sample-repo.git')}`,
    },
  });
  const display = await db.repository.create({
    data: {
      projectId: other.id,
      name: 'display',
      repoUrl: 'file://' + file('fixtures/display.git'),
    },
  });
  await db.productRepository.create({ data: { ...scope, repositoryId: display.id } });
  const repositoryId = repository.id;
  choices.set(project.id, repositoryId);
  await db.productRepository.create({ data: { ...scope, repositoryId } });
  const add = async (title: string, parentId: string | null) => {
    const area = await db.productArea.create({ data: { ...scope, title, parentId } });
    return area.id;
  };
  const root = await add('Product views', null);
  const area = await add('Cards', root);
  const destination = await add('Labels', root);
  await add('Card layout', area);
  for (const { id, role } of enrolled) await assign(id, productId, role);
  const command = {
    customerId,
    productId,
    projectId: project.id,
    areaIds: [area],
    keepAttachmentIds: [],
    opId: randomUUID(),
    draft: {
      clientId: client.id,
      customerId,
      kind: 'request' as const,
      status: 'todo' as const,
      title: 'Export monthly statements',
      description: 'Download monthly statements.',
      projectIds: [project.id],
      functionalAreas: [],
    },
    parts: [
      {
        projectId: project.id,
        title: 'Calculate monthly totals',
        text: 'Collect the totals',
        after: [],
        functionalAreas: [],
      },
      {
        projectId: other.id,
        title: 'Download a statement',
        text: 'Show the statement',
        after: [project.id],
        functionalAreas: [],
      },
    ],
  };
  if (!realModel) await files.script({ ...command, opId: randomUUID() });
  const multipart = await getProductWorkService().create({
    ...command,
    by: { kind: 'person', sub: writer.actor.sub },
  });
  const create = async (title: string) => {
    const made = await getSiteWrites().createRequest(place, writer, {
      opId: randomUUID(),
      kind: 'request',
      title,
      text: 'Please update the card preview.',
      projectId: project.id,
      areaIds: [area],
    });
    return made.id;
  };
  const request = await create('Interest rate is cut off');
  const waiting = await create('Add Spanish labels');
  await getForwardedQuestions().forward(
    customerId,
    waiting,
    {
      text: 'Which labels should change?',
      why: 'We need the scope.',
      choices: [
        { id: 'labels', label: 'Labels only', detail: 'Keep the text' },
        { id: 'all', label: 'Everything', detail: '' },
      ],
    },
    operator,
  );
  await getForwardedQuestions().forward(
    customerId,
    waiting,
    {
      text: 'What should we show if a translation is missing?',
      why: 'This sets the fallback.',
      choices: [],
    },
    operator,
  );
  const ids = {
    product: productId,
    multipart: multipart.id,
    project: project.id,
    otherProject: other.id,
    request,
    waiting,
    root,
    area,
    destination,
    activeMatch: await create('Long product names'),
    pastMatch: await create('Previous card preview'),
    nearby: await create('Card details'),
    missing: randomUUID(),
  };
  const placed = await create('Add the card total');
  const change = await completeChange(placed, 'Add the card total', repositoryId);
  const { getChangeRequestService } = await import(
    '../src/change-requests/core/ports/ChangeRequestService.port.js'
  );
  await getChangeRequestService().mergeMetadata(change, {
    areas: [{ area: 'arithmetic', role: 'primary' }],
  });
  return { ids, place, repositoryId, changeRequestId: '' };
}
async function completeChange(
  workItemId: string,
  title: string,
  repositoryId = active.repositoryId,
) {
  const { getChangeRequestService } = await import(
    '../src/change-requests/core/ports/ChangeRequestService.port.js'
  );
  const { getWorkItemStore } = await import(
    '../src/work-tracking/core/work-items/ports/WorkItemStore.port.js'
  );
  const { createCrState } = await import('../src/change-requests/core/state/create.js');
  const { getCrStateProjection } = await import(
    '../src/change-requests/core/ports/CrStateProjection.port.js'
  );
  const change = await getChangeRequestService().create(
    {
      repositoryId,
      title,
      requirements: title,
    },
    operator,
  );
  await getWorkItemStore().link(workItemId, {
    changeRequestId: change.id,
    repositoryId,
    covers: [],
    after: [],
    source: { feature: 'site-local', id: null },
  });
  const { clearFor } = await import('../src/change-requests/core/state/clear.js');
  const { getWorkflowDefinitionService } = await import(
    '../src/change-requests/core/ports/WorkflowDefinitionService.port.js'
  );
  const { hashDefinitions } = await import(
    '../src/change-requests/core/domain/definition-snapshot.js'
  );
  const definitions = getWorkflowDefinitionService();
  const snapshot = {
    cr: await definitions.resolveDefault('cr'),
    phase: await definitions.resolveDefault('phase'),
  };
  const definitionHash = hashDefinitions(snapshot);
  await getChangeRequestService().recordDefinition(change.id, {
    ...snapshot,
    hash: definitionHash,
  });
  const { state } = clearFor(createCrState({ crId: change.id, definitionHash }), {
    kind: 'terminal',
    outcome: 'completed',
    at: new Date().toISOString(),
  });
  await getCrStateProjection().project(state, change.id);
  getInFlightService().invalidate(customerId);
  return change.id;
}
async function progressCases() {
  const { getCrStore } = await import('../src/change-requests/core/ports/CrStore.port.js');
  const { getWorkItemStore } = await import(
    '../src/work-tracking/core/work-items/ports/WorkItemStore.port.js'
  );
  const { getFinishedActivities, registerFinishedActivities } = await import(
    '../src/change-requests/core/ports/FinishedActivities.port.js'
  );
  const { activeMatch, pastMatch, nearby, request } = active.ids;
  const parallel = await completeChange(activeMatch, 'Check design and preview');
  const correction = await completeChange(pastMatch, 'Correct the preview');
  const missing = await completeChange(nearby, 'Missing updates');
  const done = await completeChange(request, 'Ready for release');
  const attempts = getCrStore().attempts;
  const base = Date.now() - 60_000;
  async function record(
    changeRequestId: string,
    activityType: string,
    offset: number,
    status = 'success',
  ) {
    const id = randomUUID();
    await attempts.start({
      id,
      changeRequestId,
      activityType,
      phaseId: null,
      agentId: CATALOG_AGENT_IDS.runConversation,
      attemptNumber: 1,
      inputData: {},
      correlationId: changeRequestId,
      headAtStart: null,
      deploySha: null,
      taskQueue: null,
      startedAt: new Date(base + offset),
      placement: null,
      retry: false,
      placeOnRetry: false,
    });
    await attempts.update(id, { status, completedAt: new Date(base + offset + 10_000) });
  }
  await record(parallel, 'local_verification', 0);
  await record(parallel, 'cr_reviewer', 1000);
  await record(correction, 'cr_reviewer', 0, 'failed');
  await record(correction, 'developer', 15_000);
  await record(correction, 'local_verification', 30_000);
  await record(done, 'integration_review', 0);
  const store = getWorkItemStore();
  const item = await store.findById(customerId, request);
  if (!item) throw new Error('Missing release fixture');
  await store.setStatus(
    customerId,
    request,
    { status: 'done', cancelReason: null, duplicateOfId: null },
    item.updatedAt,
  );
  const reader = getFinishedActivities();
  const actual = await reader.of([parallel, correction, done]);
  const sequence = (id: string) =>
    actual.get(id)?.activities.map((a) => [a.activityType, a.outcome]);
  getLogger().info(
    { parallel: sequence(parallel), correction: sequence(correction), done: sequence(done) },
    'site_local.delivery',
  );
  registerFinishedActivities({
    async of(ids) {
      const result = await reader.of(ids);
      result.delete(missing);
      return result;
    },
  });
  getInFlightService().invalidate(customerId);
  return () => {
    registerFinishedActivities(reader);
  };
}
let restoreReader: (() => void) | undefined;
let active = await seed();
async function control(cmd: string) {
  switch (cmd) {
    case 'complete': {
      active.changeRequestId = await completeChange(
        active.ids.multipart,
        'Calculate monthly totals',
      );
      break;
    }
    case 'merge': {
      const { getDispatchStore } = await import('../src/dispatch/core/ports/DispatchStore.port.js');
      await getDispatchStore().recordMergeSeen({
        customerId,
        changeRequestId: active.changeRequestId,
        sha: 'a'.repeat(40),
      });
      getInFlightService().invalidate(customerId);
      break;
    }
    case 'progress': {
      restoreReader ??= await progressCases();
      break;
    }
    case 'reset': {
      restoreReader?.();
      restoreReader = undefined;
      active = await seed();
      break;
    }
    case 'rotate-client': {
      const { certificateFingerprint } = await import(
        '../src/organization/core/ports/SiteStore.port.js'
      );
      const rotated = await openAsBlob(file('rotated.crt'));
      const next = new X509Certificate(await rotated.text());
      await db.site.update({
        where: { id: site.id },
        data: { certificate: certificateFingerprint(next.fingerprint256) },
      });
      break;
    }
    case 'reassign-email': {
      const from = { provider: 'cloudflare', subject: `requester-${site.id}@example.invalid` };
      await people.replaceIdentity(personId, from, {
        ...from,
        subject: `former-${site.id}@example.invalid`,
      });
      await people.create({ name: 'New owner', identities: [from] });
      break;
    }
    case 'remove-access': {
      for (const grant of await people.grantsFor(personId)) await people.remove(grant.id);
      break;
    }
    case 'revoke': {
      await assign(personId, active.ids.product, 'viewer');
      break;
    }
    case 'emit': {
      await getSiteWrites().addNote(active.place, writer, active.ids.request, {
        opId: randomUUID(),
        text: 'Changed',
      });
      break;
    }
    case 'ids': {
      break;
    }
    default: {
      throw new Error('Unknown fixture operation');
    }
  }
  return active.ids;
}
const local = createServer((socket) => {
  socket.once('data', (data: Buffer) => {
    void control(data.toString().trim()).then(
      (ids) => socket.end(JSON.stringify(ids)),
      (error: unknown) => {
        getLogger().error({ err: error }, 'site_local.fixture_failed');
        socket.end('{}');
      },
    );
  });
});
local.listen(file('control.sock'));
startSiteListener(env, buildSiteApp, () => {
  getLogger().info(
    {
      ...settings,
      CORE_API_URL: `https://127.0.0.1:${settings.SITE_PORT}`,
      CORE_CLIENT_CERT_FILE: file('client.crt'),
      CORE_CLIENT_KEY_FILE: file('client.key'),
      CORE_CA_FILE: file('ca.crt'),
      days: 30,
      product: active.ids.product,
    },
    'site_local.ready',
  );
});
