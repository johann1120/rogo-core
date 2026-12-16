// The producer side of a step's delivery: turn what a step produced into the files its
// DeliverableSpec expects and deliver them — into Rogo's store first (each file a revision of the
// attempt), then written into the worktree's step folder for later steps' agents to read. The store
// revision is the step's done-event; nothing is committed (_plans/cr-lands-as-one-commit.md 1.1):
// the CR folder is Rogo's bookkeeping and never part of the customer's history.
//
// Two producers share this:
//   - the headless executor (`resultFilesFor` maps an AgentResult to files)
//   - the human/session scribe (`deliverHumanVerdict` in core/human-loop)
//
// Pure mapping first, I/O last — `resultFilesFor` has no ports and is unit
// tested by itself.

import type { AgentResult } from '../../../agent-execution/core/domain/agent.js';
import type { TicketOutcome } from '../../../agent-execution/core/domain/interactive-ticket.js';
import { getLogger } from '../../../logger.js';
import { sha256 } from '../../../shared/core/domain/content-digest.js';
import { reviewDecisionOf } from '../domain/activity-output.js';
import { getCrDocumentRetention } from '../ports/CrDocumentRetention.port.js';
import { getCrFolderExport } from '../ports/CrFolderExport.port.js';
import { getProducedDocumentRepository } from '../ports/ProducedDocumentRepository.port.js';

import { documentRevisionIdentity } from './document-revision.js';
import { RESULT_JSON, stepDirRel, stepFileRel } from './layout.js';
import { markerFileName, renderMarker } from './markers.js';
import { type DeliverableSpec, renderReport } from './spec.js';
import { bareSubmission } from './submission-file.js';
import { renderVerdict } from './verdict.js';

export interface StepFile {
  // Relative to the step folder.
  file: string;
  content: string;
}

// The files a headless run's AgentResult owes its step folder, per the
// activity's spec. Null when the run produced nothing that defines done:
// the announce step of a human task (the human delivers later).
//   failed run       → `failed.md` marker (any kind)
//   verdict kind     → `result.md` with the verdict (review decision, or
//                      `completed` for a producer)
//   structured kind  → `result.json` = the contract's stored payload, bare
//   report kind      → `result.md` with RESULT: passed|failed
export function resultFilesFor(
  spec: DeliverableSpec,
  result: AgentResult,
  now: Date,
): StepFile[] | null {
  const out = result.outputData;
  if (out?.shape === 'human_task') return null;
  // Exhaustive on the status (Phase 10): a new member fails typecheck here.
  switch (result.status) {
    case 'failed': {
      return [
        {
          file: markerFileName('failed'),
          content: renderMarker({
            status: 'failed',
            at: now.toISOString(),
            by: 'system',
            reason: result.errorMessage ?? out?.summary ?? '',
          }),
        },
      ];
    }
    case 'waiting': {
      // Owed by someone else; the reconciler finds their files in git.
      return null;
    }
    case 'success':
    case 'blocked': {
      break;
    }
    default: {
      result.status satisfies never;
    }
  }
  switch (spec.kind) {
    case 'verdict': {
      return [verdictFile(spec, out)];
    }
    case 'structured': {
      // A structured activity that ended without its payload delivered
      // nothing valid; say so instead of inventing a result.
      if (out?.shape !== 'structured') return null;
      // The stored payload and nothing around it: the record (routing, documents, checks, the
      // obligation step's keys) stays in the database. A payload that is itself delivery-shaped
      // is unwrapped, so git never holds the delivery (`submission-file.ts`).
      return [
        {
          file: RESULT_JSON,
          content: `${JSON.stringify(bareSubmission(out.payload), null, 2)}\n`,
        },
      ];
    }
    case 'report': {
      return [reportFile(spec, result)];
    }
  }
}

function verdictFile(spec: DeliverableSpec, out: AgentResult['outputData']): StepFile {
  const review = reviewDecisionOf(out);
  const outcome: TicketOutcome = review ? review.decision : 'completed';
  const comments = review ? review.comments : (out?.summary ?? '');
  return {
    file: spec.resultFile,
    content: renderVerdict({ outcome, ...(comments.trim() !== '' && { comments }) }),
  };
}

function reportFile(spec: DeliverableSpec, result: AgentResult): StepFile {
  const raw = (result.outputData ?? {}) as Record<string, unknown>;
  const decision = raw['decision'];
  const passed = decision === undefined ? statusPassed(result.status) : decision !== 'rejected';
  const comments = typeof raw['comments'] === 'string' ? raw['comments'].trim() : '';
  const body = comments === '' ? (result.outputData?.summary ?? '') : comments;
  return { file: spec.resultFile, content: renderReport(passed, body) };
}

// A report with no explicit decision passes only on a clean success.
function statusPassed(status: AgentResult['status']): boolean {
  switch (status) {
    case 'success': {
      return true;
    }
    case 'failed':
    case 'blocked':
    case 'waiting': {
      return false;
    }
    default: {
      return status satisfies never;
    }
  }
}

export interface DeliverStepInput {
  changeRequestId: string;
  activityRecordId?: string;
  worktreePath: string;
  crNumber: number;
  crSlug: string;
  stepKey: string;
  files: StepFile[];
  // Extra repo-relative paths produced alongside (rendered documents) written out with it.
  extraPaths?: string[];
}

// What a delivery left: the store revisions of its own files, and every path written into the
// worktree (its files, the documents rendered beside it).
export interface StepDelivery {
  readonly revisions: readonly string[];
  readonly paths: readonly string[];
}

// An attempt returning to bytes it delivered before (A → B → A) is a new revision, so the export's
// newest is what it delivers now: a write intent naming the revision it follows. Absent for a first
// delivery of the bytes, whose revision keeps the identity it always had.
async function returnIntent(
  crId: string,
  owner: string | null,
  path: string,
  content: string,
): Promise<{ writeIntentId?: string }> {
  if (owner === null) return {};
  const documents = getProducedDocumentRepository();
  const plain = documentRevisionIdentity(crId, owner, path, content);
  if ((await documents.revision(crId, plain.id)) === null) return {};
  const history = await documents.history(crId, path);
  const previous = history.at(-1);
  return { writeIntentId: sha256(JSON.stringify(['delivery', previous?.id ?? null, content])) };
}

// This delivery's files into the store, then its export — every entry of its own attempt, each path
// at its newest revision (one-cr-store 9.1) — written into the worktree, and the entries marked
// exported once written. An identical delivery (a retry) adds no revision and returns the ones it
// delivered before. One worktree, one writer at a time.
//
// A gate can now run several validators AT ONCE (review-levels Phase 5: L2's
// design review is four parallel single-concern reviewers). They finish
// together and each delivers into the same worktree — and `git add` on a
// shared `.git/index` is not concurrency-safe. Two overlapping commits corrupt
// the index and both steps park with
// "short read while indexing … fatal: adding files failed".
//
// Serialised per worktree, not globally: two different CRs have two different
// indexes and must not wait on each other. The chain is a plain promise tail —
// the map holds one entry per in-flight worktree and drops it when the last
// writer for that worktree finishes, so it cannot grow without bound.
const deliveryChains = new Map<string, Promise<void>>();

function ignore(): void {
  // The chain carries timing, not results.
}

// Exported for a panel run's push (_plans/review-panels.md 3.7): several runs
// of one step deliver into one worktree at once, and a push that overlapped
// another's commit or push could send a stale head and be rejected.
export function serialisedByWorktree<T>(worktreePath: string, work: () => Promise<T>): Promise<T> {
  const previous = deliveryChains.get(worktreePath) ?? Promise.resolve();
  // `then(work, work)` so a failed delivery does not poison the ones queued
  // behind it — the caller still sees its own rejection through `run`.
  const run = previous.then(work, work);
  // Settled-not-rejected: the chain only needs to know WHEN the previous
  // writer finished, never whether it succeeded.
  const tail = run.then(ignore, ignore);
  deliveryChains.set(worktreePath, tail);
  // Drop the slot once this is the last writer, so the map tracks in-flight
  // worktrees rather than every worktree the process has ever seen.
  void tail.then(() => {
    if (deliveryChains.get(worktreePath) === tail) deliveryChains.delete(worktreePath);
  });
  return run;
}

export function deliverStepFiles(input: DeliverStepInput): Promise<StepDelivery> {
  return serialisedByWorktree(input.worktreePath, async () => {
    const ownPaths = input.files.map((file) =>
      stepFileRel(input.crNumber, input.crSlug, input.stepKey, file.file),
    );
    const owner = input.activityRecordId ?? null;
    const documents = getProducedDocumentRepository();
    // The store first: each file a revision of this attempt (an identical delivery is a retry,
    // while a latest A → B → A transition is a new revision).
    const revisions: string[] = [];
    for (const f of input.files) {
      const file = stepFileRel(input.crNumber, input.crSlug, input.stepKey, f.file);
      const latest = await documents.latest(input.changeRequestId, file);
      if (latest?.content !== f.content || latest.activityRecordId !== owner) {
        revisions.push(
          await getCrDocumentRetention().retain({
            changeRequestId: input.changeRequestId,
            activityRecordId: owner,
            path: file,
            content: f.content,
            ...(await returnIntent(input.changeRequestId, owner, file, f.content)),
          }),
        );
        continue;
      }
      const history = await documents.history(input.changeRequestId, file);
      const kept = history.at(-1);
      if (kept !== undefined) revisions.push(kept.id);
    }
    // Then the export: only this attempt's entries, at their revisions — a parallel renderer's
    // draft at a shared path is never this delivery's.
    const folder = getCrFolderExport();
    const exported = await folder.delivery({
      changeRequestId: input.changeRequestId,
      activityRecordId: owner,
      worktreePath: input.worktreePath,
      stepDir: stepDirRel(input.crNumber, input.crSlug, input.stepKey),
      paths: [...ownPaths, ...(input.extraPaths ?? [])],
    });
    // Written: nothing waits for a commit any more.
    await folder.acknowledge(input.changeRequestId, exported.entries);
    const paths = [...new Set([...ownPaths, ...exported.paths, ...(input.extraPaths ?? [])])];
    // The step's delivery (run-logging 6.8): the store revisions are its receipt.
    getLogger().info({ stepKey: input.stepKey, revisions, paths }, 'deliverable.delivered');
    return { revisions, paths };
  });
}
