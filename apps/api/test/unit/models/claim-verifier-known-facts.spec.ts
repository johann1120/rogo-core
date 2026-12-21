// verified-review-cycle 10.2 — the reading claim verifier is asked with the run's accepted known
// facts on the functional area of each claim's file: before the questions, labelled as a person's
// acceptance of a document's words (context to check, never an answer), each question naming the
// facts on its area; never the claim's answer. Which facts a question gets is the documents' area
// rule over the claim's subject (`factsForSubjects`). The prompt's version says so (@3). On a fake
// Codex runner, as the adapter's own spec.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type IHeadlessAgentRunner,
  type RunParams,
  registerHeadlessRunner,
  resetHeadlessRunners,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { noRun } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import { compileAreaIndexFromFiles } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import {
  claimedAreasOf,
  factsForSubjects,
} from '../../../src/governance/core/known-facts/engine-port.js';
import type { KnownFactRecord } from '../../../src/governance/core/known-facts/fact.js';
import { NO_HANDOFF } from '../../../src/governance/core/known-facts/transitions.js';
import type {
  ClaimVerifierItem,
  ClaimVerifierKnownFact,
} from '../../../src/governance/core/ports/ClaimVerifier.port.js';
import {
  CLAIM_VERIFIER_PROMPT_VERSION,
  verifierPromptOf,
} from '../../../src/models/infrastructure/agents/subscriptions/claim-verifier-prompt.js';
import { SubscriptionClaimVerifier } from '../../../src/models/infrastructure/agents/subscriptions/SubscriptionClaimVerifier.js';
import {
  registerFrozenSettings,
  resetFrozenSettings,
} from '../../../src/platform/core/ports/FrozenSettings.port.js';
import { registerSettings, resetSettings } from '../../../src/platform/core/ports/Settings.port.js';
import { FakeFrozenSettings } from '../../../src/shared/core/ports/__fakes__/FakeFrozenSettings.js';
import { FakeSettings } from '../../../src/shared/core/ports/__fakes__/FakeSettings.js';
import { verifierAgentOf } from '../../_helpers/claim-verifier-agent.js';

const ORDER: ClaimVerifierItem = {
  claimId: 'k1',
  kind: 'order',
  subject: { path: 'apps/api/prisma/migrations/x.sql', symbol: 'migrate' },
  expected: ['recordTurns', 'recordRequests'],
};
const OTHER: ClaimVerifierItem = {
  claimId: 'k2',
  kind: 'exists',
  subject: { path: 'apps/web/src/page.tsx', symbol: 'Page' },
  expected: true,
};
const FACT: ClaimVerifierKnownFact = {
  key: 'deploy-md-718a35e2',
  functionalArea: 'migrations',
  statement: 'A failed migration refuses every later deploy with P3009.',
  source: { path: '_docs/deploy.md', line: 448 },
  quote: 'every `prisma migrate deploy` refuses with **P3009**',
  claimIds: ['k1'],
};

describe('the question, with known facts', () => {
  const prompt = verifierPromptOf([ORDER, OTHER], { turnsPerClaim: 10 }, [FACT]);

  it('lists the facts before the questions, as context to check, with their source', () => {
    const facts = prompt.indexOf('## Known facts');
    expect(facts).toBeGreaterThan(-1);
    expect(facts).toBeLessThan(prompt.indexOf('## Question 1 of 2'));
    expect(prompt).toContain('They are context, never an answer');
    expect(prompt).toContain(
      '- `deploy-md-718a35e2` (migrations): A failed migration refuses every later deploy with P3009. Source `_docs/deploy.md:448`',
    );
    expect(prompt).toContain('refuses with **P3009**');
  });

  it('names the facts on a question’s area under that question only', () => {
    const [, first, second] = prompt.split('## Question ');
    expect(first).toContain(
      'Known facts on this file’s functional area (above): `deploy-md-718a35e2`.',
    );
    expect(second).not.toContain('Known facts on this file');
  });

  it('is the prompt of before without facts, under the new version', () => {
    expect(verifierPromptOf([ORDER, OTHER], { turnsPerClaim: 10 })).toBe(
      verifierPromptOf([ORDER, OTHER], { turnsPerClaim: 10 }, []),
    );
    expect(verifierPromptOf([ORDER], { turnsPerClaim: 10 })).not.toContain('## Known facts');
    expect(CLAIM_VERIFIER_PROMPT_VERSION).toBe('claim-verifier@5'); // @5: the code tools (model-step-tools 10.6). @3 brought the facts; @4 the behaviour kinds (11.3);
  });
});

describe('the adapter asks with the request’s facts', () => {
  beforeEach(() => {
    registerFrozenSettings(new FakeFrozenSettings());
    registerSettings(new FakeSettings());
  });

  afterEach(() => {
    resetHeadlessRunners();
    resetFrozenSettings();
    resetSettings();
  });

  it('puts them in the prompt, and records the version on the verdict', async () => {
    const asked: RunParams[] = [];
    const runner: IHeadlessAgentRunner = {
      run(params) {
        asked.push(params);
        return Promise.resolve({
          ...noRun(),
          finalText: JSON.stringify({
            answers: [
              {
                claimId: 'k1',
                premises: [],
                steps: [],
                filesRead: [],
                answer: null,
                cannotTell: 'no',
              },
            ],
          }),
        });
      },
    };
    registerHeadlessRunner('codex', runner);
    const verifier = new SubscriptionClaimVerifier(
      { info: vi.fn(), warn: vi.fn() },
      verifierAgentOf(),
    );
    const result = await verifier.verify({
      items: [ORDER],
      knownFacts: [FACT],
      workspace: { cwd: '/worktrees/cr-15' },
      budget: { turnsPerClaim: 10, msPerClaim: 60_000 },
      scope: { repositoryId: 'repo-1', changeRequestId: 'cr-15' },
      maxUpstreamRetries: 2,
    });
    expect(asked[0]?.prompt).toContain('`deploy-md-718a35e2` (migrations)');
    expect(result.ok && result.verifier.promptVersion).toBe('claim-verifier@5'); // @5: the code tools (model-step-tools 10.6). @3 brought the facts; @4 the behaviour kinds (11.3);
  });
});

// ── which facts a question gets: the documents' area rule over the claim's subject ─────────────

const LIST = `functionalAreas:
  - id: shared
    name: Shared
    purpose: Every domain's plumbing.
    crossCutting: true
  - id: test-harness
    name: Test harness
    purpose: The test kit.
    parent: shared
  - id: database
    name: Database
    purpose: The schema.
  - id: migrations
    name: Migrations
    purpose: The migrations.
    parent: database
  - id: web
    name: Web
    purpose: The web app.
`;
const FILES = new Map([
  ['_rogo/functional-area-list.yaml', LIST],
  ['_rogo/policy.yaml', 'functionalAreas: [shared]\n'],
  ['apps/api/prisma/_rogo/policy.yaml', 'functionalAreas: [database]\n'],
  ['apps/api/prisma/migrations/_rogo/policy.yaml', 'functionalAreas: [migrations]\n'],
  ['apps/api/test/_rogo/policy.yaml', 'functionalAreas: [test-harness]\n'],
  ['apps/web/_rogo/policy.yaml', 'functionalAreas: [web]\n'],
]);

async function index() {
  return await compileAreaIndexFromFiles(
    [
      ...FILES.keys(),
      '_docs/deploy.md',
      'apps/api/prisma/migrations/x.sql',
      'apps/web/src/page.tsx',
    ],
    (path) => Promise.resolve(FILES.get(path) ?? null),
  );
}

function record(area: string, key: string): KnownFactRecord {
  const at = '2026-11-04T10:00:00.000Z';
  return {
    id: `id-${key}`,
    version: 1,
    repositoryId: 'repo-1',
    functionalArea: area,
    factKey: key,
    statement: 'A fact.',
    source: { path: '_docs/deploy.md', line: 448, quote: 'refuses with **P3009**' },
    origin: { changeRequestId: 'cr-14', claimId: 'k01', claimStatement: 'x' },
    status: 'accepted',
    decidedBy: 'auth0|ann',
    decidedAt: at,
    retirement: null,
    handoff: NO_HANDOFF,
    createdAt: at,
    updatedAt: at,
  };
}

describe('factsForSubjects (10.2)', () => {
  it('a fact on the subject’s area, or an ancestor of it, is on the question; a sibling’s is not', async () => {
    const facts = factsForSubjects(
      await index(),
      [record('migrations', 'a'), record('database', 'b'), record('web', 'c')],
      [
        { claimId: 'k1', subjectPath: 'apps/api/prisma/migrations/x.sql' },
        { claimId: 'k2', subjectPath: 'apps/web/src/page.tsx' },
      ],
    );
    expect(facts.map((fact) => [fact.key, fact.claimIds])).toEqual([
      ['a', ['k1']],
      ['b', ['k1']],
      ['c', ['k2']],
    ]);
  });

  it('a subject only the root’s catch-all covers meets no area', async () => {
    const map = await index();
    expect(claimedAreasOf(map, '_docs/deploy.md')).toEqual([]);
    expect(claimedAreasOf(map, 'apps/api/prisma/migrations/x.sql')).toEqual(['migrations']);
    expect(
      factsForSubjects(
        map,
        [record('shared', 'a')],
        [{ claimId: 'k1', subjectPath: '_docs/deploy.md' }],
      ),
    ).toEqual([]);
  });
});
