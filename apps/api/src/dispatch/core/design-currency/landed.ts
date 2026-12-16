// What landed since a change request's basis, and whether its design still waits for a redo: the
// design currency, a feature of its own (_plans/mvp-rework/10-cr-orchestration.md, step 1), read by
// the Dispatcher's findings (`rules/out-of-date.ts`) and its acts. Pure.
//
// - `landedFor`: a commit after its basis, in its own repository, changed files in a functional
//   area that collides with one it touches (`collide`, `facts/meet.ts`: the same, under it or above
//   it; never a cross-cutting one). Commits of the change requests it comes after
//   are left out: they are the point of the chain.
// - `needsRedo`: what landed is not judged `unaffected` yet.
//
// A change request waiting at its stop point (_plans/mvp-rework/10-cr-orchestration.md) keeps the
// commits of what it comes after: it is ready once its predecessor completed with its PR open, and
// designs before that merge, so the merge must not be dropped. Its judgement counts for the current
// arrival only (`judgementKeyOf`).

import type { LandedCommit } from '@rogo/api-schemas';

import {
  basisOf,
  type DispatchChangeRequest,
  type DispatchFacts,
  isWaiting,
  sinceKeyOf,
} from '../facts/facts.js';
import { impactJudgementMatchesSource } from '../facts/impact-identity.js';
import { collide } from '../facts/meet.js';

// Every functional area it touches: declared, designed (where its detailed design lands, so a
// commit only in an area the design added is judged, not read current), then changed.
export function touchedAreas(
  cr: Pick<DispatchChangeRequest, 'declared' | 'designed' | 'changed'>,
): string[] {
  return [
    ...new Set([...cr.declared, ...cr.designed, ...cr.changed.map((c) => c.functionalAreaId)]),
  ];
}

// The key a judgement of it is stored under: its basis's (`sinceKeyOf`), and for one waiting at its
// stop point the arrival too (its `stoppedAt`, set anew on each arrival) — a judgement made while
// its design still ran, or for an earlier arrival at the same base and head, is not trusted.
export function judgementKeyOf(cr: Pick<DispatchChangeRequest, 'basis' | 'ref' | 'stop'>): string {
  const key = sinceKeyOf(basisOf(cr));
  return isWaiting(cr) && cr.stop !== null ? `${key}@${cr.stop.stoppedAt ?? ''}` : key;
}

// Whether it may be judged now: started, or a draft whose turn has come.
export function judgeable(cr: DispatchChangeRequest): boolean {
  return cr.readiness === null || cr.readiness === 'ready';
}

// The landed commits that matter to it, each with only the functional areas that meet its own,
// in its own repository: a merge in another moves no basis of its. Oldest first.
export function landedFor(cr: DispatchChangeRequest, facts: DispatchFacts): LandedCommit[] | null {
  const landed = facts.landed.get(cr.ref.id);
  if (landed === undefined || 'unknown' in landed.result) return null;
  const { repositoryId } = cr.ref;
  const mine = touchedAreas(cr);
  const predecessors = new Set(isWaiting(cr) ? [] : cr.predecessors);
  const out: LandedCommit[] = [];
  for (const commit of landed.result.commits) {
    if (commit.changeRequestId !== null && predecessors.has(commit.changeRequestId)) continue;
    const areas = commit.functionalAreas.filter((area) =>
      mine.some(
        (m) =>
          collide(
            facts,
            { repositoryId, functionalAreaId: m },
            { repositoryId, functionalAreaId: area.functionalAreaId },
          ) !== null,
      ),
    );
    if (areas.length === 0) continue;
    out.push(landedCommitOf(facts, repositoryId, commit, areas));
  }
  return out.toSorted((a, b) => a.at.localeCompare(b.at));
}

function landedCommitOf(
  facts: DispatchFacts,
  repositoryId: string,
  commit: {
    sha: string;
    at: string;
    subject: string;
    changeRequestId: string | null;
  },
  areas: { functionalAreaId: string; files: number }[],
): LandedCommit {
  return {
    repositoryId,
    sha: commit.sha,
    at: commit.at,
    subject: commit.subject,
    changeRequest:
      commit.changeRequestId === null
        ? null
        : { id: commit.changeRequestId, displayNumber: displayOf(facts, commit.changeRequestId) },
    functionalAreas: areas,
  };
}

function displayOf(facts: DispatchFacts, id: string): string {
  return facts.names.get(id) ?? 'a change request';
}

// Whether what landed still waits for a redo: R13 has it out of date (`landed`) and its
// judgement of the newest commit is not `unaffected` — `affects`, `unsure`, or none to go by
// (pending, over budget, failed, no model). A redo that takes main in records a new basis, after
// which nothing has landed: false again. A basis it cannot read (`basis_unknown`) has no
// judgement to wait for: false.
export function needsRedo(cr: DispatchChangeRequest, facts: DispatchFacts): boolean {
  const head = landedFor(cr, facts)?.at(-1)?.sha;
  if (head === undefined) return false;
  const sinceKey = judgementKeyOf(cr);
  return !(facts.judgements.get(cr.ref.id) ?? []).some(
    (j) =>
      j.sinceKey === sinceKey &&
      j.headSha === head &&
      impactJudgementMatchesSource(cr, j) &&
      j.verdict === 'unaffected',
  );
}
