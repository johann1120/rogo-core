// The I/O a headless run's completion checks may do (headless-completion-checks
// 7a): the target repo's own verification, run in the run's worktree exactly as
// `local_verification` runs it — the repository's `settings.verification`
// overrides and the repo's own env file — with each command bounded by the check's
// time limit; one operator-allowlisted script a document's check names
// (`settings.verification.scripts`, in-session-doer-validation 3.2), run the same
// way under a reviewer's write guard; the worktree's files, read as the submit
// gate reads them (every one asked for, in batches under the per-call cap), and
// its listing. Nothing runs until a check asks. (The independent obligation judge it once offered
// is retired, verified-review-cycle 11.4.)
//
// Too little of the attempt left to execute throws as unavailable. An executed install or
// check keeps its environmental, timeout and mixed facts in the returned result: the shared
// verification policy interprets them without discarding the accepted work or its evidence.
//
// The reading claim verifier (verified-review-cycle 3.2) is always asked in the run's worktree —
// the subscription gate runs it in a look-only copy where its harness cannot hold a read-only run —
// with its budget and the step's cancellation; a panel member's workspace offers none and says so
// (`claimVerification: 'panel_member'`). And the claims' facts, resolved as the submit gate
// resolves them (`resolveClaimFacts`, `claim-facts.ts`).

import { randomUUID } from 'node:crypto';
import type { AgentContext } from '../../../../agent-execution/core/domain/agent.js';

import { compileAreaIndex } from '../../../../governance/core/code-map-driven-governance/area-map.js';
import { knownFactsEnginePorts } from '../../../../governance/core/known-facts/engine-port.js';
import {
  type ClaimVerifierItem,
  type ClaimVerifierKnownFact,
  getClaimVerifier,
} from '../../../../governance/core/ports/ClaimVerifier.port.js';
import { getLogger } from '../../../../logger.js';
import { getRepositoryService } from '../../../../organization/core/ports/RepositoryService.port.js';
import { defaultHeadlessRunCaps } from '../../../../platform/core/domain/settings/headless-limits.js';
import type { KnownFactText } from '../../../../shared/core/domain/citation/index.js';
import { commandKey } from '../../../../shared/core/domain/command-key.js';
import { getGitService } from '../../../../shared/core/ports/GitService.port.js';
import { boundBrowserReports } from '../../../core/domain/browser-verification.js';
import { reusedResultOf } from '../../../core/domain/check-fingerprint.js';
import {
  mandatoryScriptFor,
  nameEmptyQuickReuse,
  readVerifyOptions,
  resolveVerificationPolicy,
  verificationBudgetMs,
  verificationEnvironmentFailure,
  verificationLimitsOf,
} from '../../../core/domain/verification-policy.js';
import { readVerificationScripts } from '../../../core/domain/verification-settings.js';
import {
  getVerificationRunner,
  type VerificationResult,
  type VerifyOptions,
} from '../../../core/ports/VerificationRunner.port.js';
import { resolveClaimFacts } from '../../../core/structured-contract/claim-facts.js';
import {
  type CompletionWorkspace,
  readWorktreeFiles,
  type ScriptRun,
  type WorktreeFileRead,
} from '../../../core/structured-contract/index.js';
import {
  createSubmitReader,
  listWorkFiles,
  MAX_CITED_FILES,
  MAX_CLAIM_FILES,
  type WorktreeReadLimits,
} from '../../../core/structured-contract/worktree-read.js';
import {
  type FingerprintTarget,
  keptRunFor,
  takeCheckFingerprint,
} from '../../../core/verification/check-fingerprint.js';
import { findRunChecks } from '../../../core/verification/check-runs.js';
import {
  changedFilesOfChangeRequest,
  gatherFailureEvidence,
} from '../../../core/verification/failure-evidence.js';
import { workTreePorts } from '../../../core/verification/work-tree-port.js';

export function completionWorkspaceFor(
  context: Pick<
    AgentContext,
    'repositoryId' | 'changeRequestId' | 'worktreePath' | 'deadlineAt' | 'signal'
  > &
    Partial<Pick<AgentContext, 'panel' | 'crDocsDir' | 'caps'>> &
    Partial<Pick<AgentContext, 'correlationId' | 'activityRecordId'>>,
): CompletionWorkspace {
  // The least of the attempt that must remain for a verification to start: the run's frozen
  // setting (`review-and-ship.verification.attemptReserveMs`).
  const reserveMs =
    context.caps?.verificationReserveMs ?? defaultHeadlessRunCaps().verificationReserveMs;
  const { crDocsDir } = context;
  const tooLate = (reserveMs: number): boolean =>
    context.deadlineAt !== undefined && context.deadlineAt - Date.now() < reserveMs;
  const verifyClaims: CompletionWorkspace['verifyClaims'] = async (request) => {
    // Cancelled with the step.
    const signals = [request.signal, context.signal].filter(
      (signal): signal is AbortSignal => signal !== undefined,
    );
    const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
    const git = getGitService();
    const knownFacts = await knownFactsForVerifier(context, request.items);
    return await getClaimVerifier().verify({
      items: request.items,
      // The run's accepted known facts on the claims' areas (verified-review-cycle 10.2): every
      // caller of the verifier — the claim check, a challenge, a panel's disagreed claims — asks
      // through here, so all are asked with the same facts.
      ...(knownFacts.length > 0 && { knownFacts }),
      budget: request.budget,
      // A copy of the worktree for a harness that cannot hold a read-only run; the subscription
      // gate opens it only for such a link, and reads and removes it before it answers.
      workspace: {
        cwd: context.worktreePath,
        lookOnlyCopy: {
          open: () =>
            git.openLookOnlyCopy(context.repositoryId, context.changeRequestId, randomUUID()),
          changes: (copy) => git.lookOnlyCopyChanges(copy),
          remove: (copy) => git.removeLookOnlyCopy(copy),
        },
      },
      scope: { repositoryId: context.repositoryId, changeRequestId: context.changeRequestId },
      ...(signal !== undefined && { signal }),
      ...(context.correlationId !== undefined && { correlationId: context.correlationId }),
    });
  };
  // The claims' facts as the submit gate resolves them: through a submit reader of the worktree
  // under the claims' own cap, with its code map.
  const claimFacts: NonNullable<CompletionWorkspace['resolveClaimFacts']> = async (claims) =>
    await resolveClaimFacts(claims, {
      // The run's accepted known facts, as the gate was handed them (verified-review-cycle 10.2).
      ...(await knownFactsOfCompletion(context)),
      reader: createSubmitReader(context.worktreePath).budget(MAX_CLAIM_FILES),
      areaIndex: () =>
        compileAreaIndex(context.worktreePath).catch((error: unknown) => {
          // The area claims are not checked (`fact_unknown`).
          getLogger().warn({ err: error }, 'claim_verifier.code_map_unread');
          return null;
        }),
    });
  // The quick checks: the repository's verification less its required scripts, which run on a
  // managed lease in `local_verification` only — and the worktree they run in, for a fingerprint.
  const quickChecks = async (): Promise<{ target: FingerprintTarget; options: VerifyOptions }> => {
    const repo = await getRepositoryService().findById(context.repositoryId);
    const settings = repo?.settings ?? {};
    const policy = resolveVerificationPolicy(settings, 'completion', {
      ...(context.caps !== undefined && { caps: context.caps }),
    });
    if (policy.error !== undefined) throw new Error(policy.error);
    return {
      target: {
        worktreePath: context.worktreePath,
        changeRequestId: context.changeRequestId,
        ...(context.crDocsDir !== undefined && { crDocsDir: context.crDocsDir }),
        settings,
      },
      options: policy.options,
    };
  };
  // The repository checks' budget for a per-command bound (early-lint 1.4): the commands a run
  // would execute and the install, each at its own limit, and a margin — prepared once, read by the
  // verifier's bound (`verificationBudget`) and by the start check in `verification`. Null when the
  // runner cannot tell its commands (no fingerprint inputs).
  let prepared: { timeoutMs: number; budget: Promise<number | null> } | undefined;
  const budgetFor = (timeoutMs: number): Promise<number | null> => {
    if (prepared?.timeoutMs === timeoutMs) return prepared.budget;
    const budget = (async (): Promise<number | null> => {
      const { target } = await quickChecks();
      const configured = resolveVerificationPolicy(target.settings, 'completion', {
        completionTimeoutMs: timeoutMs,
        ...(context.caps !== undefined && { caps: context.caps }),
      });
      const runner = getVerificationRunner();
      if (configured.error !== undefined || runner.fingerprintInputs === undefined) return null;
      const inputs = await runner.fingerprintInputs(context.worktreePath, {
        ...configured.options,
        changeRequestId: context.changeRequestId,
      });
      if (inputs === null) return null;
      return verificationBudgetMs(
        inputs.quickCommands,
        inputs.install,
        configured.options.limits ?? verificationLimitsOf(context.caps, timeoutMs),
      );
    })();
    prepared = { timeoutMs, budget };
    return budget;
  };
  return {
    verificationBudget: budgetFor,
    // A run kept on this very tree is its result, and nothing runs (developer-loop-speed-and-
    // judge-convergence 2.3); a run whose every quick command passed is kept (2.2). It waits for a
    // check the run's own `run_check` has running, holds the tree while it runs, and is kept with
    // the run's checks for `check_results` (model-step-tools 6.2, 6.3).
    async verification(timeoutMs, checkSignal) {
      return await heldByRogo(
        'the submit’s completion check',
        'completion',
        true,
        () => completionVerification(timeoutMs, checkSignal),
        joinedSignal(context.signal, checkSignal),
      );
    },
    async checksReused() {
      const { target, options } = await quickChecks();
      const fingerprint = await takeCheckFingerprint(target, options);
      return (await keptRunFor(context.changeRequestId, fingerprint)) !== null;
    },
    // A document's allowlisted script (in-session-doer-validation 3.2): the command the
    // repository's settings name for the key, never one read from the repo. Run guarded
    // (`undoWrites`, as a reviewer's `run_check`): what it writes is put back, so the work stays
    // the doer's. Installs as the script says, else as `local_verification` would. It waits for,
    // and holds the tree from, the run's own checks (model-step-tools 6.2).
    async runScript(key) {
      const checks = findRunChecksOf();
      if (checks === undefined) return await documentScript(key);
      return await checks.exclusive(
        `the document check ${key}`,
        () => documentScript(key),
        context.signal,
      );
    },
    readFiles: (relPaths, limits) => readInBatches(context.worktreePath, relPaths, limits),
    listWorkFiles: () => listWorkFiles(context.worktreePath),
    resolveClaimFacts: claimFacts,
    ...(crDocsDir !== undefined && {
      workTree: () => workTreePorts().workTree.treeOf(context.worktreePath, crDocsDir),
    }),
    ...(context.panel?.role === 'member'
      ? { claimVerification: 'panel_member' as const }
      : { verifyClaims }),
  };

  // The run's own checks (`check-runs.ts`), while it runs; none outside a run of a record.
  function findRunChecksOf(): ReturnType<typeof findRunChecks> {
    return context.activityRecordId === undefined
      ? undefined
      : findRunChecks(context.activityRecordId);
  }

  // Rogo's own check of the tree, held against the run's checks and kept with them.
  async function heldByRogo(
    label: string,
    source: 'completion' | 'document',
    full: boolean,
    work: () => Promise<VerificationResult>,
    signal: AbortSignal | undefined,
  ): Promise<VerificationResult> {
    const checks = findRunChecksOf();
    if (checks === undefined) return await work();
    return await checks.exclusive(
      label,
      async () => {
        const startedAt = Date.now();
        const result = await work();
        checks.record({ label, source, full }, result, startedAt);
        return result;
      },
      signal,
    );
  }

  async function completionVerification(
    timeoutMs: number,
    checkSignal: AbortSignal | undefined,
  ): Promise<VerificationResult> {
    const { target, options } = await quickChecks();
    const before = await takeCheckFingerprint(target, options);
    const kept = await keptRunFor(context.changeRequestId, before);
    if (kept !== null)
      return nameEmptyQuickReuse(
        {
          ...reusedResultOf(kept),
          inputFingerprint: kept.key,
          ...(before?.parts === undefined ? {} : { inputFingerprintParts: before.parts }),
        },
        before === null
          ? null
          : {
              key: before.key,
              quickCommands: before.quickCommands,
              managedCommands: options.excludeCommands ?? [],
            },
      );
    // The start check holds the run's fixed reserve only, never the commands' worst-case budget: an
    // estimate refused runs that take minutes (prod CR-3's base). The budget bounds the run instead.
    prepared = undefined;
    if (tooLate(reserveMs)) {
      throw new Error('too little of the attempt left to run the repository checks');
    }
    const configured = resolveVerificationPolicy(target.settings, 'completion', {
      completionTimeoutMs: timeoutMs,
      ...(context.caps !== undefined && { caps: context.caps }),
    });
    if (configured.error !== undefined) throw new Error(configured.error);
    const startedAt = Date.now();
    const signal = joinedSignal(context.signal, checkSignal);
    const result = await getVerificationRunner().verify(context.worktreePath, {
      ...configured.options,
      changeRequestId: context.changeRequestId,
      ...(signal !== undefined && { signal }),
    });
    // A run its bound or the step stopped is no pass to keep.
    if (signal?.aborted === true) throw signal.reason;
    const evidenced = await gatherFailureEvidence({
      startedAt,
      result,
      runner: getVerificationRunner(),
      worktreePath: context.worktreePath,
      options: {
        ...configured.options,
        changeRequestId: context.changeRequestId,
        ...(signal !== undefined && { signal }),
      },
      before,
      fingerprint: async () => {
        const current = await quickChecks();
        return takeCheckFingerprint(current.target, current.options);
      },
      changedFiles: () => changedFilesOfChangeRequest(context.changeRequestId),
      want: {},
    });
    signal?.throwIfAborted();
    return {
      ...evidenced,
      ...(before !== null && { inputFingerprint: before.key }),
      ...(before?.parts === undefined ? {} : { inputFingerprintParts: before.parts }),
    };
  }

  async function documentScript(key: string): Promise<ScriptRun> {
    if (tooLate(reserveMs)) {
      throw new Error('too little of the attempt left to run a document check');
    }
    const repo = await getRepositoryService().findById(context.repositoryId);
    const settings = repo?.settings ?? {};
    const script = readVerificationScripts(settings).get(key);
    if (script === undefined) return { status: 'unknown_script' };
    // The script's own limit for its command and its install, else the command setting.
    const limits = verificationLimitsOf(context.caps, script.timeoutMs);
    const mandatory = mandatoryScriptFor(settings, key, script, limits);
    if (mandatory !== undefined && context.activityRecordId === undefined)
      throw new Error('mandatory document verification requires the owning activity record');
    const reserve =
      mandatory === undefined
        ? reserveMs
        : (mandatory.timeoutMs ?? limits.requiredScriptMs) + 60_000;
    if (tooLate(reserve)) throw new Error('too little of the attempt left to run a document check');
    const install = script.install ?? readVerifyOptions(settings).install;
    const result = await getVerificationRunner().verify(context.worktreePath, {
      commands: [script.command],
      ...(install !== undefined && { install }),
      limits,
      changeRequestId: context.changeRequestId,
      undoWrites: true,
      ...(context.signal !== undefined && { signal: context.signal }),
      ...(mandatory !== undefined &&
        context.activityRecordId !== undefined && {
          requiredScripts: [mandatory],
          runOwner: {
            repositoryId: context.repositoryId,
            changeRequestId: context.changeRequestId,
            activityRecordId: context.activityRecordId,
          },
        }),
    });
    const broken = verificationEnvironmentFailure(result.checks);
    if (broken !== null) throw new Error(broken);
    return scriptRunOf(result, script.command);
  }
}

// The step's cancellation and a check's own abort as one signal; either one stops the run.
function joinedSignal(...signals: (AbortSignal | undefined)[]): AbortSignal | undefined {
  const present = signals.filter((signal): signal is AbortSignal => signal !== undefined);
  return present.length > 1 ? AbortSignal.any(present) : present[0];
}

// The worktree's files as the submit gate reads them, every one of them: past the per-call file
// cap (`MAX_CITED_FILES`) the rest is read in further calls, so no path is left `over_file_cap`
// for the count alone (one-citation-reader-and-shared-helpers 4.3, D2e). A caller that names its
// own `maxFiles` — a document script's work revision, which a file past it leaves unstated — keeps
// it as the cap, in one call.
async function readInBatches(
  worktreeRoot: string,
  relPaths: readonly string[],
  limits: WorktreeReadLimits = {},
): Promise<WorktreeFileRead[]> {
  if (limits.maxFiles !== undefined) return await readWorktreeFiles(worktreeRoot, relPaths, limits);
  const unique = [...new Set(relPaths)];
  const reads: WorktreeFileRead[] = [];
  for (let start = 0; start < unique.length; start += MAX_CITED_FILES) {
    const batch = unique.slice(start, start + MAX_CITED_FILES);
    reads.push(...(await readWorktreeFiles(worktreeRoot, batch, limits)));
  }
  return reads;
}

// What one guarded run of a script's command says (`ScriptRun`): skipped (no package.json), not
// run (an install failed before it, or the runner refused it), or the command's own result.
function scriptRunOf(result: VerificationResult, command: string): ScriptRun {
  if (result.skipped !== undefined) return { status: 'skipped', reason: result.skipped };
  const ran = boundBrowserReports(result.checks).find(
    (check) => check.name === command || commandKey(check.command) === commandKey(command),
  );
  if (ran === undefined) {
    const install = result.checks.find((check) => check.name === 'install' && !check.ok);
    return {
      status: 'not_run',
      command,
      reason:
        install === undefined
          ? 'no result'
          : `the install before it failed (${install.command}, exit ${String(install.exitCode)})`,
    };
  }
  if (ran.notRun !== undefined) return { status: 'not_run', command, reason: ran.notRun };
  return {
    status: 'ran',
    command: ran.command,
    exitCode: ran.exitCode,
    ok: ran.ok,
    timedOut: ran.timedOut === true,
    output: ran.outputTail,
    ...(ran.browserReport === undefined ? {} : { browserReport: ran.browserReport }),
  };
}

// The accepted known facts a `doc_fact` claim on a facts document is checked against: none while
// no store is wired.
async function knownFactsOfCompletion(context: {
  changeRequestId: string;
  repositoryId: string;
  worktreePath: string;
}): Promise<{ knownFacts?: ReadonlyMap<string, readonly KnownFactText[]> }> {
  const port = knownFactsEnginePorts().knownFacts;
  if (port === undefined) return {};
  return {
    knownFacts: await port.forRun({
      changeRequestId: context.changeRequestId,
      repositoryId: context.repositoryId,
      worktreePath: context.worktreePath,
    }),
  };
}

// The accepted known facts on the areas the claims' subjects meet; none while no store is wired.
async function knownFactsForVerifier(
  context: { changeRequestId: string; repositoryId: string; worktreePath: string },
  items: readonly ClaimVerifierItem[],
): Promise<ClaimVerifierKnownFact[]> {
  const port = knownFactsEnginePorts().knownFacts;
  if (port === undefined) return [];
  return await port.forVerifier({
    changeRequestId: context.changeRequestId,
    repositoryId: context.repositoryId,
    worktreePath: context.worktreePath,
    items: items.map((item) => ({ claimId: item.claimId, subjectPath: item.subject.path })),
  });
}
