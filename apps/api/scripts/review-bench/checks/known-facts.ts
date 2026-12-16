// `known-facts` (verified-review-cycle 10, the phase's bench): class-K findings caught once the
// fact from their FIRST occurrence is accepted. Nothing re-implemented — the fact is made the way
// a run makes it and checked the way a run checks one:
//
//   1. The first occurrence: the earliest class-K finding's design (CR-14, `cr14-dd1`). Its labelled
//      claims are checked by the deterministic checks at its base SHA (`checkClaim`, the files read
//      at that commit); its refuted, document-evidenced claims propose facts
//      (`KnownFactsService.propose`, `proposalsFromRefutations`), each in the code map's area for the
//      claim's subject, compiled at that commit; a person accepts each as proposed (`decide`).
//   2. Every design: each accepted fact's standing on its own source at the design's base SHA
//      (`forRun` → `standingOf`, 10.3) — a contradicted one is flagged, not used —, and whether the
//      design's change request is delivered it (its areas, from the CR folder's `assessment/areas.md`
//      at the delivered commit, met by the fact's area in the base SHA's code map — `meetingIds`,
//      the documents' selection rule, 10.2).
//   3. Items, one per labelled claim:
//        the first occurrence's own design — as stated, by the deterministic checks (the fact did
//          not exist when it was written: its findings cost their round, as `claims-deterministic`
//          scores them);
//        any later design — a `doc_fact` claim about a fact's source (same document and section) as
//          a doer delivered the fact states it: on the facts document (`_rogo/facts/<area>.md`, not
//          in the worktree yet), the fact's key its symbol, checked against the facts as data
//          (`ClaimInputs.knownFacts`). Flagged: refuted by the fact; clear: holds by it. Every
//          other claim is not checked (`no_fact`): no fact speaks to it.
//
// Run: `pnpm review:bench -- --check known-facts`.

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CompiledAreaIndex } from '@rogo/api-schemas';
import { oneLine } from '@rogo/api-schemas/primitives';
import {
  compileAreaIndex,
  compileAreaIndexFromFiles,
} from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import { meetingIds } from '../../../src/governance/core/code-map-driven-governance/hierarchy.js';
import { crAxesAdmit } from '../../../src/governance/core/document-driven-governance/select.js';
import {
  factDocumentsOf,
  knownFactTextsOf,
} from '../../../src/governance/core/known-facts/delivery.js';
import { claimedAreasOf } from '../../../src/governance/core/known-facts/engine-port.js';
import {
  factDocumentPath,
  type KnownFactRecord,
} from '../../../src/governance/core/known-facts/fact.js';
import type { Refutation } from '../../../src/governance/core/known-facts/proposal.js';
import { KnownFactsService } from '../../../src/governance/core/known-facts/service.js';
import { InMemoryKnownFactStore } from '../../../src/governance/core/ports/__fakes__/InMemoryKnownFactStore.js';
import {
  type ClaimCheck,
  type ClaimFileRead,
  checkClaim,
} from '../../../src/shared/core/domain/citation/index.js';
import { processGitExecution } from '../../../src/shared/infrastructure/git/GitExecution.js';
import type { BenchCheck, CheckedItem, DesignCheckResult, DesignInput } from '../check.js';
import { type BenchClaim, crDirOf, loadCorpus } from '../corpus.js';
import type { RepoHistory } from '../worktrees.js';

const DETAIL_MAX = 400;
const BENCH_REPO = 'review-bench';
const PERSON = { kind: 'person' as const, userId: 'review-bench' };

export const KNOWN_FACTS_CORPUS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../test/fixtures/review-bench',
);

export const knownFactsCheck: BenchCheck = {
  name: 'known-facts',
  description:
    "the known facts (verified-review-cycle 10): the facts the first class-K finding's refuted doc claims propose, accepted, then every later design's doc_fact claims on those facts' sources checked against them as a doer delivered the fact states them",
  targets: 'claims',
  open: () => {
    let derived: Promise<Derived> | null = null;
    return Promise.resolve({
      run: async (input: DesignInput) => {
        derived ??= derive(input);
        return await runOne(input, await derived);
      },
      close: () => Promise.resolve(),
    });
  },
};

interface Derived {
  originDesignId: string;
  originFindingIds: string[];
  facts: KnownFactRecord[];
  service: KnownFactsService;
  notes: string[];
}

// ── 1. the first occurrence ──────────────────────────────────────────────────

function crNumberOf(cr: string): number {
  return Number(/(\d+)/u.exec(cr)?.[1] ?? Number.POSITIVE_INFINITY);
}

async function derive(input: DesignInput): Promise<Derived> {
  const corpus = await loadCorpus(KNOWN_FACTS_CORPUS);
  const k = corpus.findings
    .filter((finding) => finding.class === 'K')
    .toSorted((a, b) => crNumberOf(a.cr) - crNumberOf(b.cr) || a.round - b.round);
  const first = k[0];
  const origin = corpus.designs.find((design) => design.id === first?.designId);
  if (first === undefined || origin === undefined) {
    throw new Error('known-facts: the corpus has no class-K finding on a design it holds');
  }
  const store = new InMemoryKnownFactStore();
  const service = new KnownFactsService({
    store,
    changeRequests: {
      describe: (changeRequestId) =>
        Promise.resolve({ repositoryId: BENCH_REPO, crNumber: crNumberOf(changeRequestId) }),
      standing: () => Promise.resolve({ state: 'open' }),
    },
  });
  const refutations = await refutationsAt(origin.baseSha, origin.claims, input.history);
  const index = await areaIndexAt(input.worktree, origin.baseSha, input.history);
  const crDir = crDirOf(origin);
  const originAreasText =
    crDir === null
      ? null
      : await input.history.readAt(origin.commit, `${crDir}/assessment/areas.md`);
  const [primary] = originAreasText === null ? [] : areaIdsOf(originAreasText);
  const proposed = await service.propose({
    changeRequestId: origin.cr,
    repositoryId: BENCH_REPO,
    activityType: 'detailed_design',
    refutations,
    // As the engine port takes it: the subject's claimed areas, else the CR's primary area.
    areasOf: (repoPath) => (index === null ? null : claimedAreasOf(index, repoPath)),
    ...(primary !== undefined && { fallbackArea: primary }),
  });
  // The person's word: as proposed, or with the area they move it to (`ROGO_BENCH_FACT_AREA`).
  const movedTo = process.env['ROGO_BENCH_FACT_AREA'];
  const facts: KnownFactRecord[] = [];
  for (const fact of proposed) {
    facts.push(
      await service.decide(fact.id, PERSON, {
        decision: 'accept',
        ...(movedTo !== undefined && movedTo !== '' && { functionalArea: movedTo }),
      }),
    );
  }
  const sameDesignK = k.filter((finding) => finding.designId === origin.id).map((f) => f.id);
  return {
    originDesignId: origin.id,
    originFindingIds: sameDesignK,
    facts,
    service,
    notes: [
      `first occurrence: ${first.id} on ${origin.id} (${origin.cr}, primary area ${primary ?? 'not on record'}); its refuted doc claims: ${String(refutations.length)}; facts proposed and accepted: ${String(facts.length)}${acceptedAs(movedTo)}`,
      ...facts.map(
        (fact) =>
          `fact ${fact.factKey} in ${fact.functionalArea}: ${placeOf(fact)} — ${oneLine(fact.statement, 200)}`,
      ),
    ],
  };
}

function acceptedAs(movedTo: string | undefined): string {
  return movedTo === undefined || movedTo === ''
    ? ', as proposed'
    : `, moved to ${movedTo} by the person`;
}

function placeOf(fact: KnownFactRecord): string {
  const { path: file, line } = fact.source;
  return line === undefined ? file : [file, String(line)].join(':');
}

// The design's doc_fact claims checked at its base SHA, the refuted ones with their evidence.
async function refutationsAt(
  sha: string,
  claims: readonly BenchClaim[],
  history: RepoHistory,
): Promise<Refutation[]> {
  const out: Refutation[] = [];
  for (const claim of claims) {
    if (claim.kind !== 'doc_fact') continue;
    const content = await history.readAt(sha, claim.subject.path);
    const read: ClaimFileRead = content === null ? { read: 'absent' } : { read: 'ok', content };
    const check = checkClaim(claim, { files: new Map([[claim.subject.path, read]]) });
    if (check.outcome === 'refuted') out.push({ claim, evidence: check.evidence });
  }
  return out;
}

// The code map at a commit, from the commit's own files.
async function areaIndexAt(
  worktree: string,
  sha: string,
  history: RepoHistory,
): Promise<CompiledAreaIndex | null> {
  try {
    const { stdout } = await processGitExecution.execFile(
      ['-c', 'safe.directory=*', 'ls-tree', '-r', '--name-only', sha],
      { cwd: worktree, maxBuffer: 64 * 1024 * 1024 },
    );
    const paths = stdout.split('\n').filter((line) => line !== '');
    return await compileAreaIndexFromFiles(paths, (relPath) => history.readAt(sha, relPath));
  } catch {
    return null;
  }
}

// ── 2, 3. every design ───────────────────────────────────────────────────────

async function runOne(input: DesignInput, derived: Derived): Promise<DesignCheckResult> {
  const claims = input.claims;
  const notes = input.design.id === derived.originDesignId ? [...derived.notes] : [];
  if (claims.length === 0)
    return { items: [], refusals: [], usage: null, notes: ['no claims in this mode'] };
  const run = await derived.service.forRun({
    changeRequestId: input.design.cr,
    repositoryId: BENCH_REPO,
    read: (relPath) => input.history.readAt(input.design.baseSha, relPath),
  });
  const delivery = await deliveredByArea(input, run.delivered);
  notes.push(standingNote(derived.facts, run.delivered), delivery.note);
  if (input.design.id === derived.originDesignId) {
    return {
      items: await asStated(input, claims),
      refusals: [],
      usage: null,
      notes: [
        ...notes,
        `the first occurrence's own design: checked as stated (the fact did not exist yet); its K findings ${derived.originFindingIds.join(', ')} cost their round`,
      ],
    };
  }
  // Only the facts the design's change request is delivered by area: a fact it is not told cannot
  // be cited.
  const knownFacts = knownFactTextsOf(delivery.facts);
  const items = claims.map((claim) => itemOf(claim, delivery.facts, knownFacts));
  return { items, refusals: [], usage: null, notes };
}

// The origin's claims as stated, on the files at its base SHA.
async function asStated(input: DesignInput, claims: readonly BenchClaim[]): Promise<CheckedItem[]> {
  const items: CheckedItem[] = [];
  for (const claim of claims) {
    if (claim.kind !== 'doc_fact') {
      items.push({ kind: 'claim', id: claim.id, verdict: 'not_checked', call: 'not_doc_fact' });
      continue;
    }
    const content = await input.history.readAt(input.design.baseSha, claim.subject.path);
    const read: ClaimFileRead = content === null ? { read: 'absent' } : { read: 'ok', content };
    items.push(
      itemFromCheck(
        claim.id,
        'as_stated',
        checkClaim(claim, { files: new Map([[claim.subject.path, read]]) }),
      ),
    );
  }
  return items;
}

// A later design's claim, as a doer delivered the fact states it: on the fact's document.
function itemOf(
  claim: BenchClaim,
  facts: readonly KnownFactRecord[],
  knownFacts: ReturnType<typeof knownFactTextsOf>,
): CheckedItem {
  const fact = claim.kind === 'doc_fact' ? factAbout(claim, facts) : undefined;
  if (fact === undefined) {
    return { kind: 'claim', id: claim.id, verdict: 'not_checked', call: 'no_fact' };
  }
  const documentPath = factDocumentPath(fact.functionalArea);
  const onFact = {
    ...claim,
    subject: { path: documentPath, symbol: fact.factKey },
    locators: [],
  };
  const check = checkClaim(onFact, {
    files: new Map<string, ClaimFileRead>([[documentPath, { read: 'absent' }]]),
    knownFacts,
  });
  return itemFromCheck(claim.id, 'on_fact', check);
}

// The accepted fact whose source the claim is about: the same document, and the same section when
// both name one.
function factAbout(
  claim: BenchClaim,
  facts: readonly KnownFactRecord[],
): KnownFactRecord | undefined {
  const symbol = claim.subject.symbol?.trim();
  return facts.find(
    (fact) =>
      fact.source.path === claim.subject.path &&
      (fact.source.section === undefined || symbol === undefined || fact.source.section === symbol),
  );
}

function itemFromCheck(id: string, how: string, check: ClaimCheck): CheckedItem {
  const base = { kind: 'claim' as const, id };
  switch (check.outcome) {
    case 'holds': {
      return { ...base, verdict: 'clear', call: `${how}:holds` };
    }
    case 'refuted': {
      const { evidence } = check;
      const place =
        evidence.line === undefined ? evidence.path : `${evidence.path}:${String(evidence.line)}`;
      return {
        ...base,
        verdict: 'flagged',
        call: `${how}:refuted`,
        detail: oneLine(`${place} — ${evidence.found}`, DETAIL_MAX),
      };
    }
    case 'undeterminable': {
      return {
        ...base,
        verdict: 'not_checked',
        call: `${how}:${check.why}`,
        detail: oneLine(check.reason, DETAIL_MAX),
      };
    }
    case 'unreadable': {
      return { ...base, verdict: 'not_checked', call: `${how}:unreadable`, detail: check.path };
    }
  }
}

function standingNote(
  facts: readonly KnownFactRecord[],
  delivered: readonly KnownFactRecord[],
): string {
  const held = new Set(delivered.map((fact) => fact.id));
  const parts = facts.map(
    (fact) =>
      `${fact.factKey} ${held.has(fact.id) ? 'holds on its source' : 'contradicted by its source (flagged)'}`,
  );
  return `standing at the base SHA: ${parts.length === 0 ? 'no fact' : parts.join('; ')}`;
}

// The facts the design's change request is delivered by area, by the documents' own selection: the
// facts' documents (`factDocumentsOf`), admitted by `crAxesAdmit` on the change request's areas
// from its CR folder's `assessment/areas.md` at the delivered commit, expanded as `crFactsFor`
// expands them (`meetingIds` in the base SHA's code map). Areas not on record: unclassified, every
// document admitted (the selection's superset rule).
async function deliveredByArea(
  input: DesignInput,
  facts: readonly KnownFactRecord[],
): Promise<{ facts: KnownFactRecord[]; note: string }> {
  const crDir = crDirOf(input.design);
  const text = crDir === null ? null : await input.readAtCommit(`${crDir}/assessment/areas.md`);
  const areas = text === null ? [] : areaIdsOf(text);
  const index = await compileAreaIndex(input.worktree).catch(() => null);
  const meeting =
    areas.length === 0 || index === null ? null : meetingIds(index, areas, { withFormer: true });
  const documents = await factDocumentsOf(facts);
  const admitted = new Set(
    documents
      .filter((doc) =>
        crAxesAdmit(doc, { areas: meeting, changedPaths: null, requestKind: null, rigor: null }),
      )
      .map((doc) => doc.sourceFile),
  );
  const delivered = facts.filter((fact) => admitted.has(factDocumentPath(fact.functionalArea)));
  const parts = facts.map(
    (fact) =>
      `${fact.factKey} (${fact.functionalArea}) ${delivered.includes(fact) ? 'delivered' : 'NOT delivered'}`,
  );
  const on =
    meeting === null ? 'areas not on record: unclassified' : `CR areas ${areas.join(', ')}`;
  return {
    facts: delivered,
    note: `delivery by area (${on}): ${parts.length === 0 ? 'no fact' : parts.join('; ')}`,
  };
}

// The area ids an `assessment/areas.md` table lists: `| \`id\` | … |`.
function areaIdsOf(text: string): string[] {
  const ids = [...text.matchAll(/^\| `([a-z0-9-]+)` \|/gmu)].map((match) => match[1] ?? '');
  return [...new Set(ids.filter((id) => id !== ''))];
}
