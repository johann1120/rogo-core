// Claude's proposals for a merge conflict (_plans/merge-conflict-with-main.md 2.3), in the shape
// of the model analyst (`core/run-analysis/model/model-analyst.ts`): one queued merge conflict
// claimed under a lease, run once as a feature's headless run on the agent assigned to
// `merge_resolution` — the CR worktree as its read-only workspace, the contract
// `merge_resolution@1` through the engine — and a proposal stored per conflict. The api's propose
// loop calls `runNext` (Open decision D: in the api, outside Temporal).
//
// Where it differs from the analyst: its queue is the merge conflict row itself, claimed once its
// change request has stopped moving (parked on it, or ended) under a short lease the run renews
// while it is alive — a process that died, reloaded or was replaced by a deploy leaves it to be
// taken again within `leaseMs`, rather than a workflow retrying an activity; a renewal refused
// (another holder took it) stops the run, which stores nothing (`lost`); "no slot free" puts it
// back in the queue for the next tick; and a run is cut off at `runMs` whatever its lease.
//
// The model only proposes: nothing here writes anything but the proposals.

import {
  CR_TERMINAL_STATUSES,
  type SubmitMergeResolution,
  submitMergeResolutionSchema,
} from '@rogo/api-schemas';
import { errorMessage, truncate } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';
import { SubscriptionsUnavailableError } from '../../../../models/core/domain/subscriptions/errors.js';
import {
  type FrozenSettings,
  frozenValue,
} from '../../../../platform/core/domain/settings/frozen.js';
import { headlessRunCapsOf } from '../../../../platform/core/domain/settings/headless-limits.js';
import type { IAuditEmitter } from '../../../../platform/core/ports/AuditEmitter.port.js';
import { withRunContext } from '../../../../run-context.js';
import type { ChangeRequest } from '../../../../shared/core/domain/types.js';
import type { IGitService } from '../../../../shared/core/ports/GitService.port.js';
import { crDocsDirRel, crPlanFileRel, requirementsPathRel } from '../../deliverables/layout.js';
import type { BaseConflictItem, BaseConflictWithItems } from '../../domain/base-conflict.js';
import { featureOwner } from '../../domain/run-owner.js';
import type { IArtifactPersister } from '../../ports/ArtifactPersister.port.js';
import type { IBaseConflicts, ProposedConflict } from '../../ports/BaseConflicts.port.js';
import type { IChangeRequestService } from '../../ports/ChangeRequestService.port.js';
import type { ICrChangeNotifier } from '../../ports/CrChangeNotifier.port.js';
import type { DocumentSink } from '../../ports/DocumentSink.port.js';
import type { FeatureHeadlessRuns } from '../../ports/FeatureHeadlessRuns.port.js';
import type { IStepCommentService } from '../../ports/StepCommentService.port.js';
import type { IVerificationRunner } from '../../ports/VerificationRunner.port.js';
import { createEngine, type EngineOutcome } from '../../structured-contract/index.js';
import { closeRunChecks, openRunChecks } from '../../verification/check-runs.js';

import {
  conflictKey,
  MERGE_RESOLUTION_ACTIVITY,
  mergeResolutionContract,
  SUBMIT_MERGE_RESOLUTION,
} from './contract.js';
import { mergeRunFactsOf } from './run-facts.js';

export const MERGE_RESOLUTION_FEATURE = 'merge-resolution';

// How long one proposal may run before it is stopped.
export const PROPOSE_RUN_MS = 30 * 60_000;
// How long a claim lasts unless renewed, and how often a live run renews it: a holder that is
// gone loses it within two minutes; one that is alive misses three renewals before it does.
export const PROPOSE_LEASE_MS = 2 * 60_000;
export const PROPOSE_RENEW_MS = 30_000;
// How long a run waits for a subscription slot before it goes back to the queue.
export const PROPOSE_SLOT_WAIT_MS = 30_000;
// How much of each CR document the first message carries; the rest is in the worktree.
const DOCUMENT_CHARS = 20_000;

export type ProposeOutcome =
  // Nothing to propose.
  | 'idle'
  | 'proposed'
  | 'failed'
  // No subscription slot came free: queued again for the next tick.
  | 'busy'
  // Its change request ended: superseded instead.
  | 'superseded'
  // Its lease went to another holder while it ran: nothing stored.
  | 'lost';

export interface ConflictProposerDeps {
  conflicts: () => IBaseConflicts;
  featureRuns: () => FeatureHeadlessRuns;
  frozenSettings: (changeRequestId: string) => Promise<FrozenSettings | null>;
  changeRequests: () => Pick<IChangeRequestService, 'findById'>;
  git: () => Pick<
    IGitService,
    | 'resolveWorktreePath'
    | 'readFile'
    | 'openLookOnlyCopy'
    | 'lookOnlyCopyChanges'
    | 'removeLookOnlyCopy'
    | 'mergeConflicts'
    | 'readFileAtSha'
    | 'mergeInLookOnlyCopy'
  >;
  // What `check_resolution` typechecks a proposal's merge with (model-step-tools 9.1).
  runner: () => Pick<IVerificationRunner, 'verify'>;
  notifier: () => Pick<ICrChangeNotifier, 'bump'>;
  // The customer a repository belongs to; null for none.
  customerOf: (repositoryId: string) => Promise<string | null>;
  // The agent assigned to `merge_resolution` for a repository (the global default without one).
  agentFor: (repositoryId: string) => Promise<string | null>;
  engine: () => {
    persister: IArtifactPersister;
    comments: IStepCommentService;
    audit: IAuditEmitter;
  };
  runMs?: number;
  leaseMs?: number;
  renewMs?: number;
  slotWaitMs?: number;
  newCopyId: () => string;
  logger: Logger;
}

export class ConflictProposer {
  constructor(private readonly deps: ConflictProposerDeps) {}

  // How long a claim lasts unless the run renews it.
  get leaseMs(): number {
    return this.deps.leaseMs ?? PROPOSE_LEASE_MS;
  }

  // A process starting as `holder` (one api per hostname): whatever a process before it held
  // under that name is queued again at once instead of after its lease. How many.
  requeueHeld(holder: string): Promise<number> {
    return this.deps.conflicts().requeueHeldBy(holder);
  }

  async runNext(holder: string): Promise<ProposeOutcome> {
    const conflicts = this.deps.conflicts();
    const claimed = await conflicts.claimProposal(holder, this.leaseMs, { settledOnly: true });
    if (claimed === null) return 'idle';
    // The rest in its change request's frame (run-logging 0.3): the sweep's frame alone has no CR.
    return withRunContext({ changeRequestId: claimed.changeRequestId }, () =>
      this.runClaimed(claimed, holder),
    );
  }

  private async runClaimed(
    claimed: BaseConflictWithItems,
    holder: string,
  ): Promise<ProposeOutcome> {
    const conflicts = this.deps.conflicts();
    // The run's own stop: its deadline, or the lease it no longer holds.
    const stop = new AbortController();
    const lease = this.keepLease(claimed.id, holder, stop);
    try {
      const outcome = await this.propose(claimed, holder, stop, lease.lost);
      return lease.lost() ? 'lost' : outcome;
    } catch (error) {
      if (lease.lost()) return 'lost';
      if (error instanceof SubscriptionsUnavailableError && error.why === 'all_busy') {
        await conflicts.requeueProposal(claimed.id, holder);
        return 'busy';
      }
      const message = errorMessage(error);
      this.deps.logger.warn(
        { baseConflictId: claimed.id, err: error },
        'base_conflict.propose.failed',
      );
      await conflicts.failProposal(claimed.id, holder, message);
      return 'failed';
    } finally {
      lease.end();
    }
  }

  // The claim kept while the run is alive: renewed every `renewMs`, only while this holder
  // still holds it. A renewal refused — the lease ran out and another holder took it, or the
  // merge conflict was superseded — stops the run; one that throws (the database away a
  // moment) is logged, and the next one tries again before the lease runs out.
  private keepLease(
    id: string,
    holder: string,
    stop: AbortController,
  ): { lost: () => boolean; end: () => void } {
    let lost = false;
    let renewing = false;
    const timer = setInterval(() => {
      if (renewing || lost) return;
      renewing = true;
      this.deps
        .conflicts()
        .renewProposal(id, holder, this.leaseMs)
        .then((held) => {
          if (held) return;
          lost = true;
          stop.abort(new Error('the merge conflict’s lease went to another holder'));
        })
        .catch((error: unknown) => {
          this.deps.logger.warn(
            { baseConflictId: id, holder, err: error },
            'base_conflict.propose.renew_failed',
          );
        })
        .finally(() => {
          renewing = false;
        });
    }, this.deps.renewMs ?? PROPOSE_RENEW_MS);
    timer.unref();
    return {
      lost: () => lost,
      end: () => {
        clearInterval(timer);
      },
    };
  }

  private async propose(
    merge: BaseConflictWithItems,
    holder: string,
    stop: AbortController,
    lost: () => boolean,
  ): Promise<ProposeOutcome> {
    const conflicts = this.deps.conflicts();
    const cr = await this.deps.changeRequests().findById(merge.changeRequestId);
    if (cr === null || (CR_TERMINAL_STATUSES as ReadonlySet<string>).has(cr.status)) {
      await conflicts.supersedeOpen(merge.changeRequestId);
      return 'superseded';
    }
    const customerId = await this.deps.customerOf(cr.repositoryId);
    if (customerId === null) throw new Error('the change request belongs to no customer');
    const agentId = await this.deps.agentFor(cr.repositoryId);
    if (agentId === null) throw new Error(`no agent is assigned to ${MERGE_RESOLUTION_ACTIVITY}`);

    const git = this.deps.git();
    const workspace = {
      cwd: await git.resolveWorktreePath(cr.repositoryId, cr.id),
      readOnlyDirs: [],
    };
    const owner = featureOwner(MERGE_RESOLUTION_FEATURE, merge.id, customerId);
    const timer = setTimeout(() => {
      stop.abort(new Error('the proposal ran past its deadline'));
    }, this.deps.runMs ?? PROPOSE_RUN_MS);
    try {
      const frozen = await this.deps.frozenSettings(cr.id);
      const headless = await this.deps.featureRuns().open({
        owner,
        repositoryId: cr.repositoryId,
        caps: headlessRunCapsOf((setting) => frozenValue(frozen, setting)),
        agentId,
        workspace,
        systemPrompt: systemPromptOf(cr.targetBranch),
        prompt: firstMessageOf(cr, merge, await this.documentsOf(cr)),
        correlationId: `merge-resolution:${merge.id}`,
        // The change request's work (claude-api-key-per-use, 3.3).
        apiKeyUse: 'cr_work',
        nullScenario: 'minimal',
        subscription: {
          // A feature's run outside the CR's steps, as an analysis is: never a step's slot.
          leaseKind: 'analysis',
          slotWaitMs: this.deps.slotWaitMs ?? PROPOSE_SLOT_WAIT_MS,
          lookOnlyCopy: {
            open: () => git.openLookOnlyCopy(cr.repositoryId, cr.id, this.deps.newCopyId()),
            changes: (copy) => git.lookOnlyCopyChanges(copy),
            remove: (copy) => git.removeLookOnlyCopy(copy),
          },
        },
        signal: stop.signal,
      });
      // The run's checks (model-step-tools 9.1): opened with it, aborted and closed with it.
      const runId = `${MERGE_RESOLUTION_FEATURE}:${merge.id}`;
      openRunChecks(runId);
      let outcome: EngineOutcome;
      try {
        outcome = await createEngine(this.deps.engine()).runActivity(
          { contract: mergeResolutionContract, activityRole: 'coder' },
          headless.host,
          {
            owner,
            workspace,
            documents: memorySink(),
            stepKey: `${MERGE_RESOLUTION_FEATURE}/${merge.id}`,
            activityType: MERGE_RESOLUTION_ACTIVITY,
            agentId,
            today: new Date().toISOString().slice(0, 10),
            stepParameters: { baseConflictId: merge.id },
            priorOutputs: {},
            // Its conflicts, its proposal composed and checked, its change request's reads.
            stepFacts: mergeRunFactsOf(
              { merge, cr, runId, worktreePath: workspace.cwd },
              {
                git,
                // Read at the check: a run that checks nothing needs no runner.
                runner: { verify: (path, options) => this.deps.runner().verify(path, options) },
                newCopyId: this.deps.newCopyId,
              },
            ),
          },
        );
      } finally {
        closeRunChecks(runId);
      }
      await headless.finish(
        outcome.delivered ? { delivered: true } : { delivered: false, message: outcome.message },
      );
      // The lease went elsewhere while it ran: what it made is not this holder's to store.
      if (lost()) return 'lost';
      if (!outcome.delivered) {
        await conflicts.failProposal(merge.id, holder, outcome.message);
        return 'failed';
      }
      const payload = submitMergeResolutionSchema.parse(outcome.output.payload);
      const stored = await conflicts.storeProposals(
        merge.id,
        holder,
        proposalsOf(payload, merge.items),
        agentId,
      );
      if (!stored) return 'lost';
      await this.deps.notifier().bump(cr.id, 'base_conflict.proposed');
      return 'proposed';
    } finally {
      clearTimeout(timer);
    }
  }

  // The CR's requirements, design and plan as its worktree holds them; null when absent.
  private async documentsOf(cr: ChangeRequest): Promise<CrDocuments> {
    const git = this.deps.git();
    // `readFile` answers null for a file that is not there: a throw is git failing, kept as null.
    const read = (rel: string) =>
      git.readFile(cr.repositoryId, cr.id, rel).catch((error: unknown) => {
        this.deps.logger.warn({ err: error, path: rel }, 'base_conflict.document_unread');
        return null;
      });
    const docs = crDocsDirRel(cr.crNumber, cr.slug);
    const paths = {
      requirements: requirementsPathRel(cr.crNumber, cr.slug),
      design: `${docs}/design/design.md`,
      plan: crPlanFileRel(cr.crNumber, cr.slug),
    };
    return {
      paths,
      requirements: await read(paths.requirements),
      design: await read(paths.design),
      plan: await read(paths.plan),
    };
  }
}

// Each resolution on its conflict's row: a side, or the merged text, and why.
function proposalsOf(
  payload: SubmitMergeResolution,
  items: readonly BaseConflictItem[],
): ProposedConflict[] {
  const byKey = new Map(items.map((item) => [conflictKey(item.ordinal), item]));
  return payload.resolutions.flatMap((r) => {
    const item = byKey.get(r.conflictId);
    if (item === undefined) return [];
    return [
      {
        itemId: item.id,
        proposal: {
          choice: r.choice,
          text: r.choice === 'merged' ? (r.text ?? null) : null,
          why: r.why,
        },
      },
    ];
  });
}

// The engine's draft, kept in memory for the one run: a proposal writes no documents.
function memorySink(): DocumentSink {
  let draft: Record<string, unknown> | null = null;
  return {
    writeArtifact: (artifact) =>
      Promise.reject(
        new Error(
          `a merge resolution writes no documents (asked to write ${artifact.relativePath})`,
        ),
      ),
    readDraft: () => Promise.resolve(draft),
    mergeDraft: (patch) => {
      draft = { ...draft, ...patch };
      return Promise.resolve();
    },
  };
}

interface CrDocuments {
  paths: { requirements: string; design: string; plan: string };
  requirements: string | null;
  design: string | null;
  plan: string | null;
}

export function systemPromptOf(targetBranch: string): string {
  return [
    "You are Rogo's merge resolver. This change request's branch no longer merges with its target",
    `branch, ${targetBranch}: git left the conflicts the first message lists. Propose a resolution`,
    'for every one of them, with why.',
    '',
    `Left is ${targetBranch}, as it is now. Right is this change request. For each conflict choose`,
    `left (${targetBranch}'s side as it is), right (this change request's side as it is) or merged`,
    '(your own text, keeping what both sides meant). A whole-file conflict takes left or right only.',
    'A merged text is exactly the lines that replace the conflict there — the file as it should',
    'read, in its own indentation and line endings, with no conflict markers.',
    '',
    "You propose; you change nothing. The working directory is this change request's worktree:",
    'read it with Read, Grep and Glob. A person decides every conflict after you, and nothing is',
    'merged until they have.',
    '',
    'Rogo answers what you would otherwise reconstruct: `conflict` lists every conflict and the two',
    'shas (a whole file on either side is `file_at` at that sha; what one of the target’s commits',
    'changed in a file is `history` with its `sha` and `path`). Before you submit,',
    '`preview_resolution` shows each file as your resolutions merge it and `check_resolution`',
    'typechecks that merge in a throwaway copy — fix what either finds, then submit.',
    '',
    `When you have a resolution for every conflict, call ${SUBMIT_MERGE_RESOLUTION} once with all of them.`,
  ].join('\n');
}

function fenced(text: string | null): string {
  if (text === null) return '(none: that side has no such file)';
  return `\`\`\`\n${text}${text.endsWith('\n') || text === '' ? '' : '\n'}\`\`\``;
}

function conflictSection(item: BaseConflictItem): string {
  const head = `### ${conflictKey(item.ordinal)} — ${item.path}`;
  if (item.kind === 'file') {
    const renamed =
      item.leftPath === null && item.rightPath === null
        ? []
        : [
            `Left's path: ${item.leftPath ?? item.path}. Right's path: ${item.rightPath ?? item.path}.`,
          ];
    return [
      `${head} (whole file: ${item.why ?? 'file'}; left or right only)`,
      ...renamed,
      ...(item.why === 'binary' || item.why === 'too_large' || item.why === 'added_both'
        ? ["Its contents are not shown; read this change request's side in the worktree."]
        : ['Left:', fenced(item.left), 'Right:', fenced(item.right)]),
    ].join('\n');
  }
  return [
    `${head}, from line ${String(item.startLine ?? 1)}`,
    'Before it:',
    fenced(item.contextBefore),
    'Left:',
    fenced(item.left),
    'Base (what both sides started from):',
    fenced(item.base),
    'Right:',
    fenced(item.right),
    'After it:',
    fenced(item.contextAfter),
  ].join('\n');
}

// A document past DOCUMENT_CHARS is cut, the cut noted (`… [N more]`) and its file named for the
// rest.
function document(title: string, text: string | null, path: string): string[] {
  if (text === null) return [];
  const shown = truncate(text, DOCUMENT_CHARS, { noting: true });
  return [
    '',
    `## ${title} (${path})`,
    shown === text ? text : `${shown}\n(read ${path} for the rest)`,
  ];
}

export function firstMessageOf(
  cr: ChangeRequest,
  merge: BaseConflictWithItems,
  docs: CrDocuments,
): string {
  const more = merge.commitsTotal - merge.commits.length;
  const commits = [
    ...merge.commits.map((c) => `- ${c.sha.slice(0, 12)} ${c.subject}`),
    ...(more > 0 ? [`- and ${String(more)} more`] : []),
  ];
  return [
    `# CR-${String(cr.crNumber)}: ${cr.title}`,
    ...(cr.description === null || cr.description === '' ? [] : ['', cr.description]),
    '',
    `${String(merge.commitsTotal)} commits on ${merge.targetBranch} (${merge.targetSha.slice(0, 12)}) are not in this change request (${merge.oursSha.slice(0, 12)}), and conflict with it in ${merge.files.join(', ')}:`,
    ...commits,
    ...document('Requirements', docs.requirements, docs.paths.requirements),
    ...document('Design', docs.design, docs.paths.design),
    ...document('Plan', docs.plan, docs.paths.plan),
    '',
    `## The conflicts (${String(merge.items.length)})`,
    ...merge.items.flatMap((item) => ['', conflictSection(item)]),
  ].join('\n');
}
