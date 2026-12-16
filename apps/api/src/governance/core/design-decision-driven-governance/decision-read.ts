// A run's reads of the decision store (model-step-tools 5.5), as its change request sees it: the
// accepted decisions, one decision's full text with its supersedes chain, and the ones relevant by
// area — in place of a model reading `_rogo/decisions/` by hand. Relevance is the store's own
// mechanical scorer (`relevant`, `selectRelevant`), widened over the hierarchy exactly as the
// context gatherer widens it (`decisionQueryAreas`); nothing here ranks on its own.

import type { CompiledAreaIndex, DecisionRecord } from '@rogo/api-schemas';

import type { DecisionQuery } from '../ports/DecisionMemory.port.js';
import { decisionQueryAreas } from './relevance.js';

// The decision store bound to the run's change request (its repository, its branch's base).
export interface RunDecisionStore {
  readonly relevant: (query: DecisionQuery) => Promise<DecisionRecord[]>;
  readonly byId: (id: string) => Promise<DecisionRecord | null>;
  readonly all: () => Promise<readonly DecisionRecord[]>;
}

export interface RunDecisions {
  readonly store: RunDecisionStore;
  // The change request's areas and its repository's map, to widen them over the hierarchy.
  readonly crAreas: () => Promise<{ primary: string; touched: readonly string[] } | null>;
  readonly areaIndex: () => Promise<CompiledAreaIndex>;
}

export const DECISION_QUESTIONS = ['accepted', 'read', 'relevant'] as const;
export type DecisionQuestion = (typeof DECISION_QUESTIONS)[number];

export interface DecisionsQuery {
  readonly question: DecisionQuestion;
  readonly id?: string;
  readonly areas?: readonly string[];
  readonly keywords?: readonly string[];
}

export class DecisionReadRefused extends Error {
  override readonly name = 'DecisionReadRefused';
}

function summaryOf(record: DecisionRecord) {
  return {
    id: record.id,
    title: record.title,
    status: record.status,
    reversibility: record.reversibility,
    areas: record.areas,
    supersedes: record.supersedes,
    supersededBy: record.supersededBy,
    decision: record.decision,
  };
}

// The decisions a record replaced, oldest last, and the ones that replaced it, newest last: each
// id once, a cycle in bad data stopped where it repeats.
function chainOf(record: DecisionRecord, byId: ReadonlyMap<string, DecisionRecord>) {
  const replaced: string[] = [];
  const seen = new Set<string>([record.id]);
  const queue = [...record.supersedes];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    if (seen.has(next)) continue;
    seen.add(next);
    replaced.push(next);
    queue.push(...(byId.get(next)?.supersedes ?? []));
  }
  const replacedBy: string[] = [];
  for (let next = record.supersededBy; next !== null && !seen.has(next); ) {
    seen.add(next);
    replacedBy.push(next);
    next = byId.get(next)?.supersededBy ?? null;
  }
  return { replaced, replacedBy };
}

async function read(decisions: RunDecisions, id: string | undefined) {
  if (id === undefined) throw new DecisionReadRefused('read needs `id`.');
  const record = await decisions.store.byId(id);
  const all = await decisions.store.all();
  if (record === null) {
    const accepted = all.filter((entry) => entry.status === 'accepted').map((entry) => entry.id);
    throw new DecisionReadRefused(
      `No decision "${id}": the accepted ones are ${accepted.join(', ') || 'none'}.`,
    );
  }
  const byId = new Map(all.map((entry) => [entry.id, entry]));
  return { ...record, chain: chainOf(record, byId) };
}

async function relevant(decisions: RunDecisions, query: DecisionsQuery) {
  const cr = query.areas === undefined ? await decisions.crAreas() : null;
  const ids = query.areas ?? (cr === null ? [] : [cr.primary, ...cr.touched]);
  const areas = ids.length === 0 ? [] : decisionQueryAreas(await decisions.areaIndex(), ids);
  const records = await decisions.store.relevant({
    ...(areas.length > 0 && { areas }),
    ...(query.keywords !== undefined && {
      keywords: query.keywords.map((word) => word.toLowerCase()),
    }),
  });
  return { areas, decisions: records.map((record) => summaryOf(record)) };
}

/** One question of the decision store, as the run's change request sees it. */
export async function readDecisions(
  decisions: RunDecisions,
  query: DecisionsQuery,
): Promise<unknown> {
  switch (query.question) {
    case 'accepted': {
      const all = await decisions.store.all();
      return {
        decisions: all
          .filter((record) => record.status === 'accepted')
          .map((record) => summaryOf(record)),
      };
    }
    case 'read': {
      return await read(decisions, query.id);
    }
    case 'relevant': {
      return await relevant(decisions, query);
    }
  }
}
