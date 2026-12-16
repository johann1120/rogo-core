// The leftover reaper (box-disk-maintenance 5.9): removes what a change
// request of THIS stack left behind once the CR is over — its preview, the
// Docker objects labelled for it, its worktree and its developers' worktrees.
// It runs in the worker (the process holding the Docker socket and the source
// volume): one pass at boot, then one per interval.
//
// Which CRs: `eligibility.ts` — completed, failed or cancelled past the grace
// period, or force-killed (the row active, Temporal's workflow closed). The
// workflow's own one-shot cleanup (`cleanup-cr-worktree.ts`) still runs on
// completion (and on cancel, for a history from before the
// `cancel-keeps-worktree` marker); this catches what it never reaches: failed
// and cancelled CRs after their grace (P8-D7 keeps a failed one only that long;
// _plans/one-redo-always-available.md 1.5 keeps a cancelled one as long, so
// either can be redone), terminated workflows, and Docker objects a preview or
// an agent left with labels and no `stop`.
//
// Ownership is proved before every removal, never assumed from a name or a
// folder:
//   - Docker: only objects labelled `rogo.stack=<this stack>` AND
//     `rogo.cr-id=<an eligible CR of this stack's database>`. An unlabelled
//     object, another stack's, or one naming a CR id this database does not
//     have is never touched. Containers go first, then volumes and networks,
//     then images.
//   - Worktrees: only the path this stack's own row records, when it is the
//     path the git service composes for that CR, exists, and is locked with
//     `rogo:<stack>:<crId>` (`worktreeOwnerReason`); then only when it holds
//     nothing staged, unstaged, untracked or unpushed (`holdsNoLocalWork`).
//     Developers' worktrees: the same lock and local-work check, plus the
//     existing rule that their branch has nothing unpushed to the CR branch.
//     Any inspection that fails keeps the tree.
//   - The preview's own `stop` (the repo's `_rogo/deploy.yaml`) runs first,
//     from the owned worktree while it still exists — the same small call
//     `cleanup-cr-worktree.ts` makes, duplicated here so no release-gated
//     folder changes.
//
// Shape: a running guard (a tick while a pass runs is dropped), per-object
// failure isolation (one refusal is logged and the pass goes on; the next pass
// retries it, every removal being idempotent), `stop()` that ends a pass
// between two objects and resolves once it has, and a quiet skip when there is
// no Docker daemon or the stack is `unknown`. Report-only mode logs every
// removal it would make and makes none.
//
// Preview leases (_plans/rogo-preview-cap-and-build.md, 3.2–3.3), when the
// lease store is handed in. Every release goes through `releasePreviewLease`,
// so the waiting CRs are woken:
//   - an eligible CR's lease goes back once, after its objects were removed,
//     every kind re-listed by its exact `rogo.stack` + `rogo.cr-id` labels
//     answers, and every answer is empty. An error is never absence: a kind
//     Docker could not list keeps the lease for the next pass. This is how a
//     failed or cancelled CR's lease comes back after its grace, and how a
//     failed `stop` is retried.
//   - a reconcile of the leases the per-CR cleanup did not settle:
//       a `held` lease of an active CR whose exact-label container listing
//       answers none, and whose current attempt (`attemptStartedAt`, never
//       `acquiredAt`) began longer ago than the deploy timeout plus a margin —
//       a deploy that left nothing behind. A younger one is mid-build and kept;
//       a `waiting` lease of a CR that is terminal, or no longer at
//       `preview_deploy` (a redo moved it back, a pause or a park took it
//       off): a waiter holds no slot, and its workflow asks again if it is
//       still waiting.
//     A held lease of a failed or cancelled CR is never released for being
//     terminal — only by the first rule, after the grace period.
//   Report-only mode says which leases it would release and releases none.

import path from 'node:path';

import { CR_ACTIVE_STATUSES, type CrStatus } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';

import { getLogger } from '../../../logger.js';
import {
  noteSweepFailure,
  type SweepHandle,
  startSweep,
  withRunContext,
  withSweep,
} from '../../../run-context.js';
import {
  holdsNoLocalWork,
  type IGitService,
  type WorktreeLocalWork,
} from '../../../shared/core/ports/GitService.port.js';
import {
  DEPLOY_FILE,
  MAX_DEPLOY_TIMEOUT_MS,
  parseDeployFile,
  previewOptionsOf,
} from '../domain/deploy-file.js';
import { mayWaitForPreview } from '../domain/snapshot.js';
import { worktreeOwnerReason } from '../domain/worktree-layout.js';
import type { CleanupCr, CrCleanupReader, CrWorkflowState } from '../ports/CrCleanupReader.port.js';
import {
  CR_DOCKER_KINDS,
  type CrDockerKind,
  type CrDockerObject,
  type CrDockerObjects,
  labelledOwner,
  ROGO_CR_ID_LABEL,
  ROGO_STACK_LABEL,
} from '../ports/CrDockerObjects.port.js';
import type { IPreviewDeployer } from '../ports/PreviewDeployer.port.js';
import type { IPreviewLeaseStore, PreviewLease } from '../ports/PreviewLeaseStore.port.js';
import type { IVerificationRunLease } from '../ports/VerificationRunLease.port.js';
import { type ReleasePreviewLeaseDeps, releasePreviewLease } from '../preview-leases/release.js';

import {
  type EligibilityPolicy,
  type EligibleReason,
  eligibility,
  wantsWorkflowState,
} from './eligibility.js';

// How far past the deploy command's own ceiling a held lease with no
// containers is still taken for a deploy in flight (the build, then the
// containers starting). Past it, the attempt left nothing and the lease goes.
export const LEASE_ATTEMPT_MARGIN_MS = 10 * 60 * 1000;
export const LEASE_ATTEMPT_DEADLINE_MS = MAX_DEPLOY_TIMEOUT_MS + LEASE_ATTEMPT_MARGIN_MS;

export const REAPER_MODES = ['delete', 'report-only'] as const;
export type ReaperMode = (typeof REAPER_MODES)[number];

// The live settings (`settings/workflow.ts`), read at the start of every pass.
export interface ReaperSettings {
  readonly mode: ReaperMode;
  // The grace of a failed CR's leftovers, and of a cancelled CR's.
  readonly failedGraceDays: number;
  readonly reconcileForceKilled: boolean;
}

export interface ReaperFiles {
  exists(p: string): Promise<boolean>;
  // The file's text; null when it cannot be read.
  readText(p: string): Promise<string | null>;
}

export type ReaperGit = Pick<
  IGitService,
  | 'resolveWorktreePath'
  | 'resolveDevWorktreePath'
  | 'worktreeLockOwner'
  | 'worktreeLocalWork'
  | 'listDevWorktrees'
  | 'devWorktreeUnpushed'
  | 'removeDevWorktree'
  | 'removeWorktree'
>;

export interface LeftoverReaperDeps {
  readonly documents: { capture(changeRequestId: string): Promise<void> };
  // This stack's compose project (`env.ROGO_STACK`). `unknown` never runs.
  readonly stack: string;
  // Between two passes; 0 or less never starts the timer.
  readonly intervalMs: number;
  readonly settings: () => Promise<ReaperSettings>;
  readonly reader: CrCleanupReader;
  readonly docker: CrDockerObjects;
  readonly git: ReaperGit;
  readonly previewDeployer: Pick<IPreviewDeployer, 'stop'>;
  // The preview leases and the engine that wakes their waiters. Absent: the
  // reaper never reads or releases a lease.
  readonly leases?: ReaperLeases;
  // Managed verification owns its claims and removes them LAST, after its run resources.
  // The generic CR sweep must never give a verification port block back prematurely.
  readonly verificationLeases?: Pick<IVerificationRunLease, 'reconcile'>;
  readonly files: ReaperFiles;
  readonly now: () => Date;
  readonly logger: Pick<Logger, 'info' | 'warn'>;
}

export interface ReaperLeases {
  readonly store: Pick<IPreviewLeaseStore, 'holders' | 'waiters' | 'release'>;
  readonly deliverInput?: ReleasePreviewLeaseDeps['deliverInput'];
}

export type ReaperTarget = 'preview' | CrDockerKind | 'worktree' | 'dev_worktree' | 'preview_lease';

export interface ReaperAction {
  readonly crId: string;
  readonly target: ReaperTarget;
  // The object's id, the worktree's path, the developer's account name, or a
  // lease's state (`held` / `waiting`).
  readonly ref: string;
  readonly outcome: 'removed' | 'would_remove' | 'kept' | 'failed';
  readonly reason?: string;
}

export interface ReaperPass {
  // Why nothing was looked at, when nothing was.
  readonly skipped: 'stopping' | 'no_docker' | 'unknown_stack' | null;
  readonly mode: ReaperMode | null;
  readonly eligible: readonly { readonly crId: string; readonly reason: EligibleReason }[];
  readonly actions: readonly ReaperAction[];
  // CR ids on this stack's labels that name no CR of this database: never touched.
  readonly unknownCrIds: readonly string[];
  // `stop()` ended the pass before it was done.
  readonly interrupted: boolean;
}

// Statuses whose rows may hold a leftover worktree: the completed one always,
// the failed and cancelled ones while their grace rule is on, the active ones
// while the reconcile is on.
function worktreeStatuses(settings: ReaperSettings): CrStatus[] {
  return [
    'completed',
    ...(settings.failedGraceDays > 0 ? (['failed', 'cancelled'] as const) : []),
    ...(settings.reconcileForceKilled ? CR_ACTIVE_STATUSES : []),
  ];
}

// Containers first (they hold the rest), then volumes and networks, then images.
const REMOVAL_ORDER: readonly CrDockerKind[] = ['container', 'volume', 'network', 'image'];

class PassInterrupted extends Error {
  constructor() {
    super('leftover reaper stopped mid-pass');
    this.name = 'PassInterrupted';
  }
}

export class LeftoverReaper {
  private running = false;
  private stopping = false;
  private inflight: Promise<void> = Promise.resolve();
  private timer: SweepHandle | undefined;
  // Logged once per change, not once per pass.
  private dockerMissing = false;

  constructor(private readonly deps: LeftoverReaperDeps) {}

  // A pass now, then one every `intervalMs`. Does nothing for the stack
  // `unknown` (a bare process cannot prove whose anything is) or a
  // non-positive interval.
  start(): void {
    const { stack, intervalMs, logger } = this.deps;
    if (stack === 'unknown' || intervalMs <= 0) {
      logger.info({ stack, intervalMs }, 'cr.reaper.disabled');
      return;
    }
    if (this.timer !== undefined || this.stopping) return;
    logger.info({ stack, intervalMs }, 'cr.reaper.started');
    this.timer = startSweep({
      name: 'leftover_reaper',
      intervalMs,
      initial: true,
      overlap: 'skip',
      shutdown: 'drain',
      work: () => this.performTick(),
    });
  }

  // One pass unless one is already running (then nothing: the running guard)
  // or the reaper is stopping. Never throws: a failed pass is logged and the
  // next tick tries again.
  tick(): void {
    if (this.timer !== undefined) {
      void this.timer.run();
      return;
    }
    void withSweep('leftover_reaper', () => this.performTick());
  }

  private performTick(): Promise<void> {
    if (this.running || this.stopping) return Promise.resolve();
    this.running = true;
    // Each pass in its own sweep frame (run-logging 0.3).
    this.inflight = this.runPass()
      .then((pass) => {
        this.report(pass);
      })
      .catch((error: unknown) => {
        noteSweepFailure();
        this.deps.logger.warn({ err: error }, 'cr.reaper.pass_failed');
      })
      .finally(() => {
        this.running = false;
      });
    return this.inflight;
  }

  // Resolves once the pass running now (if any) has ended.
  settled(): Promise<void> {
    return this.inflight;
  }

  // No new pass starts; a running one ends after the object it is on. Resolves
  // once it has — call it before the clients the pass uses close.
  async stop(): Promise<void> {
    this.stopping = true;
    this.timer?.stop();
    this.timer = undefined;
    await this.inflight;
  }

  async runPass(): Promise<ReaperPass> {
    const empty = { eligible: [], actions: [], unknownCrIds: [], interrupted: false };
    if (this.deps.stack === 'unknown') return { ...empty, skipped: 'unknown_stack', mode: null };
    if (this.stopping) return { ...empty, skipped: 'stopping', mode: null };
    const settings = await this.deps.settings();
    if (!(await this.dockerAnswers())) return { ...empty, skipped: 'no_docker', mode: null };

    const pass = new PassState(settings.mode);
    try {
      await this.reconcileVerification(settings.mode);
      const objects = await this.objectsByCr();
      const leases = await this.leasesByCr();
      const crs = await this.candidates(settings, [...objects.keys()], [...leases.keys()]);
      for (const crId of objects.keys()) if (!crs.has(crId)) pass.unknownCrIds.push(crId);
      const policy = {
        now: this.deps.now(),
        failedGraceDays: settings.failedGraceDays,
        reconcileForceKilled: settings.reconcileForceKilled,
      };
      for (const cr of [...crs.values()].toSorted((a, b) => a.id.localeCompare(b.id))) {
        this.checkStopping();
        // Each CR in its own frame (run-logging 0.3).
        await withRunContext({ changeRequestId: cr.id }, () =>
          this.reapIfEligible(cr, policy, objects.get(cr.id) ?? [], leases, pass),
        );
      }
      for (const lease of leases.values()) {
        this.checkStopping();
        await this.reconcileLease(lease, crs.get(lease.changeRequestId), policy.now, pass);
      }
    } catch (error) {
      if (!(error instanceof PassInterrupted)) throw error;
      pass.interrupted = true;
    }
    return pass.result();
  }

  // One CR: its eligibility, then its cleanup. A failure is this CR's alone;
  // only a stop ends the pass.
  private async reapIfEligible(
    cr: CleanupCr,
    policy: EligibilityPolicy,
    objects: CrDockerObject[],
    leases: Map<string, PreviewLease>,
    pass: PassState,
  ): Promise<void> {
    const workflow = wantsWorkflowState(cr, policy) ? await this.workflowOf(cr.id) : null;
    const verdict = eligibility(cr, policy, workflow);
    if (!verdict.eligible) {
      // Kept, and why: every pass, so debug.
      getLogger().debug(
        { status: cr.status, workflow, reason: verdict.reason },
        'cr.reaper.not_eligible',
      );
      return;
    }
    this.deps.logger.info(
      { changeRequestId: cr.id, status: cr.status, workflow, reason: verdict.reason },
      'cr.reaper.eligible',
    );
    pass.eligible.push({ crId: cr.id, reason: verdict.reason });
    try {
      await this.cleanCr(cr, objects, pass);
      const lease = leases.get(cr.id);
      if (lease !== undefined) {
        // Settled here, one way or the other: the reconcile leaves it alone.
        leases.delete(cr.id);
        await this.releaseOnceGone(cr, lease, pass);
      }
    } catch (error) {
      if (error instanceof PassInterrupted) throw error;
      this.deps.logger.warn({ changeRequestId: cr.id, err: error }, 'cr.reaper.cr_failed');
    }
  }

  private checkStopping(): void {
    if (this.stopping) throw new PassInterrupted();
  }

  private async dockerAnswers(): Promise<boolean> {
    let failure: unknown;
    const available = await this.deps.docker.available().catch((error: unknown) => {
      failure = error;
      return false;
    });
    // Said on the flip only, with the error that made it, when one did.
    if (available === this.dockerMissing) {
      this.dockerMissing = !available;
      this.deps.logger.info(
        { stack: this.deps.stack, ...(failure !== undefined && { err: failure }) },
        available ? 'cr.reaper.docker.back' : 'cr.reaper.skipped.no_docker',
      );
    }
    return available;
  }

  // This stack's labelled objects, by the CR id they name. An object without a
  // CR id, or whose stack label is not this stack's, is left out — never
  // touched. One kind Docker cannot list is logged; the others still go.
  private async objectsByCr(): Promise<Map<string, CrDockerObject[]>> {
    const { stack, docker, logger } = this.deps;
    const byCr = new Map<string, CrDockerObject[]>();
    for (const kind of CR_DOCKER_KINDS) {
      let listed: CrDockerObject[];
      try {
        listed = await docker.list(kind, { 'rogo.stack': stack });
      } catch (error) {
        logger.warn({ kind, err: error }, 'cr.reaper.docker.list_failed');
        continue;
      }
      for (const object of listed) {
        // A malformed managed claim is still its adapter's to inspect and retain.
        if (
          object.labels['rogo.verify-run'] !== undefined ||
          object.labels['rogo.verify-lease'] !== undefined
        )
          continue;
        const owner = labelledOwner(object);
        if (owner.stack !== stack) continue;
        const crId = owner.crId;
        if (crId === undefined || crId === '') continue;
        const list = byCr.get(crId) ?? [];
        list.push(object);
        byCr.set(crId, list);
      }
    }
    return byCr;
  }

  private async reconcileVerification(mode: ReaperMode): Promise<void> {
    if (mode !== 'delete' || this.deps.verificationLeases === undefined) return;
    try {
      await this.deps.verificationLeases.reconcile();
    } catch (error) {
      this.deps.logger.warn({ err: error }, 'cr.reaper.verification_reconcile_failed');
    }
  }

  // Every preview lease of this environment, held or waiting, by CR id. Empty
  // without a lease store; a store that cannot be read is logged, and this
  // pass leaves every lease alone.
  private async leasesByCr(): Promise<Map<string, PreviewLease>> {
    const leases = this.deps.leases;
    const byCr = new Map<string, PreviewLease>();
    if (leases === undefined) return byCr;
    try {
      const [holders, waiters] = await Promise.all([
        leases.store.holders(),
        leases.store.waiters(),
      ]);
      for (const lease of [...holders, ...waiters]) byCr.set(lease.changeRequestId, lease);
    } catch (error) {
      this.deps.logger.warn({ err: error }, 'cr.reaper.lease.read_failed');
      byCr.clear();
    }
    return byCr;
  }

  // The rows the labels name, the rows holding a preview lease (one whose
  // worktree and objects are already gone still has a lease to give back),
  // and the rows with a worktree recorded.
  private async candidates(
    settings: ReaperSettings,
    labelledIds: readonly string[],
    leaseIds: readonly string[],
  ): Promise<Map<string, CleanupCr>> {
    const { reader } = this.deps;
    const named = [...new Set([...labelledIds, ...leaseIds])];
    const rows = [
      ...(named.length > 0 ? await reader.byIds(named) : []),
      ...(await reader.withWorktreeByStatus(worktreeStatuses(settings))),
    ];
    return new Map(rows.map((cr) => [cr.id, cr]));
  }

  private async workflowOf(crId: string): Promise<CrWorkflowState> {
    return this.deps.reader.workflowState(crId).catch((error: unknown) => {
      this.deps.logger.warn({ changeRequestId: crId, err: error }, 'cr.reaper.workflow_unread');
      return 'unknown' as const;
    });
  }

  private async cleanCr(cr: CleanupCr, objects: CrDockerObject[], pass: PassState): Promise<void> {
    const worktree = await this.ownedWorktree(cr, pass);
    if (worktree !== null) await this.stopPreview(cr, worktree, pass);
    for (const kind of REMOVAL_ORDER) {
      for (const object of objects.filter((o) => o.kind === kind)) {
        this.checkStopping();
        await this.removeObject(cr, object, pass);
      }
    }
    await this.removeDevWorktrees(cr, pass);
    if (worktree !== null) await this.removeOwnWorktree(cr, worktree, pass);
  }

  // 3.2: an eligible CR's lease, once nothing labelled for it is left. Every
  // kind is re-listed by the CR's exact labels after the removals; only when
  // each listing answered and came back empty is the preview gone. Report-only
  // removed nothing, so it only says it would.
  private async releaseOnceGone(
    cr: CleanupCr,
    lease: PreviewLease,
    pass: PassState,
  ): Promise<void> {
    this.checkStopping();
    const action = { crId: cr.id, target: 'preview_lease' as const, ref: lease.state };
    if (pass.mode === 'report-only') {
      pass.act(this.deps.logger, { ...action, outcome: 'would_remove', reason: 'cr_reaped' });
      return;
    }
    const left = await this.labelledLeft(cr.id, CR_DOCKER_KINDS);
    if (left !== 0) {
      pass.act(this.deps.logger, {
        ...action,
        outcome: 'kept',
        reason: left === 'unlisted' ? 'docker_unlisted' : `objects_left: ${String(left)}`,
      });
      return;
    }
    await this.release(lease, { ...action, reason: 'preview_gone' }, pass);
  }

  // 3.3: a lease the per-CR cleanup did not settle. Released only when it is
  // provably stale (see the header); every other lease is left as it is,
  // silently — a running preview's lease is the normal case.
  private async reconcileLease(
    lease: PreviewLease,
    cr: CleanupCr | undefined,
    now: Date,
    pass: PassState,
  ): Promise<void> {
    // No row: the CR is gone, and the cascade took its lease with it.
    if (cr === undefined) return;
    const action = { crId: cr.id, target: 'preview_lease' as const, ref: lease.state };
    try {
      if (lease.state === 'waiting') {
        if (CR_ACTIVE_STATUSES.has(cr.status) && mayWaitForPreview(cr.status)) return;
        await this.releaseOrReport(
          { ...action, reason: `stale_waiter: ${cr.status}` },
          lease,
          pass,
        );
        return;
      }
      if (!CR_ACTIVE_STATUSES.has(cr.status)) return;
      const started = lease.attemptStartedAt;
      if (started === null) return;
      if (now.getTime() - started.getTime() <= LEASE_ATTEMPT_DEADLINE_MS) return;
      const left = await this.labelledLeft(cr.id, ['container']);
      if (left === 'unlisted') {
        pass.act(this.deps.logger, { ...action, outcome: 'kept', reason: 'docker_unlisted' });
        return;
      }
      if (left !== 0) return;
      await this.releaseOrReport(
        { ...action, reason: 'no_containers_past_attempt_deadline' },
        lease,
        pass,
      );
    } catch (error) {
      if (error instanceof PassInterrupted) throw error;
      pass.act(this.deps.logger, { ...action, outcome: 'failed', reason: errorMessage(error) });
    }
  }

  // How many objects of `kinds` still carry this stack's and this CR's exact
  // labels; `unlisted` when Docker could not answer for one of them.
  private async labelledLeft(
    crId: string,
    kinds: readonly CrDockerKind[],
  ): Promise<number | 'unlisted'> {
    const { stack, docker, logger } = this.deps;
    let left = 0;
    for (const kind of kinds) {
      try {
        const listed = await docker.list(kind, {
          [ROGO_STACK_LABEL]: stack,
          [ROGO_CR_ID_LABEL]: crId,
        });
        left += listed.length;
      } catch (error) {
        logger.warn({ changeRequestId: crId, kind, err: error }, 'cr.reaper.docker.list_failed');
        return 'unlisted';
      }
    }
    return left;
  }

  private async releaseOrReport(
    action: Omit<ReaperAction, 'outcome'>,
    lease: PreviewLease,
    pass: PassState,
  ): Promise<void> {
    if (pass.mode === 'report-only') {
      pass.act(this.deps.logger, { ...action, outcome: 'would_remove' });
      return;
    }
    await this.release(lease, action, pass);
  }

  private async release(
    lease: PreviewLease,
    action: Omit<ReaperAction, 'outcome'>,
    pass: PassState,
  ): Promise<void> {
    const leases = this.deps.leases;
    if (leases === undefined) return;
    const { logger } = this.deps;
    try {
      await releasePreviewLease(
        {
          previewLeases: leases.store,
          ...(leases.deliverInput === undefined ? {} : { deliverInput: leases.deliverInput }),
          onSignalError: (workflowId, error) => {
            logger.warn(
              { changeRequestId: lease.changeRequestId, workflowId, err: error },
              'cr.reaper.lease.signal_failed',
            );
          },
        },
        lease.changeRequestId,
      );
      pass.act(logger, { ...action, outcome: 'removed' });
    } catch (error) {
      pass.act(logger, { ...action, outcome: 'failed', reason: errorMessage(error) });
    }
  }

  // The CR's worktree when this stack provably owns it; null otherwise (with
  // the reason recorded when there is a tree that is kept).
  private async ownedWorktree(cr: CleanupCr, pass: PassState): Promise<string | null> {
    const recorded = cr.worktreePath;
    if (recorded === null) return null;
    const { git, files } = this.deps;
    const kept = (reason: string): null => {
      pass.act(this.deps.logger, {
        crId: cr.id,
        target: 'worktree',
        ref: recorded,
        outcome: 'kept',
        reason,
      });
      return null;
    };
    try {
      if (!(await files.exists(recorded))) return null;
      // The row's path must be the one the git service removes for this CR.
      if ((await git.resolveWorktreePath(cr.repositoryId, cr.id)) !== recorded) {
        return kept('path_mismatch');
      }
      const owner = await git.worktreeLockOwner(recorded);
      if (owner !== worktreeOwnerReason(this.deps.stack, cr.id)) return kept('not_owned');
      return recorded;
    } catch (error) {
      return kept(`unreadable: ${errorMessage(error)}`);
    }
  }

  // The repo's `stop`, when its `deploy.yaml` in the owned worktree names one.
  // A failed stop is recorded; the labelled objects still go after it.
  private async stopPreview(cr: CleanupCr, worktree: string, pass: PassState): Promise<void> {
    const raw = await this.deps.files.readText(path.join(worktree, DEPLOY_FILE));
    const file = parseDeployFile(raw);
    if (file.kind !== 'ok' || file.settings.stop === undefined) return;
    if (cr.featureBranchName === null) return;
    const action = { crId: cr.id, target: 'preview' as const, ref: worktree };
    if (pass.mode === 'report-only') {
      pass.act(this.deps.logger, { ...action, outcome: 'would_remove' });
      return;
    }
    try {
      const result = await this.deps.previewDeployer.stop(
        worktree,
        previewOptionsOf(file.settings, file.settings.stop, {
          crNumber: cr.crNumber,
          crSlug: cr.slug,
          branch: cr.featureBranchName,
          repoName: cr.repoName,
        }),
      );
      pass.act(
        this.deps.logger,
        result.exitCode === 0
          ? { ...action, outcome: 'removed' }
          : {
              ...action,
              outcome: 'failed',
              reason: `exit ${String(result.exitCode)}: ${result.outputTail}`,
            },
      );
    } catch (error) {
      pass.act(this.deps.logger, { ...action, outcome: 'failed', reason: errorMessage(error) });
    }
  }

  private async removeObject(
    cr: CleanupCr,
    object: CrDockerObject,
    pass: PassState,
  ): Promise<void> {
    const action = { crId: cr.id, target: object.kind, ref: object.id };
    // Proved again at the object itself, whatever listed it.
    const owner = labelledOwner(object);
    if (owner.stack !== this.deps.stack || owner.crId !== cr.id) {
      pass.act(this.deps.logger, { ...action, outcome: 'kept', reason: 'not_owned' });
      return;
    }
    if (pass.mode === 'report-only') {
      pass.act(this.deps.logger, { ...action, outcome: 'would_remove', reason: object.name });
      return;
    }
    try {
      await this.deps.docker.remove(object);
      pass.act(this.deps.logger, { ...action, outcome: 'removed', reason: object.name });
    } catch (error) {
      pass.act(this.deps.logger, { ...action, outcome: 'failed', reason: errorMessage(error) });
    }
  }

  // Developers' worktrees of the CR: each only when locked for this stack and
  // CR, holding no local work, and with nothing unpushed to the CR branch.
  private async removeDevWorktrees(cr: CleanupCr, pass: PassState): Promise<void> {
    const branch = cr.featureBranchName;
    if (branch === null) return;
    const { git, logger } = this.deps;
    let users: string[];
    try {
      users = await git.listDevWorktrees(cr.repositoryId, cr.id);
    } catch (error) {
      logger.warn({ changeRequestId: cr.id, err: error }, 'cr.reaper.dev_worktree.list_failed');
      return;
    }
    for (const devUser of users) {
      this.checkStopping();
      const action = { crId: cr.id, target: 'dev_worktree' as const, ref: devUser };
      try {
        const devPath = await git.resolveDevWorktreePath(cr.repositoryId, cr.id, devUser);
        const owner = await git.worktreeLockOwner(devPath);
        if (owner !== worktreeOwnerReason(this.deps.stack, cr.id)) {
          pass.act(logger, { ...action, outcome: 'kept', reason: 'not_owned' });
          continue;
        }
        const work = await git.worktreeLocalWork(devPath);
        const unpushed = await git.devWorktreeUnpushed(cr.repositoryId, cr.id, branch, devUser);
        if (!holdsNoLocalWork(work) || unpushed !== 0) {
          pass.act(logger, { ...action, outcome: 'kept', reason: localWorkReason(work, unpushed) });
          continue;
        }
        if (pass.mode === 'report-only') {
          pass.act(logger, { ...action, outcome: 'would_remove' });
          continue;
        }
        await git.removeDevWorktree(cr.repositoryId, cr.id, devUser);
        pass.act(logger, { ...action, outcome: 'removed' });
      } catch (error) {
        pass.act(logger, { ...action, outcome: 'failed', reason: errorMessage(error) });
      }
    }
  }

  private async removeOwnWorktree(cr: CleanupCr, worktree: string, pass: PassState): Promise<void> {
    this.checkStopping();
    const { git, logger } = this.deps;
    const action = { crId: cr.id, target: 'worktree' as const, ref: worktree };
    try {
      const work = await git.worktreeLocalWork(worktree);
      if (!holdsNoLocalWork(work)) {
        pass.act(logger, { ...action, outcome: 'kept', reason: localWorkReason(work, 0) });
        return;
      }
      if (pass.mode === 'report-only') {
        pass.act(logger, { ...action, outcome: 'would_remove' });
        return;
      }
      await this.deps.documents.capture(cr.id);
      await git.removeWorktree(cr.repositoryId, cr.id, cr.featureBranchName);
      pass.act(logger, { ...action, outcome: 'removed' });
    } catch (error) {
      pass.act(logger, { ...action, outcome: 'failed', reason: errorMessage(error) });
    }
  }

  private report(pass: ReaperPass): void {
    if (pass.skipped !== null) return;
    const count = (outcome: ReaperAction['outcome']): number =>
      pass.actions.filter((a) => a.outcome === outcome).length;
    this.deps.logger.info(
      {
        stack: this.deps.stack,
        mode: pass.mode,
        eligible: pass.eligible.length,
        removed: count('removed'),
        wouldRemove: count('would_remove'),
        kept: count('kept'),
        failed: count('failed'),
        unknownCrIds: pass.unknownCrIds.length,
        interrupted: pass.interrupted,
      },
      'cr.reaper.pass',
    );
  }
}

// What one pass did, built up as it goes.
class PassState {
  readonly eligible: { crId: string; reason: EligibleReason }[] = [];
  readonly actions: ReaperAction[] = [];
  readonly unknownCrIds: string[] = [];
  interrupted = false;

  constructor(readonly mode: ReaperMode) {}

  act(logger: Pick<Logger, 'info' | 'warn'>, action: ReaperAction): void {
    this.actions.push(action);
    const fields = {
      changeRequestId: action.crId,
      target: action.target,
      ref: action.ref,
      reason: action.reason,
    };
    if (action.outcome === 'failed') logger.warn(fields, 'cr.reaper.failed');
    else logger.info(fields, `cr.reaper.${action.outcome}`);
  }

  result(): ReaperPass {
    return {
      skipped: null,
      mode: this.mode,
      eligible: this.eligible,
      actions: this.actions,
      unknownCrIds: this.unknownCrIds,
      interrupted: this.interrupted,
    };
  }
}

function localWorkReason(work: WorktreeLocalWork, unpushed: number | null): string {
  if (work.state === 'missing') return 'local_work: tree missing';
  if (work.state === 'unreadable') return `local_work: unreadable (${work.reason})`;
  const devUnpushed = unpushed === null ? 'unknown' : String(unpushed);
  return (
    `local_work: ${String(work.staged)} staged, ${String(work.unstaged)} unstaged, ` +
    `${String(work.untracked)} untracked, ${String(work.unpushed)} unpushed` +
    (unpushed === 0 ? '' : `; ${devUnpushed} unpushed to the CR branch`)
  );
}
