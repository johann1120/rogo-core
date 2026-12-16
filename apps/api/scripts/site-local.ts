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

process.umask(0o077);
const dir = await fs.mkdtemp(path.join(tmpdir(), 'site-'));
const file = (name: string) => path.join(dir, name);
const operator = 'auth0|site-local';
const settings = {
  ROGO_GRANTS: 'stored',
  ROGO_ALL_ACCESS_SUBJECTS: operator,
  SITE_PORT: '19313',
  SITE_HOST: '127.0.0.1',
  SITE_TLS_CERT_FILE: file('server.crt'),
  SITE_TLS_KEY_FILE: file('server.key'),
  SITE_TLS_CA_FILE: file('ca.crt'),
  SITE_ACCESS_KEYS_FILE: file('public.json'),
  AGENT_SESSION_SCRIPTED: 'true',
  DATA_DIR: dir,
  SOURCE_ROOT: file('source'),
  TEMPORAL_TASK_QUEUE: 'rogo-site-local',
};
Object.assign(process.env, settings);
execFileSync('/bin/bash', [path.join(import.meta.dirname, 'make-fixture-repo.sh')], {
  cwd: dir,
  stdio: 'pipe',
});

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
  for (const name of ['server', 'client']) {
    const extensions =
      name === 'server'
        ? 'extendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1'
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
    const jwt = await new SignJWT({ email })
      .setIssuer(accessIssuer('site-local'))
      .setAudience(audience)
      .setSubject(randomUUID())
      .setProtectedHeader(header)
      .setIssuedAt(now - 120)
      .setExpirationTime(role === 'expired' ? now - 60 : now + 30 * 86_400)
      .sign(key.privateKey);
    await put(`${role}.jwt`, jwt);
  };
  const script = async (customerId: string, ideaId: string) => {
    const turns = [
      { on: 'open', steps: [{ say: 'How can I help with the product?' }] },
      {
        on: 'message',
        steps: [
          {
            say: 'I can rename the preview idea to make the phone layout clear.',
            chunks: 3,
            ms: 150,
          },
          {
            tool: 'mcp__product__idea_edit',
            input: {
              customerId,
              opId: randomUUID(),
              ideaId,
              baseVersion: 1,
              title: 'Preview cards at phone width',
              reason: 'Make the annual rate readable on a phone.',
            },
          },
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
const { prisma: db } = await wireInfrastructurePorts();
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
const client = await db.client.create({ data: { name: 'Local studio' } });
const customer = await db.customer.create({ data: { clientId: client.id, name: 'Example cards' } });
const customerId = customer.id;
const cert = await openAsBlob(file('client.crt'));
const site = await getSiteStore().add({
  customerId,
  certificate: new X509Certificate(await cert.text()).fingerprint256,
  accessTeam: 'site-local',
  accessAudience: randomUUID(),
  name: 'Example cards',
  link: 'https://local.invalid',
});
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
    data: { customerId, name: `Visuals ${String(count)}` },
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
  const repositoryId = repository.id;
  await db.productRepository.create({ data: { ...scope, repositoryId } });
  const add = async (title: string, parentId: string | null, functionalAreaId?: string) => {
    const area = await db.productArea.create({ data: { ...scope, title, parentId } });
    if (functionalAreaId)
      await db.productAreaMapping.create({
        data: {
          ...scope,
          repositoryId,
          areaId: area.id,
          functionalAreaId,
          revision: 'local',
        },
      });
    return area.id;
  };
  const root = await add('Product views', null, 'sample-app');
  const area = await add('Cards', root, 'arithmetic');
  const destination = await add('Labels', root, 'reliability');
  await add('Card layout', area);
  const idea = await db.productIdea.create({
    data: { ...scope, projectId: project.id, title: 'Preview cards', createdBy: writer.actor.sub },
  });
  await files.script(customerId, idea.id);
  for (const { id, role } of enrolled) await assign(id, productId, role);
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
  return { ids, place };
}
let active = await seed();
async function control(cmd: string) {
  switch (cmd) {
    case 'reset': {
      active = await seed();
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
      CORE_API_URL: 'https://127.0.0.1:19313',
      CORE_CLIENT_CERT_FILE: file('client.crt'),
      CORE_CLIENT_KEY_FILE: file('client.key'),
      CORE_CA_FILE: file('ca.crt'),
      days: 30,
      product: active.ids.product,
    },
    'site_local.ready',
  );
});
