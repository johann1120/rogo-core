// Stage tags (design-levels-adoption 3.3, 3.4): an item tagged `[architect]`, `[design]` or `[code]`
// is on that stage's lists only, an untagged one on every stage's; the step's stage comes from its
// level declaration, stamped on its documents where its slice is selected. The lists below are the
// real ones — this repository's `_rogo/` catalog, compiled, built into the CR-wide profile over the
// live activities and sliced for each activity through `activityDocumentFacts` — with one checklist
// added that carries every kind of item. The lint half: stage tags beside the level tags, the table
// warning, and implementation detail at a design level.

import { fileURLToPath } from 'node:url';

import type { CompiledDocument, ObligationLedger } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  activityTypeDefinition,
  liveActivityTypes,
} from '../../../src/change-requests/core/activities/activity-types.js';
import { reviewersOf } from '../../../src/change-requests/core/doer-reviewer/level.js';
import { LEVELS, stageOfActivity } from '../../../src/change-requests/core/levels/levels.js';
import { activityDocumentFacts } from '../../../src/governance/core/document-driven-governance/activity-facts.js';
import {
  compileDocumentIndex,
  compileDocumentIndexFromFiles,
} from '../../../src/governance/core/document-driven-governance/compile.js';
import {
  buildDocumentProfile,
  type DocumentProfile,
  profileForActivity,
} from '../../../src/governance/core/document-driven-governance/profile.js';
import {
  crFactsFor,
  diskRepoSource,
} from '../../../src/governance/core/document-driven-governance/resolve.js';
import type { DocumentCrFacts } from '../../../src/governance/core/document-driven-governance/select.js';
import { ledgerDeliveredTo } from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import {
  obligationDigest,
  obligationsOf,
} from '../../../src/governance/core/obligation-ledger/extract.js';
import { lintObligationItems } from '../../../src/governance/core/obligation-ledger/item-lint.js';
import {
  obligationLedgerFor,
  verifyLedger,
} from '../../../src/governance/core/obligation-ledger/ledger.js';

const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));

const NO_FACTS: DocumentCrFacts = {
  areas: null,
  changedPaths: null,
  requestKind: null,
  rigor: null,
};

// Reaches every doer and reviewer by role; scoped on three axes, so it ranks first among the
// blocking documents an activity is delivered and no cap cuts it.
const STAGED = `---
id: check.staged
title: A checklist with an item for each stage
description: One item per stage tag, and one untagged.
kind: checklist
status: active
concerns: [reliability]
activities:
  designer: Answer each item.
  planner: Answer each item.
  coder: Answer each item.
  reviewer: Attest each item.
functionalAreas: [api]
paths: [apps/api/src]
requestKinds: [feature]
severity: blocking
evidence: cite_file
---

## Items

1. **Every stage answers this.** It carries no stage tag.
2. [architect] **The approach names the harness part.** The architect alone answers it.
3. [design] [judgement] **Each write is safe to retry.** The detailed design and the plan answer it.
   - To hold: \`apps/api/test/unit/retry.spec.ts\` passes.
4. [code] **The client call has a timeout.** Code review judges it against the diff.
5. [must] [code] **Each write lands where the design says.** Judged against the diff.
`;

const ACTIVITIES = [
  'solution_architect',
  'design_review_l1',
  'detailed_design',
  'release_planner',
  'developer',
  'code_review_l1',
] as const;
type Activity = (typeof ACTIVITIES)[number];

async function stagedDocument(): Promise<CompiledDocument> {
  const index = await compileDocumentIndexFromFiles(['_rogo/checklists/staged.md'], () =>
    Promise.resolve(STAGED),
  );
  expect(index.warnings).toEqual([]);
  const [doc] = index.documents;
  if (doc === undefined) throw new Error('check.staged did not compile');
  return doc;
}

function sliceFor(documents: CompiledDocument[], activityType: Activity): DocumentProfile {
  const definition = activityTypeDefinition(activityType);
  if (definition === null) throw new Error(`unknown activity ${activityType}`);
  const superset = buildDocumentProfile({ documents, warnings: [] }, liveActivityTypes(), NO_FACTS);
  return profileForActivity(superset, activityDocumentFacts(definition), NO_FACTS);
}

const stagedIds = (ledger: ObligationLedger): string[] =>
  ledger.obligations.filter((o) => o.documentId === 'check.staged').map((o) => o.id);

function idsOf(ledger: ObligationLedger, documentId: string): string[] {
  return ledger.obligations.filter((o) => o.documentId === documentId).map((o) => o.id);
}

function range(documentId: string, from: number, to: number): string[] {
  return Array.from({ length: to - from + 1 }, (_v, i) => `${documentId}#${String(from + i)}`);
}

describe('stage tags on the real lists', async () => {
  const catalog = (await compileDocumentIndex(REPO_ROOT)).documents;
  const documents = [...catalog, await stagedDocument()];
  const ledgers = Object.fromEntries(
    ACTIVITIES.map((type) => [type, obligationLedgerFor(sliceFor(documents, type).entries)]),
  ) as Record<Activity, ObligationLedger>;

  it("a [code] item is on the developer's and code review's list, on neither design's", () => {
    expect(stagedIds(ledgers.developer)).toEqual([
      'check.staged#1',
      'check.staged#4',
      'check.staged#5',
    ]);
    expect(stagedIds(ledgers.code_review_l1)).toEqual([
      'check.staged#1',
      'check.staged#4',
      'check.staged#5',
    ]);
    expect(stagedIds(ledgers.solution_architect)).not.toContain('check.staged#4');
    expect(stagedIds(ledgers.detailed_design)).not.toContain('check.staged#4');
    expect(stagedIds(ledgers.release_planner)).not.toContain('check.staged#5');
  });

  it("a [design] item is the detailed design's and the planner's; an [architect] item the architect's", () => {
    expect(stagedIds(ledgers.solution_architect)).toEqual(['check.staged#1', 'check.staged#2']);
    expect(stagedIds(ledgers.design_review_l1)).toEqual(['check.staged#1', 'check.staged#2']);
    expect(stagedIds(ledgers.detailed_design)).toEqual(['check.staged#1', 'check.staged#3']);
    expect(stagedIds(ledgers.release_planner)).toEqual(['check.staged#1', 'check.staged#3']);
  });

  it('an untagged item is on every list, under one id and one digest', () => {
    const untagged = Object.values(ledgers).map(
      (ledger) => ledger.obligations.find((o) => o.id === 'check.staged#1')?.digest,
    );
    expect(untagged).toHaveLength(ACTIVITIES.length);
    expect(new Set(untagged).size).toBe(1);
    expect(untagged[0]).toBeDefined();
  });

  it("code review is owed the developer's [code] items when it attests the developer's list", () => {
    const delivered = new Set(sliceFor(documents, 'code_review_l1').entries.map((e) => e.id));
    const owed = ledgerDeliveredTo(ledgers.developer, delivered, true);
    expect(stagedIds(owed)).toEqual(['check.staged#1', 'check.staged#4', 'check.staged#5']);
  });

  it("the real catalog's stamped list leaves items out, never changes one", () => {
    for (const type of ACTIVITIES) {
      const entries = sliceFor(catalog, type).entries;
      expect(entries.every((entry) => entry.obligationStage === stageOfActivity(type))).toBe(true);
      const unstamped = entries.map(({ obligationStage: _stage, ...entry }) => entry);
      const all = new Map(obligationLedgerFor(unstamped).obligations.map((o) => [o.id, o.digest]));
      const staged = obligationLedgerFor(entries).obligations;
      expect(staged.length).toBeGreaterThan(0);
      for (const o of staged) expect(all.get(o.id)).toBe(o.digest);
    }
  });
});

// Phase 4.1: the three checklists that asked the detailed design for tables give each level its
// own list — one question per design level, and every item-by-item check `[code]`, on the
// developer's and code review's lists and on neither design's. Read from the real `_rogo/`.
describe('the three level checklists, on the real lists', async () => {
  const catalog = (await compileDocumentIndex(REPO_ROOT)).documents;
  // A change that bumps a harness runtime and touches workflow code: all three checklists reach
  // it, and the 12-blocking cap cuts none of them (the unscoped superset would).
  const HARNESS_CHANGE: DocumentCrFacts = {
    areas: ['harnesses'],
    changedPaths: [
      'harness-runtimes/dsh/package.json',
      'apps/api/src/shared/infrastructure/temporal/worker.ts',
    ],
    requestKind: 'feature',
    rigor: null,
  };
  const sliceOf = (type: string): DocumentProfile => {
    const definition = activityTypeDefinition(type);
    if (definition === null) throw new Error(`unknown activity ${type}`);
    const superset = buildDocumentProfile(
      { documents: catalog, warnings: [] },
      liveActivityTypes(),
      HARNESS_CHANGE,
    );
    return profileForActivity(superset, activityDocumentFacts(definition), HARNESS_CHANGE);
  };
  const ledgerOf = (type: string): ObligationLedger => obligationLedgerFor(sliceOf(type).entries);

  it.each([
    ['check.side-effects', range('check.side-effects', 1, 7), ['check.side-effects#8'], []],
    [
      'check.observability-design',
      range('check.observability-design', 1, 11),
      ['check.observability-design#12'],
      [],
    ],
    [
      'check.harness-change',
      range('check.harness-change', 1, 12),
      ['check.harness-change#14'],
      ['check.harness-change#13'],
    ],
  ])("%s: the [code] items are the developer's and code review's; each design level owes its one question", (documentId, code, design, architect) => {
    for (const type of ['developer', 'code_review_l1', 'code_review_l2', 'code_review_l3']) {
      expect(idsOf(ledgerOf(type), documentId)).toEqual(code);
    }
    for (const type of ['detailed_design', 'detailed_design_review_l1', 'release_planner']) {
      expect(idsOf(ledgerOf(type), documentId)).toEqual(design);
    }
    for (const type of ['solution_architect', 'design_review_l1', 'design_review_l3']) {
      expect(idsOf(ledgerOf(type), documentId)).toEqual(architect);
    }
  });

  it('none of the three asks for a table, and each lints clean', () => {
    for (const documentId of [
      'check.side-effects',
      'check.observability-design',
      'check.harness-change',
    ]) {
      const doc = catalog.find((d) => d.id === documentId);
      if (doc === undefined) throw new Error(`${documentId} is not in the catalog`);
      expect(doc.body).not.toMatch(/Answer: table/);
      expect(lintObligationItems(doc)).toEqual({ errors: [], warnings: [] });
    }
  });

  it("code review is owed the developer's [code] items when it attests the developer's list", () => {
    const delivered = new Set(sliceOf('code_review_l1').entries.map((e) => e.id));
    const owed = ledgerDeliveredTo(ledgerOf('developer'), delivered, true);
    expect(idsOf(owed, 'check.side-effects')).toEqual(range('check.side-effects', 1, 7));
    expect(idsOf(owed, 'check.harness-change')).toEqual(range('check.harness-change', 1, 12));
  });
});

// The cap keeps a level's own items (design-levels-adoption 3.4 follow-up). With these three areas
// the developer is delivered more than twelve blocking documents named to it by role; before the
// step's stage ranked a document, the unscoped `check.observability-design` — the only list holding
// its eleven `[code]` items — sorted last and was capped out, so those items were on no list. The
// same real catalog, the facts `obligations:list --areas … --rigor full --kind feature` builds.
function definitionOf(type: string): NonNullable<ReturnType<typeof activityTypeDefinition>> {
  const definition = activityTypeDefinition(type);
  if (definition === null) throw new Error(`unknown activity ${type}`);
  return definition;
}

function ids(ledger: ObligationLedger): string[] {
  return ledger.obligations.map((o) => o.id);
}

// architecture-base-documents 1.5: no delivery cap — a level's list loses nothing to ordering.
describe('a level keeps every item, its own stage first, on the real lists', async () => {
  const catalog = (await compileDocumentIndex(REPO_ROOT)).documents;
  const areas = ['structured-contract', 'temporal', 'harnesses'];
  const facts: DocumentCrFacts = {
    ...(await crFactsFor({
      source: await diskRepoSource(REPO_ROOT),
      areas: { primary: areas[0] ?? '', touched: areas.slice(1) },
    })),
    requestKind: 'feature',
    rigor: 'full',
  };
  const superset = buildDocumentProfile(
    { documents: catalog, warnings: [] },
    liveActivityTypes(),
    facts,
  );
  const sliceOf = (type: string): DocumentProfile =>
    profileForActivity(superset, activityDocumentFacts(definitionOf(type)), facts);
  // The list as it was when only addressing and claims ranked a document: sliced without the
  // stage, then stamped with it, so the same items are extracted.
  const ledgerRankedWithoutStage = (type: string): ObligationLedger => {
    const { obligationStage, ...unstaged } = activityDocumentFacts(definitionOf(type));
    const entries = profileForActivity(superset, unstaged, facts).entries;
    return obligationLedgerFor(
      obligationStage === undefined ? entries : entries.map((e) => ({ ...e, obligationStage })),
    );
  };

  it.each([
    'developer',
    'code_review_l1',
  ])('%s: the [code] items of check.observability-design are on its list', (type) => {
    const slice = sliceOf(type);
    expect(idsOf(obligationLedgerFor(slice.entries), 'check.observability-design')).toEqual(
      range('check.observability-design', 1, 11),
    );
  });

  it.each([
    'solution_architect',
    'detailed_design',
    'release_planner',
  ])('%s: ranking by its stage changes the order, never what is on its list', (type) => {
    const after = new Set(ids(obligationLedgerFor(sliceOf(type).entries)));
    expect(ids(ledgerRankedWithoutStage(type)).filter((id) => !after.has(id))).toEqual([]);
    expect(after.size).toBe(ids(ledgerRankedWithoutStage(type)).length);
  });

  it('a design review is delivered a document owing it nothing, and owes it nothing', () => {
    // `check.observability-design` lists no `[architect]` item: the architect's reviewer owes
    // nothing from it.
    const slice = sliceOf('design_review_l1');
    expect(slice.entries.map((e) => e.id)).toContain('check.observability-design');
    expect(idsOf(obligationLedgerFor(slice.entries), 'check.observability-design')).toEqual([]);
  });
});

describe('a stage-tagged obligation', async () => {
  const doc = await stagedDocument();

  it('keeps its number, and its digest takes the tag; an untagged one keeps the old digest', () => {
    const all = obligationsOf(doc);
    expect(all.map((o) => o.n)).toEqual([1, 2, 3, 4, 5]);
    const one = all.find((o) => o.n === 1);
    const four = all.find((o) => o.n === 4);
    expect(one?.digest).toBe(obligationDigest('check.staged#1', 'must', one?.text ?? ''));
    expect(four?.digest).toBe(
      obligationDigest('check.staged#4', 'must', four?.text ?? '', false, 'code'),
    );
    expect(four?.digest).not.toBe(obligationDigest('check.staged#4', 'must', four?.text ?? ''));
  });

  it('a document without the stamp keeps every item, tagged or not', () => {
    expect(obligationsOf(doc)).toHaveLength(5);
  });

  it("a list whose items are all another stage's owes nothing — not its #1", () => {
    const codeOnly = {
      ...doc,
      body: '## Items\n\n1. [code] **A timeout is set.** On the client.\n',
    };
    expect(obligationsOf({ ...codeOnly, obligationStage: 'design' })).toEqual([]);
    expect(obligationsOf({ ...codeOnly, obligationStage: 'code' }).map((o) => o.id)).toEqual([
      'check.staged#1',
    ]);
  });
});

// B-24 DW6: the ledger module's verifier accepts every ledger its builder builds — every live
// activity's list over the real catalog and the staged checklist, as saved (a copy) and as
// narrowed to what a reviewer owes — and the saved `stage` is the item's tag.
describe('every built ledger passes verifyLedger', async () => {
  const catalog = (await compileDocumentIndex(REPO_ROOT)).documents;
  const documents = [...catalog, await stagedDocument()];
  const superset = buildDocumentProfile({ documents, warnings: [] }, liveActivityTypes(), NO_FACTS);

  it('round-trips each live activity’s list, whole and owed', () => {
    let staged = 0;
    for (const definition of liveActivityTypes()) {
      const entries = profileForActivity(
        superset,
        activityDocumentFacts(definition),
        NO_FACTS,
      ).entries;
      const ledger = obligationLedgerFor(entries);
      const saved: unknown = structuredClone(ledger);
      expect(verifyLedger(saved, ledger.digest), definition.type).toEqual({ ok: true, ledger });
      const owed = ledgerDeliveredTo(ledger, new Set(entries.slice(1).map((e) => e.id)), true);
      expect(verifyLedger(structuredClone(owed), owed.digest).ok).toBe(true);
      staged += ledger.obligations.filter((o) => o.stage !== undefined).length;
    }
    expect(staged).toBeGreaterThan(0);
  });

  it('saves the stage of a tagged item, none on an untagged one', async () => {
    const all = obligationsOf(await stagedDocument());
    expect(all.map((o) => o.stage)).toEqual([undefined, 'architect', 'design', 'code', 'code']);
  });

  it('tells a missing, a malformed and a changed ledger apart', () => {
    const definition = activityTypeDefinition('detailed_design');
    if (definition === null) throw new Error('no detailed_design activity');
    const ledger = obligationLedgerFor(
      profileForActivity(superset, activityDocumentFacts(definition), NO_FACTS).entries,
    );
    expect(verifyLedger(undefined, ledger.digest)).toEqual({ ok: false, problem: 'missing' });
    expect(verifyLedger(null, null)).toEqual({ ok: true, ledger: null });
    expect(verifyLedger({ nonsense: true }, ledger.digest)).toEqual({
      ok: false,
      problem: 'malformed',
    });
    expect(verifyLedger(ledger, 'f'.repeat(16))).toEqual({ ok: false, problem: 'changed' });
    const [first, ...rest] = ledger.obligations;
    if (first === undefined) throw new Error('an empty detailed-design list');
    const edited = { ...ledger, obligations: [{ ...first, digest: 'eeeeeeee' }, ...rest] };
    expect(verifyLedger(edited, ledger.digest)).toEqual({ ok: false, problem: 'changed' });
  });
});

describe('the stage of an activity', () => {
  it.each([
    ['solution_architect', 'architect'],
    ['design_review_l3', 'architect'],
    ['detailed_design', 'design'],
    ['detailed_design_review_l2', 'design'],
    ['release_planner', 'design'],
    ['plan_review_l1', 'design'],
    ['developer', 'code'],
    ['code_review_l1', 'code'],
    ['code_review_l3', 'code'],
  ])('%s is at %s', (type, stage) => {
    expect(stageOfActivity(type)).toBe(stage);
  });

  it('an activity of no level has none', () => {
    expect(stageOfActivity('cr_intake')).toBeUndefined();
    expect(stageOfActivity('cr_reviewer')).toBeUndefined();
  });

  it('every staged activity is a level’s doer or reviewer (design-levels-adoption 7.1)', () => {
    const levelled = new Set(LEVELS.flatMap((level) => [level.doer, ...reviewersOf(level)]));
    for (const type of ['developer', 'code_review_l1', 'code_review_l2', 'code_review_l3']) {
      expect(levelled.has(type), type).toBe(true);
    }
  });
});

// ── the lint ────────────────────────────────────────────────────────────────

function checklist(overrides: Partial<CompiledDocument>): CompiledDocument {
  return {
    id: 'check.sample',
    title: 'A sample checklist',
    description: 'A test document.',
    kind: 'checklist',
    status: 'active',
    concerns: ['process'],
    activities: { designer: 'Walk every item.' },
    excludeActivities: [],
    functionalAreas: [],
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity: 'blocking',
    evidence: 'cite_file',
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: '_rogo/checklists/sample.md',
    body: '## Items\n\n1. **One.** a.',
    bodySections: [],
    statement: '',
    digest: '0123abcd',
    ...overrides,
  };
}

const items = (...lines: string[]): CompiledDocument =>
  checklist({ body: `## Items\n\n${lines.join('\n')}\n` });

describe('the lint on stage tags', () => {
  it('takes each stage tag, beside a level tag and [in-code]', () => {
    const lint = lintObligationItems({
      ...items(
        '1. [architect] **One.** a.',
        '2. [design] [must] **Two.** b.',
        '3. [code] [in-code] [explain] **Three.** c.',
      ),
      answeredInWork: true,
    });
    expect(lint).toEqual({ errors: [], warnings: [] });
  });

  it('refuses two stage tags on one item', () => {
    expect(lintObligationItems(items('1. [design] [code] **One.** a.')).errors).toEqual([
      expect.stringContaining('carries 2 stage tags ([design] [code])'),
    ]);
  });

  it('refuses an unknown tag, naming the stages and the one meant', () => {
    const [error] = lintObligationItems(items('1. [arch] **One.** a.')).errors;
    expect(error).toContain('unknown tag [arch]');
    expect(error).toContain('a stage ([architect], [design], [code])');
    expect(error).toContain('did you mean [architect]?');
    expect(lintObligationItems(items('1. [coder] **One.** a.')).errors[0]).toContain(
      'did you mean [code]?',
    );
  });
});

describe('the lint on implementation detail at a design level', () => {
  it.each([
    ['designer', 'Give the provider call a timeout.', 'a timeout'],
    ['solution_architect', 'Name the log line each failure writes.', 'a log line'],
    ['detailed_design', 'Open an OTel span per step.', 'a span'],
    ['designer', 'Answer every item per operation.', 'a per-operation bound'],
    ['detailed_design', 'State the retry budget and its backoff.', 'a per-operation bound'],
  ])('`%s:` text naming it warns (%s)', (key, text, named) => {
    const { errors, warnings } = lintObligationItems(checklist({ activities: { [key]: text } }));
    expect(errors).toEqual([]);
    expect(warnings).toEqual([
      expect.stringContaining(`\`activities.${key}\` names implementation detail (${named})`),
    ]);
    expect(warnings[0]).toContain('`code_review_l1`');
  });

  it('`reviewer:` text naming it warns — it reaches the design reviews too', () => {
    const { warnings } = lintObligationItems(
      checklist({ activities: { reviewer: 'Check every client call sets a timeout.' } }),
    );
    expect(warnings).toEqual([
      expect.stringContaining('every reviewer, the design reviews included'),
    ]);
  });

  it('`coder:` and code review text naming it is where it belongs: no warning', () => {
    const activities = {
      coder: 'Give the provider call a timeout and a log line on failure.',
      code_review_l1: 'Check the timeout and the span.',
      planner: 'Carry the timeout into the step that sets it.',
    };
    expect(lintObligationItems(checklist({ activities }))).toEqual({ errors: [], warnings: [] });
  });

  it('a design-level text without the vocabulary is not flagged', () => {
    const activities = {
      designer: 'Name the components a change spans and the interface between them.',
      solution_architect: 'Say which part of a harness changes and how a failure will be seen.',
      reviewer: 'Attest each item by its id; dispute one that does not hold, citing the file.',
    };
    expect(lintObligationItems(checklist({ activities }))).toEqual({ errors: [], warnings: [] });
  });

  it('an [architect] or [design] item naming it warns and points to [code]; a [code] or untagged one does not', () => {
    const { warnings } = lintObligationItems(
      items(
        '1. [architect] **Calls end.** Each call has a timeout.',
        '2. [design] **Failures are seen.** Each failure writes a log line.',
        '3. [code] **Calls end.** Each call has a timeout.',
        '4. **Calls end.** Each call has a timeout.',
      ),
    );
    expect(warnings).toEqual([
      expect.stringMatching(
        /is tagged \[architect\] but names implementation detail \(a timeout\) — tag it \[code\]/,
      ),
      expect.stringMatching(
        /is tagged \[design\] but names implementation detail \(a log line\) — tag it \[code\]/,
      ),
    ]);
  });
});
