// A document's `check: allowlisted_script`, inside the doer's session (in-session-doer-validation
// 3.2, 3.3). A document may name one command the operator allowlisted for its repository
// (`settings.verification.scripts: { <key>: { command, timeoutMs?, install? } }`, Phase 0 Q5) as
// the check of its rule. The submit gate is pure and is awaited at submit and again at delivery,
// so the command never runs there; it runs here, at the end of a turn once every pure check has
// passed, like the repository's own checks (`RepoChecksPassCheck`):
//
//   - for each delivered document with such a check that the accepted payload answers `holds`,
//     the command runs in the run's worktree (`CompletionWorkspace.runScript`): the repository's
//     env file, its install rule — the script's own `install`, else the repository's
//     `verification.install`, else install when node_modules is missing and a lockfile is there,
//     as `local_verification` does — and the write guard of a reviewer's `run_check`, so what the
//     command writes is put back and the work stays the doer's;
//   - its result is kept on the run's validation record with the WORK REVISION it ran on
//     (`workRevisionOf`: the bytes of the files the payload writes, and the ones it removes), and
//     the same work is never run twice;
//   - a failure goes back into the live session as the next prompt, with the command's output,
//     bounded; the doer fixes the work and submits again;
//   - the submit gate reads the record (`documentScriptResultsAt`) and trusts a result only for
//     the revision the work has NOW: a failed one refuses the `holds`, a passed one stamps it
//     `checked`, and no result on this work — not run yet, run on other work — is not checked.
//
// Keyed on a capability, never on an activity type: a doer whose work is code
// (`answersObligations.codeExists`, the developer) takes it; at design and plan a document's
// check is not checked (Q4). A key that is not allowlisted, no package.json, an install that
// stopped the run, a timeout and execution that is unavailable are each `not_checked`, on the
// record, and logged — never a pass, never a denial and never told to the model. A run still
// going when the check's time is up is recorded `not_checked` (timeout) at that moment, and what
// it answers later is discarded.

import { errorMessage, normalizeRepoPath, tail } from '@rogo/api-schemas/primitives';
import { citableFileOf } from '../../../../governance/core/obligation-ledger/citable.js';
import type { DocumentScriptResult } from '../../../../governance/core/obligation-ledger/document-checks.js';
import {
  CHECK_OUTPUT_MAX_CHARS,
  outputTail,
} from '../../../../governance/core/obligation-ledger/document-checks.js';
import { getLogger } from '../../../../logger.js';
import { defaultHeadlessRunCaps } from '../../../../platform/core/domain/settings/headless-limits.js';
import { shortDigest } from '../../../../shared/core/domain/content-digest.js';
import { failureEvidence } from '../../../../shared/core/domain/failure-evidence.js';
import type { AnswersObligations } from '../obligations.js';
import {
  createValidationRecordStore,
  type DocumentCheckEntry,
  documentCheckOn,
  type ValidationRecordStore,
  withDocumentCheck,
} from '../validation-record.js';
import type { NotCheckedReason, WorktreeFileRead } from '../worktree-read.js';
import type {
  AsyncCompletionCheck,
  CompletionContext,
  CompletionFinding,
  CompletionWorkspace,
  ScriptRun,
} from './completion-check.js';
import {
  type CompletionLimitsContext,
  completionLimits,
  fixUpFollowUpBound,
} from './completion-check.js';

export const DOCUMENT_SCRIPTS_CHECK_ID = 'document-scripts';
// Every script of one turn end together: an install, then each document's command at its own
// limit (the runner's per-command default, 5 minutes, when the script names none).
export const DOCUMENT_SCRIPTS_TIMEOUT_MS = defaultHeadlessRunCaps().documentScriptsTimeoutMs;
// How many of the work's files its revision is read over. Past it — or a file past the per-file
// cap — the work cannot be stated, and a script's result binds nothing (not checked).
export const WORK_REVISION_MAX_FILES = 400;
// What the follow-up repeats of the failing outputs, all of them together.
const FOLLOW_UP_OUTPUT_MAX_CHARS = 2 * CHECK_OUTPUT_MAX_CHARS;

// A read whose file cannot be stated in the revision: the per-call or the per-file cap.
const UNSTATED: ReadonlySet<NotCheckedReason> = new Set(['over_file_cap', 'oversized']);

// The slice of a contract the check is keyed on.
export interface DocumentScriptCapable<TPayload, TGateCtx> {
  answersObligations?: AnswersObligations<TPayload, TGateCtx>;
}

// One delivered document the payload answers `holds` whose check is an allowlisted script.
export interface ScriptedDocument {
  documentId: string;
  script: string;
}

// Reads the work's files for its revision — `CompletionWorkspace.readFiles` in the session,
// `readWorktreeFiles` at the gate, each at WORK_REVISION_MAX_FILES.
export type WorkReader = (relPaths: readonly string[]) => Promise<WorktreeFileRead[]>;

/** The check for this contract, recording on the run's validation record; null when it takes none. */
export function documentScriptCheckOf<TPayload, TGateCtx>(
  contract: DocumentScriptCapable<TPayload, TGateCtx>,
  run: { validation?: ValidationRecordStore } = {},
): AsyncCompletionCheck<TPayload, TGateCtx> | null {
  const answering = contract.answersObligations;
  if (answering?.codeExists !== true) return null;
  return new DocumentScriptCheck(
    answering,
    run.validation ?? createValidationRecordStore({ activityRecordId: null, state: {} }),
  );
}

/**
 * The delivered documents whose check is an allowlisted script, of the rows the payload answers
 * `holds`, in profile order; `[]` without a profile. The contract's own adapters run here: one
 * that throws costs the check its documents, never the run its delivery.
 */
export function scriptedDocuments<TPayload, TGateCtx>(
  answering: AnswersObligations<TPayload, TGateCtx>,
  payload: TPayload,
  gateContext: TGateCtx,
): ScriptedDocument[] {
  try {
    const profile = answering.contextOf(gateContext).answers.profile;
    if (profile === null) return [];
    const held = new Set(
      answering
        .answersOf(payload)
        .filter((row) => row.status === 'holds')
        .map((row) => row.documentId),
    );
    return profile.entries.flatMap((entry) => {
      const script = entry.check?.runner === 'allowlisted_script' ? entry.check.script : undefined;
      return script === undefined || script.trim() === '' || !held.has(entry.id)
        ? []
        : [{ documentId: entry.id, script }];
    });
  } catch (error) {
    // No script of this submission is checked: the contract's own adapters threw.
    getLogger().warn({ err: error }, 'document_script.plan_failed');
    return [];
  }
}

/**
 * The work revision a script's result is bound to: a digest of what the payload makes the work —
 * each file it writes (its rendered content, else its bytes on disk) and each it removes. Null
 * when the work cannot be stated: a file past the read caps.
 */
export async function workRevisionOf<TPayload, TGateCtx>(
  answering: AnswersObligations<TPayload, TGateCtx>,
  payload: TPayload,
  gateContext: TGateCtx,
  read: WorkReader,
): Promise<string | null> {
  const written = (answering.citablePaths?.(payload, gateContext) ?? []).map((citable) =>
    citableFileOf(citable),
  );
  const removed = (answering.removedPaths?.(payload) ?? []).map(
    (relPath) => normalizeRepoPath(relPath) ?? relPath,
  );
  const fromDisk = [
    ...new Set(written.filter((file) => file.content === undefined).map((file) => file.path)),
  ];
  const reads = fromDisk.length === 0 ? [] : await read(fromDisk);
  if (reads.some((entry) => entry.notChecked !== undefined && UNSTATED.has(entry.notChecked))) {
    return null;
  }
  const parts = [
    ...written.flatMap((file) =>
      file.content === undefined ? [] : [`${file.path}\0${digestOf(file.content)}`],
    ),
    ...reads.map(
      (entry) => `${normalizeRepoPath(entry.path) ?? entry.path}\0${readStateOf(entry)}`,
    ),
    ...removed.map((relPath) => `${relPath}\0(removed)`),
  ].toSorted((a, b) => a.localeCompare(b));
  return digestOf(parts.join('\n'));
}

/**
 * What the submit gate is handed of the scripts (in-session-doer-validation 3.2): per document the
 * payload answers `holds` with a scripted check, the latest result recorded ON THE WORK AS IT IS
 * NOW — read off the run's validation record, bound by revision. A result on other work is no
 * result. Undefined: nothing to hand (a contract whose work is not code, no record, no document
 * with a script). Never throws: what fails hands nothing, and the check is not checked.
 */
export async function documentScriptResultsAt<TPayload, TGateCtx>(
  contract: DocumentScriptCapable<TPayload, TGateCtx>,
  payload: TPayload,
  gateContext: TGateCtx,
  read: WorkReader,
  recorded: readonly DocumentCheckEntry[],
): Promise<ReadonlyMap<string, DocumentScriptResult> | undefined> {
  const answering = contract.answersObligations;
  if (answering?.codeExists !== true || recorded.length === 0) return undefined;
  const due = scriptedDocuments(answering, payload, gateContext);
  if (due.length === 0) return undefined;
  try {
    const revision = await workRevisionOf(answering, payload, gateContext, read);
    if (revision === null) return new Map();
    return new Map(
      due.flatMap((document) => {
        const entry = documentCheckOn(recorded, document.documentId, document.script, revision);
        return entry === undefined ? [] : [[document.documentId, resultOf(entry)] as const];
      }),
    );
  } catch (error) {
    getLogger().warn({ err: error }, 'document_script.revision_unread');
    return undefined;
  }
}

class DocumentScriptCheck<TPayload, TGateCtx> implements AsyncCompletionCheck<TPayload, TGateCtx> {
  readonly id = DOCUMENT_SCRIPTS_CHECK_ID;
  readonly followUpBound = fixUpFollowUpBound;
  readonly timeoutMs = (ctx: CompletionLimitsContext): number =>
    completionLimits(ctx).documentScriptsTimeoutMs;

  constructor(
    private readonly answering: AnswersObligations<TPayload, TGateCtx>,
    private readonly store: ValidationRecordStore,
  ) {}

  async check(
    ctx: CompletionContext<TPayload, TGateCtx>,
    workspace: CompletionWorkspace,
    signal?: AbortSignal,
  ): Promise<CompletionFinding | null> {
    const payload = ctx.submitted;
    const runScript = workspace.runScript?.bind(workspace);
    const readFiles = workspace.readFiles?.bind(workspace);
    if (payload === undefined || runScript === undefined || readFiles === undefined) return null;
    const due = scriptedDocuments(this.answering, payload, ctx.gateContext);
    if (due.length === 0) return null;
    const revision = await workRevisionOf(this.answering, payload, ctx.gateContext, (relPaths) =>
      readFiles(relPaths, { maxFiles: WORK_REVISION_MAX_FILES }),
    );
    // Set by the abort, read after the awaits — an object, so the read is not narrowed away.
    const run = { timedOut: false, current: 0 };
    const onAbort = (): void => {
      run.timedOut = true;
      const at = new Date().toISOString();
      for (const document of due.slice(run.current)) {
        // The abort cannot await: a write that fails is logged, never an unhandled rejection.
        this.store
          .update((record) =>
            withDocumentCheck(record, {
              ...document,
              revision,
              outcome: 'not_checked',
              reason: 'timeout',
              at,
            }),
          )
          .catch((error: unknown) => {
            getLogger().warn(
              { documentId: document.documentId, script: document.script, err: error },
              'document_script.record_failed',
            );
          });
      }
      logNotChecked(ctx.activityType, due.slice(run.current), 'timeout');
    };
    if (signal?.aborted === true) {
      onAbort();
      return null;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const results: DocumentCheckEntry[] = [];
      for (const [index, document] of due.entries()) {
        run.current = index;
        const known =
          revision === null
            ? undefined
            : documentCheckOn(
                this.store.read().documentChecks ?? [],
                document.documentId,
                document.script,
                revision,
              );
        // The same work is never run twice; a run that could not check it is asked again.
        if (known !== undefined && known.outcome !== 'not_checked') {
          results.push(known);
          continue;
        }
        const entry = await this.runOne(ctx, runScript, document, revision, () => run.timedOut);
        // The check's time ran out while the command ran: recorded as a timeout, and this late
        // result discarded.
        if (entry === null) return null;
        results.push(entry);
      }
      const failed = results.filter((entry) => entry.outcome === 'failed');
      return failed.length === 0
        ? null
        : { checkId: this.id, message: scriptMessage(ctx.submitTool, failed) };
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }

  // One document's script, recorded whatever became of it — unless the check's time ran out
  // while it ran (`late`): the abort recorded it then, and this result is discarded (null).
  // Execution that is unavailable is recorded too, and rethrown, so the verifier reports the
  // check unavailable.
  private async runOne(
    ctx: CompletionContext<TPayload, TGateCtx>,
    runScript: (key: string) => Promise<ScriptRun>,
    document: ScriptedDocument,
    revision: string | null,
    late: () => boolean,
  ): Promise<DocumentCheckEntry | null> {
    let result: ScriptRun;
    const started = Date.now();
    try {
      result = await runScript(document.script);
    } catch (error) {
      if (late()) throw error;
      const reason = `unavailable: ${errorMessage(error)}`;
      await this.store.update((record) =>
        withDocumentCheck(record, {
          ...document,
          revision,
          outcome: 'not_checked',
          reason,
          at: new Date().toISOString(),
        }),
      );
      logNotChecked(ctx.activityType, [document], reason);
      throw error;
    }
    if (late()) return null;
    const entry = entryOf(document, revision, result, new Date().toISOString());
    logRan(entry, Date.now() - started);
    if (entry.outcome === 'not_checked') {
      logNotChecked(ctx.activityType, [document], entry.reason ?? 'not_checked');
    }
    await this.store.update((record) => withDocumentCheck(record, entry));
    return entry;
  }
}

// What one script run says, as the record keeps it.
function entryOf(
  document: ScriptedDocument,
  revision: string | null,
  result: ScriptRun,
  at: string,
): DocumentCheckEntry {
  const base = { ...document, revision, at };
  switch (result.status) {
    case 'unknown_script': {
      return {
        ...base,
        outcome: 'not_checked',
        reason: 'unknown_script: not a key of the repository’s settings.verification.scripts',
      };
    }
    case 'skipped': {
      return { ...base, outcome: 'not_checked', reason: `skipped: ${result.reason}` };
    }
    case 'not_run': {
      return {
        ...base,
        outcome: 'not_checked',
        reason: `not_run: ${result.reason}`,
        command: result.command,
      };
    }
    case 'ran': {
      const ran = {
        ...base,
        command: result.command,
        exitCode: result.exitCode,
        output: outputTail(result.output),
      };
      if (result.timedOut) return { ...ran, outcome: 'not_checked', reason: 'timeout' };
      return { ...ran, outcome: result.ok ? 'passed' : 'failed' };
    }
  }
}

// A recorded run as the gate's rule reads it.
function resultOf(entry: DocumentCheckEntry): DocumentScriptResult {
  return {
    script: entry.script,
    outcome: entry.outcome,
    ...(entry.reason !== undefined && { reason: entry.reason }),
    ...(entry.command !== undefined && { command: entry.command }),
    ...(entry.exitCode !== undefined && { exitCode: entry.exitCode }),
    ...(entry.output !== undefined && { output: entry.output }),
  };
}

function scriptMessage(submitTool: string, failed: readonly DocumentCheckEntry[]): string {
  const text = failed
    .map(
      (entry) =>
        `- ${entry.documentId} — its check \`${entry.script}\`:\n$ ${entry.command ?? entry.script} (exit ${String(entry.exitCode ?? 1)})\n${entry.output ?? ''}`,
    )
    .join('\n\n');
  return (
    `The checks your documents declare fail on your change:\n\n${tail(text, FOLLOW_UP_OUTPUT_MAX_CHARS)}\n\n` +
    `Fix the work in the worktree and run each failing command yourself until it passes. A ` +
    `document whose own check fails cannot be answered holds. Then call \`${submitTool}\` again ` +
    `so the report lists every file you changed.`
  );
}

// One script run as it came out (`document_script.ran`, info): the command, its exit code and how
// long it took; a failure carries its output's tail as `evidence`, bounded and scrubbed.
function logRan(entry: DocumentCheckEntry, durationMs: number): void {
  getLogger().info(
    {
      documentId: entry.documentId,
      script: entry.script,
      outcome: entry.outcome,
      ...(entry.reason !== undefined && { reason: entry.reason }),
      ...(entry.command !== undefined && { command: entry.command }),
      ...(entry.exitCode !== undefined && { exitCode: entry.exitCode }),
      durationMs,
      ...(entry.outcome === 'failed' && { evidence: failureEvidence(entry.output) }),
    },
    'document_script.ran',
  );
}

function logNotChecked(
  activityType: string,
  documents: readonly ScriptedDocument[],
  reason: string,
): void {
  if (documents.length === 0) return;
  getLogger().warn(
    {
      activityType,
      documents: documents.map((document) => `${document.documentId}:${document.script}`),
      reason,
    },
    'document_script.not_checked',
  );
}

// What one read contributes to the revision: its bytes' digest, or why there are none — a file
// the payload names that is not there is a state of the work too. A missing file reads `absent`
// since the judge told the doer's misses apart (_plans/one-citation-reader-and-shared-helpers.md,
// 1.1); it keeps the `(unreadable)` it had, so a stored revision from before still matches.
function readStateOf(entry: WorktreeFileRead): string {
  if (entry.content !== null) return digestOf(entry.content);
  const why = entry.notChecked === 'absent' ? 'unreadable' : entry.notChecked;
  return `(${why ?? 'unread'})`;
}

function digestOf(text: string): string {
  return shortDigest(text, 16);
}
