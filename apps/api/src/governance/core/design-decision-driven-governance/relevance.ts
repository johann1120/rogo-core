// Decision-memory relevance — the whole of retrieval, and deliberately
// mechanical: area-intersection hits ×3, tag hits ×2, keyword hits in the
// title or the decision line ×1, ties broken newest-CR-first.
//
// No embeddings, no LLM ranking. Retrieval feeds a design activity's context,
// so it has to be reproducible run to run and answerable by a fake — a model
// that ranked its own precedent would make every design non-deterministic and
// every gate untestable.
//
// Production (`WorktreeDecisionMemory`) and `FakeDecisionMemory` both select
// through `selectRelevant` here, so the fake cannot answer differently from
// the real store (conventions L).
//
// Area matching itself stays EXACT: a `DecisionQuery` carries no tree. The
// caller hands over the CR's ids already expanded to every functional area
// that meets them (`decisionQueryAreas`), so the hierarchy reaches the
// precedent without the store knowing the map (functional-area-hierarchy 2.2).

import type { CompiledAreaIndex, DecisionRecord, DecisionStatus } from '@rogo/api-schemas';
import { meetingIds } from '../code-map-driven-governance/hierarchy.js';
import type { DecisionQuery } from '../ports/DecisionMemory.port.js';

// A proposed decision is not yet precedent; a superseded one is history.
export const DEFAULT_DECISION_STATUS: DecisionStatus[] = ['accepted'];
export const DEFAULT_RELEVANCE_LIMIT = 10;

const AREA_WEIGHT = 3;
const TAG_WEIGHT = 2;
const KEYWORD_WEIGHT = 1;

/**
 * The `areas` of a decision query for a CR classified under `ids`: every
 * functional area that MEETS one of them — itself, its ancestors, its
 * descendants (siblings do not meet) — so a decision on a parent is precedent
 * for a change to its child, and the reverse (functional-area-hierarchy 2.2).
 * The CR's former ids resolve first, and the former ids of every area reached
 * are added, so a decision whose `areas:` still name an old id is found
 * (2.4). An id the map does not know stays as itself. Every gatherer, headless
 * and fake, builds its query through this.
 */
export function decisionQueryAreas(index: CompiledAreaIndex, ids: readonly string[]): string[] {
  return meetingIds(index, ids, { withFormer: true });
}

// Status filter + score + tie-break + limit, in one place so every caller
// applies the same defaults.
export function selectRelevant(records: DecisionRecord[], query: DecisionQuery): DecisionRecord[] {
  const pool = filterByStatus(records, query.status ?? DEFAULT_DECISION_STATUS);
  return rankDecisions(pool, query).slice(0, query.limit ?? DEFAULT_RELEVANCE_LIMIT);
}

export function filterByStatus(
  records: DecisionRecord[],
  status: DecisionStatus[],
): DecisionRecord[] {
  return records.filter((record) => status.includes(record.status));
}

// Scored, best first. A query carrying signals drops the zero-score records:
// injecting unrelated precedent into a design's context is worse than
// injecting none. A query with no signals at all is "show me the store", so
// it ranks everything newest-CR-first instead.
export function rankDecisions(records: DecisionRecord[], query: DecisionQuery): DecisionRecord[] {
  const areas = normalize(query.areas);
  const keywords = normalize(query.keywords);
  const hasSignals = areas.length > 0 || keywords.length > 0;

  return records
    .map((record) => ({ record, score: scoreDecision(record, areas, keywords) }))
    .filter((scored) => !hasSignals || scored.score > 0)
    .toSorted(
      (a, b) =>
        b.score - a.score ||
        // Newest CR first: the later decision is the one still in force.
        b.record.crNumber - a.record.crNumber ||
        // Last resort, so equal-scoring peers from one CR keep a stable order.
        a.record.id.localeCompare(b.record.id),
    )
    .map((scored) => scored.record);
}

export function scoreDecision(record: DecisionRecord, areas: string[], keywords: string[]): number {
  const recordAreas = new Set(normalize(record.areas));
  const recordTags = new Set(normalize(record.tags));
  // Title and decision line only — matching the context/consequences prose
  // would score every decision that merely mentions the topic in passing.
  const haystack = `${record.title}\n${record.decision}`.toLowerCase();

  let score = 0;
  for (const area of areas) {
    if (recordAreas.has(area)) score += AREA_WEIGHT;
  }
  for (const keyword of keywords) {
    if (recordTags.has(keyword)) score += TAG_WEIGHT;
    if (haystack.includes(keyword)) score += KEYWORD_WEIGHT;
  }
  return score;
}

// Case and whitespace are authoring noise, not signal: `areas` come from a
// compiled area map, `keywords` from a CR title typed by a human.
function normalize(values: string[] | undefined): string[] {
  return (values ?? []).map((value) => value.trim().toLowerCase()).filter((value) => value !== '');
}
