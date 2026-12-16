// Accepted facts delivered by functional area (verified-review-cycle 10.2): the document delivery
// every doer and reviewer goes through (`resolveDocumentsForActivity`) hands a run the facts of
// the areas its change request meets, as a `reference` document per area — from the store before
// the file lands, never a sibling area's —; and the submit gate checks a `doc_fact` claim on a
// facts document against them (the claim rule, on the gate context's known facts). A judged
// submission's refuted, document-evidenced claim reaches the proposal path (10.1), its area from
// the worktree's code map.

/* eslint-disable security/detect-non-literal-fs-filename -- paths in a temp tree the spec made */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Claim, DocumentIndex } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ReviewProtocolAdapter } from '../../../src/change-requests/core/review-protocol/adapter.js';
import {
  claimsObserverOf,
  gateSubmit,
  judgedGateContext,
} from '../../../src/change-requests/core/structured-contract/build-config.js';
import { withKnownFactTexts } from '../../../src/change-requests/core/structured-contract/claim-facts.js';
import type { CheckedClaim } from '../../../src/change-requests/core/structured-contract/claim-rule.js';
import { judgeGate } from '../../../src/change-requests/core/structured-contract/obligations.js';
import { FUNCTIONAL_AREA_LIST_PATH } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import { resolveDocumentsForActivity } from '../../../src/governance/core/document-driven-governance/resolve.js';
import { knownFactTextsOf } from '../../../src/governance/core/known-facts/delivery.js';
import { knownFactsEnginePortOf } from '../../../src/governance/core/known-facts/engine-port.js';
import { factDocumentPath } from '../../../src/governance/core/known-facts/fact.js';
import { KnownFactsService } from '../../../src/governance/core/known-facts/service.js';
import { NO_HANDOFF } from '../../../src/governance/core/known-facts/transitions.js';
import { InMemoryKnownFactStore } from '../../../src/governance/core/ports/__fakes__/InMemoryKnownFactStore.js';
import {
  registerDocumentCatalog,
  resetDocumentCatalog,
} from '../../../src/governance/core/ports/DocumentCatalog.port.js';
import {
  registerKnownFactStore,
  resetKnownFactStore,
} from '../../../src/governance/core/ports/KnownFacts.port.js';

const REPO = 'repo-rogo';
const AT = '2026-11-04T10:00:00.000Z';
const LIST = `functionalAreas:
  - id: platform
    name: Platform
    purpose: The platform.
  - id: database
    name: Database
    purpose: The schema.
    parent: platform
  - id: migrations
    name: Migrations
    purpose: The migrations.
    parent: database
  - id: project-docs
    name: Project docs
    purpose: The docs.
    parent: platform
  - id: web
    name: Web
    purpose: The web app.
`;
const DEPLOY = `# Deploy

### A failed migration

A migration that fails is recorded as failed in \`_prisma_migrations\`, and from then on every
\`prisma migrate deploy\` refuses with **P3009** — so every api start fails the same way, and
restarting the container does not recover it.
`;
const QUOTE =
  'A migration that fails is recorded as failed in `_prisma_migrations`, and from then on every `prisma migrate deploy` refuses with **P3009**';

async function seed(store: InMemoryKnownFactStore, area: string, key: string, status = 'accepted') {
  const { fact } = await store.insertIfAbsent({
    repositoryId: REPO,
    functionalArea: area,
    factKey: key,
    statement: `A fact of ${area}.`,
    source: { path: '_docs/deploy.md', line: 3, section: 'A failed migration', quote: QUOTE },
    origin: { changeRequestId: 'cr-14', claimId: 'k01', claimStatement: 'it re-applies' },
    status: status as 'accepted',
    decidedBy: 'auth0|ann',
    decidedAt: AT,
    retirement: null,
    handoff: { ...NO_HANDOFF, state: 'pending' },
    createdAt: AT,
    updatedAt: AT,
  });
  return fact;
}

const FILES: ReadonlyMap<string, string> = new Map([
  [FUNCTIONAL_AREA_LIST_PATH, LIST],
  ['_docs/deploy.md', DEPLOY],
]);

async function delivered(activityType: string, areas: { primary: string; touched: string[] }) {
  const profile = await resolveDocumentsForActivity({
    source: {
      allPaths: [...FILES.keys()],
      read: (relPath) => Promise.resolve(FILES.get(relPath) ?? null),
    },
    worktreePath: '/wt/cr-15',
    activityType,
    mode: 'resolve',
    areas,
    position: {
      repositoryId: REPO,
      changeRequestId: 'cr-15',
      branch: 'feature/cr-15',
      crDocsDirRel: '_rogo/change-requests/CR-15-x',
      phaseId: null,
    },
  });
  return profile?.entries ?? [];
}

describe('delivery by functional area (10.2)', () => {
  let store: InMemoryKnownFactStore;
  const EMPTY: DocumentIndex = { documents: [], warnings: [] };

  beforeEach(() => {
    store = new InMemoryKnownFactStore();
    registerKnownFactStore(store);
    registerDocumentCatalog({ compile: () => Promise.resolve(EMPTY) });
  });

  afterEach(() => {
    resetKnownFactStore();
    resetDocumentCatalog();
  });

  it('a doer and its reviewer of a change request meeting the area are delivered its facts', async () => {
    await seed(store, 'migrations', 'deploy-md-aaaa1111');
    await seed(store, 'web', 'deploy-md-bbbb2222');
    for (const activityType of ['detailed_design', 'detailed_design_review_l1', 'developer']) {
      const entries = await delivered(activityType, { primary: 'migrations', touched: [] });
      expect(
        entries.map((entry) => [entry.id, entry.kind, entry.functionalAreas]),
        activityType,
      ).toEqual([['known-facts.migrations', 'reference', ['migrations']]]);
      expect(entries[0]?.sourceFile).toBe(factDocumentPath('migrations'));
      expect(entries[0]?.body).toContain('deploy-md-aaaa1111');
    }
  });

  it('a parent area meets it, a sibling never does', async () => {
    await seed(store, 'migrations', 'deploy-md-aaaa1111');
    expect(
      (await delivered('detailed_design', { primary: 'database', touched: [] })).map((e) => e.id),
    ).toEqual(['known-facts.migrations']);
    expect(
      (await delivered('detailed_design', { primary: 'web', touched: [] })).map((e) => e.id),
    ).toEqual([]);
  });

  it('a fact on an ancestor area reaches a change request at any area below it (the documents’ rule)', async () => {
    // What the bench saw with a fact filed under the root's `shared`: every change request touching
    // one of its descendants is delivered it. The rule is right; the filing was not (`claimedAreasOf`).
    await seed(store, 'platform', 'deploy-md-pppp0000');
    expect(
      (await delivered('detailed_design', { primary: 'migrations', touched: [] })).map((e) => e.id),
    ).toEqual(['known-facts.platform']);
    expect(
      (await delivered('detailed_design', { primary: 'web', touched: [] })).map((e) => e.id),
    ).toEqual([]);
  });

  it('a proposed or declined fact is not delivered, and with no store none is', async () => {
    await seed(store, 'migrations', 'deploy-md-aaaa1111', 'proposed');
    await seed(store, 'migrations', 'deploy-md-cccc3333', 'declined');
    expect(await delivered('detailed_design', { primary: 'migrations', touched: [] })).toEqual([]);
    resetKnownFactStore();
    expect(await delivered('detailed_design', { primary: 'migrations', touched: [] })).toEqual([]);
  });
});

// ── the submit gate ──────────────────────────────────────────────────────────

interface Payload {
  claims: Claim[];
}

const reviewProtocol = {
  side: 'doer',
  anchorKinds: [],
  contextOf: () => null,
  decisionsOf: () => [],
  whatChanged: () => [],
  claimsOf: (payload: Payload) => payload.claims,
} as unknown as ReviewProtocolAdapter<Payload, Record<string, unknown>>;

const doer = {
  id: 'claiming_doer@1',
  activityType: 'claiming_doer',
  submitTool: 'submit_claiming_doer',
  gate: (): string | null => null,
  reviewProtocol,
};

const KEY = 'deploy-md-aaaa1111';
const FACT_DOC = factDocumentPath('migrations');

function factClaim(expected: string): Claim {
  return {
    id: 'k1',
    kind: 'doc_fact',
    statement: 'A failed migration is not re-applied on restart',
    subject: { path: FACT_DOC, symbol: KEY },
    locators: [],
    expected,
  };
}

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'known-facts-gate-'));
  await mkdir(path.join(root, '_docs/_rogo'), { recursive: true });
  await mkdir(path.join(root, '_rogo'), { recursive: true });
  await writeFile(path.join(root, '_docs/deploy.md'), DEPLOY);
  await writeFile(path.join(root, FUNCTIONAL_AREA_LIST_PATH), LIST);
  await writeFile(path.join(root, '_docs/_rogo/policy.yaml'), 'functionalAreas: [project-docs]\n');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function judge(claim: Claim) {
  const store = new InMemoryKnownFactStore();
  const fact = await seed(store, 'migrations', KEY);
  const ctx = withKnownFactTexts({}, knownFactTextsOf([fact]));
  const payload = { claims: [claim] };
  const judged = await judgedGateContext(doer, payload, ctx, root);
  return judgeGate(doer, payload, judged);
}

describe('a doc_fact claim checks against the accepted facts at the gate (10.2)', () => {
  it('holds on the fact’s words before its file is in the worktree', async () => {
    expect(await judge(factClaim('refuses with **P3009**'))).toBeNull();
  });

  it('refuses a claim the fact contradicts, with the fact and its source as evidence', async () => {
    const refusal = await judge(factClaim('the next container start re-applies it'));
    expect(refusal?.codes).toEqual(['claim_refuted']);
    expect(refusal?.reason).toContain(`the quote is not in known fact ${KEY} (_docs/deploy.md:3)`);
  });

  it('without the facts, the same claim on the absent file is refuted for the file', async () => {
    const payload = { claims: [factClaim('refuses with **P3009**')] };
    const judged = await judgedGateContext(doer, payload, {}, root);
    expect(judgeGate(doer, payload, judged)?.reason).toContain('no file at this path');
  });
});

describe('a judged submission’s refuted doc-evidenced claim is proposed as a fact (10.1)', () => {
  it('the gate tells every checked claim; the port proposes the refuted one, area from the code map', async () => {
    const checked: CheckedClaim[][] = [];
    const tool = gateSubmit(
      {
        name: doer.submitTool,
        description: '',
        inputSchema: {},
        handler: () => Promise.resolve({ submitted: true }),
      },
      { ...doer, schema: { safeParse: (raw: unknown) => ({ success: true, data: raw }) } } as never,
      {},
      () => Promise.resolve(),
      undefined,
      {
        worktreeRoot: root,
        onJudged: claimsObserverOf(doer, (claims) => {
          checked.push([...claims]);
          return Promise.resolve();
        }),
      },
    );
    const claim: Claim = {
      id: 'k01',
      kind: 'doc_fact',
      statement: 'the next container start runs it again',
      subject: { path: '_docs/deploy.md', symbol: 'A failed migration' },
      locators: [],
      expected: 'the next container start runs it again',
    };
    await expect(tool.handler({ claims: [claim] }, {} as never)).rejects.toThrow(/claim/u);
    expect(checked).toHaveLength(1);
    const [refuted] = checked[0] ?? [];
    expect(refuted?.check.outcome).toBe('refuted');

    const store = new InMemoryKnownFactStore();
    const service = new KnownFactsService({
      store,
      changeRequests: {
        describe: () => Promise.resolve({ repositoryId: REPO, crNumber: 14 }),
        standing: () => Promise.resolve({ state: 'open' }),
      },
    });
    if (refuted?.check.outcome !== 'refuted') throw new Error('expected a refutation');
    await knownFactsEnginePortOf(service).propose({
      changeRequestId: 'cr-14',
      activityRecordId: 'rec-1',
      activityType: 'detailed_design',
      worktreePath: root,
      areas: { primary: 'migrations', touched: [] },
      refutations: [{ claim: refuted.claim, evidence: refuted.check.evidence }],
    });
    const facts = await store.list({ repositoryId: REPO });
    expect(facts.map((fact) => [fact.status, fact.functionalArea, fact.source.path])).toEqual([
      ['proposed', 'project-docs', '_docs/deploy.md'],
    ]);

    // A document only the root's catch-all covers is unclaimed: the fact goes to the change
    // request's primary area, never to the catch-all every change request meets by ancestry.
    await rm(path.join(root, '_docs/_rogo'), { recursive: true });
    await writeFile(path.join(root, '_rogo/policy.yaml'), 'functionalAreas: [platform]\n');
    const other = new InMemoryKnownFactStore();
    await knownFactsEnginePortOf(
      new KnownFactsService({
        store: other,
        changeRequests: {
          describe: () => Promise.resolve({ repositoryId: REPO, crNumber: 14 }),
          standing: () => Promise.resolve({ state: 'open' }),
        },
      }),
    ).propose({
      changeRequestId: 'cr-14',
      activityRecordId: 'rec-1',
      activityType: 'detailed_design',
      worktreePath: root,
      areas: { primary: 'migrations', touched: ['web'] },
      refutations: [{ claim: refuted.claim, evidence: refuted.check.evidence }],
    });
    expect((await other.list({ repositoryId: REPO })).map((fact) => fact.functionalArea)).toEqual([
      'migrations',
    ]);
  });
});
