// The known facts as a change request's run meets them (verified-review-cycle 10), handed to the
// contract engine as one of its ports (`EnginePorts.knownFacts`, `createEngine(ports)`) — the
// engine reaches no registry, so this is built by the places that build an engine, the way the
// review protocol's ports are (`knownFactsEnginePorts()`):
//
//   forRun     the accepted facts a run's `doc_fact` claims are checked against, each re-checked
//              on its source in the run's worktree (a contradicted one is flagged, 10.3), by the
//              path of the document they are written to (10.2)
//   propose    a judged submission's refuted, document-evidenced claims, proposed as facts (10.1),
//              the area from the worktree's code map
//   forVerifier the accepted facts the reading verifier is asked with: those on the areas each
//              claim's subject meets (10.2) — context for its question, never the answer
//   handOff    an approved design review's write of `_rogo/facts/<area>.md` for every area the
//              change request touches that owes one (10.0)
//
// Each never throws: a store that cannot be read or written leaves the run as it was, logged.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the worktree root */

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { CompiledAreaIndex } from '@rogo/api-schemas';
import type { AgentArtifact } from '../../../agent-execution/core/domain/agent.js';
import type { CrAreas } from '../../../change-requests/core/domain/cr-areas.js';
import { isAbsence } from '../../../shared/core/domain/absent-on.js';
import type { KnownFactText } from '../../../shared/core/domain/citation/index.js';
import { compileAreaIndex } from '../code-map-driven-governance/area-map.js';
import { meetingIds } from '../code-map-driven-governance/hierarchy.js';
import { resolveLabels } from '../code-map-driven-governance/labels.js';
import type { ClaimVerifierKnownFact } from '../ports/ClaimVerifier.port.js';
import { getGovernanceLog } from '../ports/GovernanceLog.port.js';

import { knownFactTextsOf } from './delivery.js';
import type { KnownFactRecord } from './fact.js';
import { knownFacts } from './index.js';
import type { Refutation } from './proposal.js';
import type { KnownFactsService } from './service.js';

/**
 * The code map's functional areas for a path, as a fact's area is taken: none for a path only the
 * root's catch-all default covers (`unclaimed` — the root's `shared` claims no code), so a fact on
 * such a document is never filed under an area every change request meets by its ancestry.
 */
export function claimedAreasOf(index: CompiledAreaIndex, repoPath: string): readonly string[] {
  const labels = resolveLabels(index, repoPath);
  return labels.unclaimed ? [] : labels.areas;
}

/**
 * The facts on the functional areas each claim's subject meets, by the documents' rule
 * (`meetingIds`: the area, its ancestors and its descendants, former ids included): one entry per
 * fact, naming the claims it is on. A subject the map leaves unclaimed meets none.
 */
export function factsForSubjects(
  index: CompiledAreaIndex | null,
  facts: readonly KnownFactRecord[],
  items: readonly { claimId: string; subjectPath: string }[],
): ClaimVerifierKnownFact[] {
  if (index === null || facts.length === 0) return [];
  const claimsOf = new Map<string, string[]>();
  for (const item of items) {
    const meeting = new Set(
      meetingIds(index, [...claimedAreasOf(index, item.subjectPath)], { withFormer: true }),
    );
    for (const fact of facts) {
      if (!meeting.has(fact.functionalArea)) continue;
      claimsOf.set(fact.id, [...(claimsOf.get(fact.id) ?? []), item.claimId]);
    }
  }
  return facts.flatMap((fact) => {
    const claimIds = claimsOf.get(fact.id);
    if (claimIds === undefined) return [];
    return [
      {
        key: fact.factKey,
        functionalArea: fact.functionalArea,
        statement: fact.statement,
        source: {
          path: fact.source.path,
          ...(fact.source.line !== undefined && { line: fact.source.line }),
        },
        quote: fact.source.quote,
        claimIds,
      },
    ];
  });
}

export interface KnownFactsEnginePort {
  // The accepted facts the reading verifier is asked with (10.2): those on the areas the items'
  // subjects meet, each re-checked on its source first.
  forVerifier(input: {
    changeRequestId: string;
    repositoryId?: string;
    worktreePath: string;
    items: readonly { claimId: string; subjectPath: string }[];
  }): Promise<ClaimVerifierKnownFact[]>;
  forRun(input: {
    readOnly?: boolean;
    changeRequestId: string;
    repositoryId?: string;
    worktreePath: string;
  }): Promise<ReadonlyMap<string, readonly KnownFactText[]>>;
  propose(input: {
    changeRequestId: string;
    repositoryId?: string;
    activityRecordId: string;
    activityType: string;
    worktreePath: string;
    areas: CrAreas | null;
    refutations: readonly Refutation[];
  }): Promise<void>;
  handOff(input: {
    changeRequestId: string;
    repositoryId?: string;
    worktreePath: string;
    areas: CrAreas | null;
  }): Promise<AgentArtifact[]>;
}

const NOTHING: ReadonlyMap<string, readonly KnownFactText[]> = new Map();

// A worktree file, or null when it is not there; any other failure is thrown to the caller, which
// logs it (`known_facts.source_unread`, `known_facts.handoff_failed`).
function worktreeReader(worktreePath: string): (relPath: string) => Promise<string | null> {
  return async (relPath) => {
    try {
      return await readFile(path.join(worktreePath, relPath), 'utf8');
    } catch (error) {
      if (isAbsence(error, ['ENOENT', 'ENOTDIR'])) return null;
      throw error;
    }
  };
}

/** The engine port over a service. */
export function knownFactsEnginePortOf(service: KnownFactsService): KnownFactsEnginePort {
  return {
    async forVerifier(input) {
      if (input.items.length === 0) return [];
      try {
        const facts = await service.forRun({
          changeRequestId: input.changeRequestId,
          ...(input.repositoryId !== undefined && { repositoryId: input.repositoryId }),
          read: worktreeReader(input.worktreePath),
        });
        if (facts.delivered.length === 0) return [];
        const index = await compileAreaIndex(input.worktreePath);
        return factsForSubjects(index, facts.delivered, input.items);
      } catch (error) {
        getGovernanceLog().warn(
          { changeRequestId: input.changeRequestId, err: error },
          'known_facts.verifier_unread',
        );
        return [];
      }
    },
    async forRun(input) {
      try {
        const facts = await service.forRun({
          ...(input.readOnly === true && { readOnly: true }),
          changeRequestId: input.changeRequestId,
          ...(input.repositoryId !== undefined && { repositoryId: input.repositoryId }),
          read: worktreeReader(input.worktreePath),
        });
        return knownFactTextsOf(facts.delivered);
      } catch (error) {
        getGovernanceLog().warn(
          { changeRequestId: input.changeRequestId, err: error },
          'known_facts.run_unread',
        );
        return NOTHING;
      }
    },
    async propose(input) {
      if (input.refutations.length === 0) return;
      try {
        const index = await compileAreaIndex(input.worktreePath).catch((error: unknown) => {
          // No code map: a fact goes to the change request's primary area.
          getGovernanceLog().warn(
            { changeRequestId: input.changeRequestId, err: error },
            'known_facts.code_map_unread',
          );
          return null;
        });
        await service.propose({
          changeRequestId: input.changeRequestId,
          ...(input.repositoryId !== undefined && { repositoryId: input.repositoryId }),
          activityRecordId: input.activityRecordId,
          activityType: input.activityType,
          refutations: input.refutations,
          areasOf: (repoPath) => (index === null ? null : claimedAreasOf(index, repoPath)),
          ...(input.areas !== null && { fallbackArea: input.areas.primary }),
        });
      } catch (error) {
        getGovernanceLog().warn(
          { changeRequestId: input.changeRequestId, err: error },
          'known_facts.propose_failed',
        );
      }
    },
    async handOff(input) {
      if (input.areas === null) return [];
      try {
        const index = await compileAreaIndex(input.worktreePath);
        const areas = new Set(
          meetingIds(index, [input.areas.primary, ...input.areas.touched], { withFormer: true }),
        );
        const outcome = await service.handOff({
          changeRequestId: input.changeRequestId,
          ...(input.repositoryId !== undefined && { repositoryId: input.repositoryId }),
          areas,
          readFile: worktreeReader(input.worktreePath),
        });
        return outcome.artifacts;
      } catch (error) {
        getGovernanceLog().warn(
          { changeRequestId: input.changeRequestId, err: error },
          'known_facts.handoff_failed',
        );
        return [];
      }
    },
  };
}

/** `{ knownFacts }` for `createEngine({...})`; empty while no store is wired. */
export function knownFactsEnginePorts(): { knownFacts?: KnownFactsEnginePort } {
  const service = knownFacts();
  return service === null ? {} : { knownFacts: knownFactsEnginePortOf(service) };
}
