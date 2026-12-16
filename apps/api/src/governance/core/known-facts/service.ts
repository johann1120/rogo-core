// The known facts' one service (verified-review-cycle 10, `_docs/features/known-facts.md`): every
// write goes through here, as one of the pure transitions (`transitions.ts`) applied to the version
// of the fact it was read at. What it reads of change requests comes through
// `KnownFactsChangeRequests` (production: `known-facts/change-requests.ts`), the files of a run's
// worktree through the reader its caller passes — so every path is fakeable.
//
//   propose          a refuted, document-evidenced claim → a proposed fact (10.1)
//   decide           the person accepts or declines one (10.1)
//   forRun           the accepted facts a run is delivered, each re-checked on its source in the
//                    run's worktree; a contradicted one is flagged for retirement instead (10.2, 10.3)
//   decideRetirement the person retires or keeps a flagged one (10.3)
//   handOff          the later change request's write of `_rogo/facts/<area>.md` (10.0)
//   reconcile        its acknowledgement once merged, or its release once it ended without
//                    merging, so the next change request writes it (10.0)

import type { KnownFactRetirement } from '@rogo/api-schemas';
import type { AgentArtifact } from '../../../agent-execution/core/domain/agent.js';
import type { ClaimFileRead } from '../../../shared/core/domain/citation/index.js';
import { getGovernanceLog } from '../ports/GovernanceLog.port.js';
import type { IKnownFactStore } from '../ports/KnownFacts.port.js';

import { type FactEntry, factDocumentArtifact, parseFactDocument } from './document.js';
import { factDocumentPath, type KnownFactRecord } from './fact.js';
import { type FactProposal, proposalsFromRefutations, type Refutation } from './proposal.js';
import { standingOf } from './standing.js';
import {
  accept,
  acknowledge,
  claim,
  decideRetirement,
  decline,
  flagRetirement,
  type KnownFactActor,
  NO_HANDOFF,
  propose,
  release,
  type Transition,
  type TransitionRefusal,
  wantedInFile,
} from './transitions.js';

/** Where a change request that holds a write stands. */
export type CrHandoffStanding =
  | { state: 'open' }
  // Cancelled, failed, or closed without its branch reaching the default branch.
  | { state: 'ended' }
  | { state: 'merged'; sha: string };

export interface KnownFactsChangeRequests {
  // The change request's repository and number; null when there is no such change request.
  describe(changeRequestId: string): Promise<{ repositoryId: string; crNumber: number } | null>;
  // Where it stands, for a write it claimed at `claimedAt`.
  standing(changeRequestId: string, claimedAt: string | null): Promise<CrHandoffStanding>;
}

export interface KnownFactsDeps {
  store: IKnownFactStore;
  changeRequests: KnownFactsChangeRequests;
  clock?: () => Date;
}

export class KnownFactRefusedError extends Error {
  constructor(readonly refusal: TransitionRefusal) {
    super(refusal.reason);
    this.name = 'KnownFactRefusedError';
  }
}

export class KnownFactNotFoundError extends Error {
  constructor(readonly factId: string) {
    super(`no known fact ${factId}`);
    this.name = 'KnownFactNotFoundError';
  }
}

export interface ProposeInput {
  changeRequestId: string;
  activityRecordId?: string;
  activityType?: string;
  refutations: readonly Refutation[];
  // The code map's areas for a repo path (`resolveLabels(index, path).areas`); null: no code map.
  areasOf: (path: string) => readonly string[] | null;
  // The change request's primary area: where a fact goes when the map names none for its subject.
  fallbackArea?: string;
  repositoryId?: string;
}

/** The run's facts: what it is delivered, and what it flagged. */
export interface RunFacts {
  delivered: KnownFactRecord[];
  flagged: KnownFactRecord[];
  // The keys of every fact the store answers for in a facts file — accepted, flagged, retired,
  // or written there — so a landed file's copy of one is never delivered beside or instead of it.
  owned: ReadonlySet<string>;
}

const NO_RUN_FACTS: RunFacts = { delivered: [], flagged: [], owned: new Set() };

export interface HandOffInput {
  changeRequestId: string;
  repositoryId?: string;
  // The ids of every functional area the change request meets (`meetingIds`); null: unclassified,
  // and then it writes none — a fact is written by a change request that touches its area.
  areas: ReadonlySet<string> | null;
  // A file of the change request's worktree; null when it is not there.
  readFile: (relPath: string) => Promise<string | null>;
}

export interface HandOffOutcome {
  artifacts: AgentArtifact[];
  // Per area written, the facts it now holds and those it took out.
  written: { functionalArea: string; holds: string[]; removed: string[] }[];
  // Areas another change request writes now.
  held: string[];
}

const MAX_ATTEMPTS = 3;

// A fact's source as the standing check reads it: its text, nothing there, or — a read that
// failed — `unreadable`, which settles nothing (logged).
async function sourceRead(
  read: (relPath: string) => Promise<string | null>,
  path: string,
): Promise<ClaimFileRead> {
  try {
    const text = await read(path);
    return text === null ? { read: 'absent' } : { read: 'ok', content: text };
  } catch (error) {
    getGovernanceLog().warn({ path, err: error }, 'known_facts.source_unread');
    return { read: 'unreadable' };
  }
}

export class KnownFactsService {
  private readonly clock: () => Date;

  constructor(private readonly deps: KnownFactsDeps) {
    this.clock = deps.clock ?? (() => new Date());
  }

  private now(): string {
    return this.clock().toISOString();
  }

  // ── reads ──────────────────────────────────────────────────────────────────

  /** The facts a change request's page shows: those it proposed, and those its runs flagged. */
  async forChangeRequest(changeRequestId: string): Promise<KnownFactRecord[]> {
    const [proposed, flagged] = await Promise.all([
      this.deps.store.list({ originChangeRequestId: changeRequestId }),
      this.deps.store.list({ flaggedByChangeRequestId: changeRequestId }),
    ]);
    const byId = new Map([...proposed, ...flagged].map((fact) => [fact.id, fact]));
    return [...byId.values()];
  }

  async byId(factId: string): Promise<KnownFactRecord> {
    const fact = await this.deps.store.byId(factId);
    if (fact === null) throw new KnownFactNotFoundError(factId);
    return fact;
  }

  // ── 10.1: proposal and the person's word ───────────────────────────────────

  /** The facts `refutations` propose, each stored once by its identity. */
  async propose(input: ProposeInput): Promise<KnownFactRecord[]> {
    const proposals = proposalsFromRefutations(input.refutations, {
      areasOf: input.areasOf,
      ...(input.fallbackArea !== undefined && { fallbackArea: input.fallbackArea }),
    });
    if (proposals.length === 0) return [];
    const repositoryId = input.repositoryId ?? (await this.repositoryOf(input.changeRequestId));
    if (repositoryId === null) return [];
    const actor: KnownFactActor = {
      kind: 'system',
      what: 'claim-refutation',
      changeRequestId: input.changeRequestId,
    };
    const out: KnownFactRecord[] = [];
    for (const proposal of proposals) {
      out.push(await this.proposeOne(repositoryId, proposal, input, actor));
    }
    getGovernanceLog().info(
      {
        changeRequestId: input.changeRequestId,
        activityRecordId: input.activityRecordId,
        facts: out.map((fact) => ({ id: fact.id, key: fact.factKey, status: fact.status })),
      },
      'known_facts.proposed',
    );
    return out;
  }

  private async proposeOne(
    repositoryId: string,
    proposal: FactProposal,
    input: ProposeInput,
    actor: KnownFactActor,
  ): Promise<KnownFactRecord> {
    const at = this.now();
    const origin = {
      ...proposal.origin,
      changeRequestId: input.changeRequestId,
      ...(input.activityRecordId !== undefined && { activityRecordId: input.activityRecordId }),
      ...(input.activityType !== undefined && { activityType: input.activityType }),
    };
    const { fact, created } = await this.deps.store.insertIfAbsent({
      repositoryId,
      functionalArea: proposal.functionalArea,
      factKey: proposal.factKey,
      statement: proposal.statement,
      source: proposal.source,
      origin,
      status: 'proposed',
      decidedBy: null,
      decidedAt: null,
      retirement: null,
      handoff: NO_HANDOFF,
      createdAt: at,
      updatedAt: at,
    });
    if (created) return fact;
    return this.apply(fact.id, (current) => propose(current, actor, origin, at));
  }

  /** The person's word on a proposed fact. */
  async decide(
    factId: string,
    actor: KnownFactActor,
    body: {
      decision: 'accept' | 'decline';
      statement?: string | undefined;
      functionalArea?: string | undefined;
    },
  ): Promise<KnownFactRecord> {
    const at = this.now();
    const fact = await this.apply(factId, (current) =>
      body.decision === 'accept'
        ? accept(current, actor, at, {
            ...(body.statement !== undefined && { statement: body.statement }),
            ...(body.functionalArea !== undefined && { functionalArea: body.functionalArea }),
          })
        : decline(current, actor, at),
    );
    getGovernanceLog().info(
      { factId, decision: body.decision, functionalArea: fact.functionalArea },
      'known_facts.decided',
    );
    return fact;
  }

  // ── 10.2, 10.3: delivery, and the verifier's flag ──────────────────────────

  /**
   * The accepted facts of the change request's repository a run is delivered: each checked on its
   * own source in the run's worktree first — a source that no longer says it flags the fact for
   * retirement (on this change request), and it is not delivered. A source that could not be read
   * settles nothing: the fact is delivered.
   */
  async forRun(input: {
    readOnly?: boolean;
    changeRequestId: string;
    repositoryId?: string;
    read: (relPath: string) => Promise<string | null>;
  }): Promise<RunFacts> {
    const repositoryId = input.repositoryId ?? (await this.repositoryOf(input.changeRequestId));
    if (repositoryId === null) return NO_RUN_FACTS;
    const all = await this.deps.store.list({ repositoryId });
    const owned = new Set(
      all
        .filter((fact) => fact.status !== 'proposed' && fact.status !== 'declined')
        .map((fact) => fact.factKey),
    );
    for (const fact of all) if (fact.handoff.inFile) owned.add(fact.factKey);
    const accepted = all.filter((fact) => fact.status === 'accepted');
    if (accepted.length === 0) return { ...NO_RUN_FACTS, owned };
    const reads = new Map<string, ClaimFileRead>();
    for (const path of new Set(accepted.map((fact) => fact.source.path))) {
      reads.set(path, await sourceRead(input.read, path));
    }
    const delivered: KnownFactRecord[] = [];
    const flagged: KnownFactRecord[] = [];
    for (const fact of accepted) {
      const standing = standingOf(fact, reads.get(fact.source.path));
      if (standing.standing !== 'contradicted') {
        delivered.push(fact);
        continue;
      }
      if (input.readOnly === true) {
        flagged.push(fact);
        continue;
      }
      flagged.push(
        await this.flag(fact.id, {
          flaggedAt: this.now(),
          changeRequestId: input.changeRequestId,
          reason: standing.reason,
          evidence: standing.evidence,
        }),
      );
    }
    return { delivered, flagged, owned };
  }

  /** The verifier's flag: the fact's own source contradicts it. */
  async flag(factId: string, retirement: KnownFactRetirement): Promise<KnownFactRecord> {
    const actor: KnownFactActor = {
      kind: 'system',
      what: 'fact-standing',
      ...(retirement.changeRequestId !== null && { changeRequestId: retirement.changeRequestId }),
    };
    const fact = await this.apply(factId, (current) => flagRetirement(current, actor, retirement));
    getGovernanceLog().warn(
      {
        factId,
        changeRequestId: retirement.changeRequestId,
        reason: retirement.reason,
        evidence: retirement.evidence,
      },
      'known_facts.retirement_flagged',
    );
    return fact;
  }

  /** The person's word on a retirement flag. */
  async decideRetirement(
    factId: string,
    actor: KnownFactActor,
    decision: 'retire' | 'keep',
  ): Promise<KnownFactRecord> {
    const at = this.now();
    const fact = await this.apply(factId, (current) =>
      decideRetirement(current, actor, decision, at),
    );
    getGovernanceLog().info({ factId, decision }, 'known_facts.retirement_decided');
    return fact;
  }

  // ── 10.0: the handoff ──────────────────────────────────────────────────────

  /**
   * The ended and merged holders settled: a holder that merged acknowledges its facts (the default
   * branch now says what its branch wrote); one that ended without merging releases them, owed
   * again to the next change request that touches their area. Idempotent; an open holder keeps its
   * claim.
   */
  async reconcile(repositoryId: string): Promise<{ acknowledged: number; released: number }> {
    const claimed = await this.deps.store.list({ repositoryId, handoffStates: ['claimed'] });
    const holders = new Map<string, KnownFactRecord[]>();
    for (const fact of claimed) {
      const holder = fact.handoff.changeRequestId;
      if (holder === null) continue;
      holders.set(holder, [...(holders.get(holder) ?? []), fact]);
    }
    let acknowledged = 0;
    let released = 0;
    const actor: KnownFactActor = { kind: 'system', what: 'handoff-reconcile' };
    for (const [holder, facts] of holders) {
      const earliest = facts
        .map((fact) => fact.handoff.claimedAt)
        .filter((at): at is string => at !== null)
        .toSorted((a, b) => a.localeCompare(b, 'en'))[0];
      const standing = await this.deps.changeRequests.standing(holder, earliest ?? null);
      if (standing.state === 'open') continue;
      const at = this.now();
      for (const fact of facts) {
        if (standing.state === 'merged') {
          await this.apply(fact.id, (current) =>
            acknowledge(current, actor, holder, { sha: standing.sha }, at),
          );
          acknowledged += 1;
        } else {
          await this.apply(fact.id, (current) => release(current, actor, holder, at));
          released += 1;
        }
      }
      getGovernanceLog().info(
        { repositoryId, changeRequestId: holder, standing: standing.state, facts: facts.length },
        'known_facts.handoff_reconciled',
      );
    }
    return { acknowledged, released };
  }

  /**
   * The change request's write of every area file it owes (`_rogo/facts/<area>.md`): for each area
   * it touches with a fact owed to the file — accepted and not there yet, or retired and still
   * there — it claims every fact of the area and renders the file from the store and what the file
   * holds now. An area another open change request writes is left to it. A retry of the same change
   * request claims again (no-op) and renders the same bytes: idempotent.
   */
  async handOff(input: HandOffInput): Promise<HandOffOutcome> {
    const none: HandOffOutcome = { artifacts: [], written: [], held: [] };
    if (input.areas === null || input.areas.size === 0) return none;
    const repositoryId = input.repositoryId ?? (await this.repositoryOf(input.changeRequestId));
    if (repositoryId === null) return none;
    await this.reconcile(repositoryId);
    const all = await this.deps.store.list({ repositoryId });
    const owedAreas = new Set(
      all
        .filter((fact) => input.areas?.has(fact.functionalArea) === true)
        .filter((fact) => fact.handoff.state === 'pending' || fact.handoff.state === 'claimed')
        .map((fact) => fact.functionalArea),
    );
    const out: HandOffOutcome = { artifacts: [], written: [], held: [] };
    const actor: KnownFactActor = {
      kind: 'system',
      what: 'handoff',
      changeRequestId: input.changeRequestId,
    };
    for (const area of [...owedAreas].toSorted((a, b) => a.localeCompare(b, 'en'))) {
      const facts = all.filter((fact) => fact.functionalArea === area);
      const heldBy = facts.find(
        (fact) =>
          fact.handoff.state === 'claimed' &&
          fact.handoff.changeRequestId !== input.changeRequestId,
      );
      if (heldBy !== undefined) {
        out.held.push(area);
        continue;
      }
      const at = this.now();
      const claimedNow: KnownFactRecord[] = [];
      for (const fact of facts) {
        if (fact.handoff.state !== 'pending' && fact.handoff.state !== 'claimed') {
          claimedNow.push(fact);
          continue;
        }
        claimedNow.push(
          await this.apply(fact.id, (current) => claim(current, actor, input.changeRequestId, at)),
        );
      }
      const current = await input.readFile(factDocumentPath(area));
      const { entries, removed } = await this.entriesFor(claimedNow, current);
      out.artifacts.push(factDocumentArtifact(area, entries));
      out.written.push({ functionalArea: area, holds: entries.map((e) => e.key), removed });
    }
    if (out.written.length > 0 || out.held.length > 0) {
      getGovernanceLog().info(
        { changeRequestId: input.changeRequestId, written: out.written, held: out.held },
        'known_facts.handed_off',
      );
    }
    return out;
  }

  // What the area's file holds after this write: the facts the store wants there, with what the
  // file holds now that the store does not know (written by hand) kept.
  private async entriesFor(
    facts: readonly KnownFactRecord[],
    current: string | null,
  ): Promise<{ entries: FactEntry[]; removed: string[] }> {
    // The facts the store answers for in this file: every one a person accepted (a retired one
    // included: it must not be there), and any it put there.
    const owned = facts.filter(
      (fact) => wantedInFile(fact.status) || fact.status === 'retired' || fact.handoff.inFile,
    );
    const known = new Set(owned.map((fact) => fact.factKey));
    const kept = (current === null ? [] : parseFactDocument(current)).filter(
      (entry) => !known.has(entry.key),
    );
    const wanted = facts.filter((fact) => wantedInFile(fact.status));
    const entries: FactEntry[] = [...kept];
    for (const fact of wanted) entries.push(await this.entryOf(fact));
    const removed = owned.filter((fact) => !wantedInFile(fact.status)).map((f) => f.factKey);
    return { entries, removed };
  }

  private async entryOf(fact: KnownFactRecord): Promise<FactEntry> {
    const origin = await this.deps.changeRequests
      .describe(fact.origin.changeRequestId)
      .catch((error: unknown) => {
        // The file is written without where it was accepted; nothing else changes.
        getGovernanceLog().warn(
          { factId: fact.id, changeRequestId: fact.origin.changeRequestId, err: error },
          'known_facts.origin_unread',
        );
        return null;
      });
    return {
      key: fact.factKey,
      statement: fact.statement,
      source: fact.source,
      ...(origin !== null && { acceptedOn: `CR-${String(origin.crNumber)}` }),
    };
  }

  // ── the one write path ─────────────────────────────────────────────────────

  private async repositoryOf(changeRequestId: string): Promise<string | null> {
    const described = await this.deps.changeRequests.describe(changeRequestId);
    return described?.repositoryId ?? null;
  }

  // The transition applied to the version it was read at; read again and decided again when
  // another writer moved it first. A refusal throws `KnownFactRefusedError`.
  private async apply(
    factId: string,
    decide: (fact: KnownFactRecord) => Transition,
  ): Promise<KnownFactRecord> {
    for (let attempt = 1; ; attempt += 1) {
      const fact = await this.byId(factId);
      const next = decide(fact);
      if (!next.ok) throw new KnownFactRefusedError(next.refused);
      if (!next.changed) return fact;
      if (await this.deps.store.replace(next.fact, fact.version)) {
        return { ...next.fact, version: fact.version + 1 };
      }
      if (attempt >= MAX_ATTEMPTS) {
        throw new Error(`known fact ${factId} kept moving: ${String(MAX_ATTEMPTS)} writes lost`);
      }
    }
  }
}
