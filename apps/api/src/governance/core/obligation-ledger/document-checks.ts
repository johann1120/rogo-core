// A document's own `check:` at the submit gate (in-session-doer-validation 3.1–3.3). A document
// may declare one machine check of the work beside its prose (`documents.ts`, linted by
// `document-driven-governance/lint.ts`):
//
//   path_exists         `pattern` — some file of the work matches it
//   glob_absent         `pattern` — no file of the work matches it
//   allowlisted_script  `script` — a key of the repository's `settings.verification.scripts`,
//                       whose command the operator allowlisted; never read from the repo
//
// A pattern is a `.gitignore` line, matched with the code map's own matcher (`gitignore.ts`): no
// slash but at the end — any depth; a slash — anchored at the root; a trailing `/` — a directory,
// which any file under it makes match; `*` and `?` stop at `/`, `**` spans segments.
//
// Pure, like every rule the gate runs. What the checks read arrives as data:
//   - the work's files as the run left it (`workFiles`): a listing taken at submit, adjusted by
//     what the submission writes and removes — never the snapshot taken before the run;
//   - a script's result (`documentScripts`): the script runs as an I/O completion check inside the
//     doer's session (`structured-contract/completion/document-script-check.ts`), its result kept
//     on the run's validation record with the work revision it ran on, and handed here by the
//     submit gate only when that revision is the work's now.
//
// Outcomes: passed, failed, not_checked. Only where the work's code exists (`codeExists`,
// Phase 0 Q4 — the developer); at design and plan every check is not checked. A check of a row
// that holds which FAILS refuses the submit; one that cannot be checked — no listing, an unknown
// script key, a script with no result on this work, one skipped, not run or timed out — is not
// checked, never passed and never a denial. Only a result of the named command itself passes.

import type { CompiledDocument, DocumentConformance, Obligation } from '@rogo/api-schemas';
import { tail } from '@rogo/api-schemas/primitives';

import { compileGitignore, isIgnored } from '../code-map-driven-governance/gitignore.js';
import type { EvidenceContents } from './evidence-checks.js';

// What a failed check re-emits, at most: the matching files, the script's output (its tail).
export const CHECK_MATCHES_SHOWN = 10;
export const CHECK_OUTPUT_MAX_CHARS = 2000;

// The result of one allowlisted script as the gate is handed it — already bound to the work as it
// is now. `outcome` is the command's own: passed (exit 0), failed (any other exit), or
// not_checked with `reason` (an unknown key, no package.json, an install that stopped the run,
// a timeout, execution that was unavailable).
export interface DocumentScriptResult {
  script: string;
  outcome: 'passed' | 'failed' | 'not_checked';
  reason?: string;
  command?: string;
  exitCode?: number;
  // The command's output, its tail bounded at CHECK_OUTPUT_MAX_CHARS.
  output?: string;
}

// What the checks read — the conformance rule's gate context satisfies it.
export interface DocumentCheckContext extends Pick<EvidenceContents, 'codeExists' | 'workFiles'> {
  // The allowlisted scripts' results on the work as it is now, by document id. Absent: none.
  documentScripts?: ReadonlyMap<string, DocumentScriptResult>;
}

export type DocumentCheckFailure =
  | { runner: 'path_exists'; pattern: string }
  | { runner: 'glob_absent'; pattern: string; matches: string[]; matchCount: number }
  | {
      runner: 'allowlisted_script';
      script: string;
      command: string;
      exitCode: number | null;
      output: string;
    };

export type DocumentCheckNotChecked =
  // The document declares no check, or one its runner cannot run (no pattern, no script).
  | 'no_check'
  // The work's code does not exist yet — design, plan (Q4).
  | 'before_code'
  // The work's listing could not be taken, or was not.
  | 'not_listed'
  // No result of the script on the work as it is now: not run yet, or run on other work.
  | 'not_run'
  // The script's result says it was not checked (`DocumentScriptResult.reason`).
  | 'script_not_checked';

export type DocumentCheckOutcome =
  | { outcome: 'passed' }
  | { outcome: 'failed'; failure: DocumentCheckFailure }
  | { outcome: 'not_checked'; reason: DocumentCheckNotChecked; detail?: string };

// The slice of a delivered document a check reads.
export type CheckedDocument = Pick<CompiledDocument, 'id' | 'check'>;

const PASSED: DocumentCheckOutcome = { outcome: 'passed' };

/** What a document's own check says of the work. */
export function checkDocument(
  document: CheckedDocument,
  ctx: DocumentCheckContext,
): DocumentCheckOutcome {
  const check = document.check;
  if (check === undefined) return { outcome: 'not_checked', reason: 'no_check' };
  if (ctx.codeExists !== true) return { outcome: 'not_checked', reason: 'before_code' };
  switch (check.runner) {
    case 'path_exists':
    case 'glob_absent': {
      return checkPattern(check.runner, check.pattern, ctx.workFiles);
    }
    case 'allowlisted_script': {
      return checkScript(document.id, check.script, ctx.documentScripts);
    }
  }
}

/** Whether a document's own check passed — what stamps its row `checked`. */
export function documentCheckPassed(
  document: CheckedDocument | undefined,
  ctx: DocumentCheckContext,
): boolean {
  return document !== undefined && checkDocument(document, ctx).outcome === 'passed';
}

/**
 * A pattern as a predicate over the work's files: the file matches, or a directory it is in does
 * — so `tmp/` matches every file under `tmp`.
 */
export function patternMatcher(pattern: string): (relPath: string) => boolean {
  const scopes = [compileGitignore('', pattern)];
  return (relPath) => {
    if (isIgnored(scopes, relPath, false)) return true;
    const segments = relPath.split('/');
    for (let depth = segments.length - 1; depth > 0; depth -= 1) {
      if (isIgnored(scopes, segments.slice(0, depth).join('/'), true)) return true;
    }
    return false;
  };
}

// One document whose check failed on a row that holds: the obligations that row answers holds.
export type FailedDocumentCheck = {
  documentId: string;
  obligationIds: string[];
} & DocumentCheckFailure;

export interface DocumentCheckFinding {
  rule: 'document_check_failed';
  documents: FailedDocumentCheck[];
}

/**
 * Every delivered document whose own check fails while its row says it holds; null when none
 * does. A row that does not apply, or is waived, is not checked against it.
 */
export function documentCheckFinding(
  rows: readonly DocumentConformance[],
  documents: ReadonlyMap<string, CheckedDocument>,
  obligationsOf: ReadonlyMap<string, readonly Obligation[]>,
  ctx: DocumentCheckContext,
): DocumentCheckFinding | null {
  const failed = rows.flatMap((row): FailedDocumentCheck[] => {
    const document = row.status === 'holds' ? documents.get(row.documentId) : undefined;
    if (document === undefined) return [];
    const result = checkDocument(document, ctx);
    if (result.outcome !== 'failed') return [];
    return [
      {
        documentId: row.documentId,
        obligationIds: heldObligationIds(row, obligationsOf.get(row.documentId) ?? []),
        ...result.failure,
      },
    ];
  });
  return failed.length > 0 ? { rule: 'document_check_failed', documents: failed } : null;
}

/** The corrective deny voice for a document's failed check. */
export function renderDocumentCheckFailed(finding: DocumentCheckFinding): string {
  const lines = finding.documents.map((failed) => `- ${failedCheckLine(failed)}`);
  return `These documents' own checks fail on your work, while your rows say the documents hold:\n${lines.join('\n')}\nChange the work until each check passes — the files the pattern names, or what the command reports — then re-submit. A document that does not apply to this change is answered not_applicable, with the reason.`;
}

function failedCheckLine(failed: FailedDocumentCheck): string {
  const owed = failed.obligationIds.length > 0 ? ` (${failed.obligationIds.join(', ')})` : '';
  switch (failed.runner) {
    case 'path_exists': {
      return `${failed.documentId}${owed}: its check asks for a file matching \`${failed.pattern}\`, and no file of the work matches it.`;
    }
    case 'glob_absent': {
      const more =
        failed.matchCount > failed.matches.length
          ? ` and ${String(failed.matchCount - failed.matches.length)} more`
          : '';
      return `${failed.documentId}${owed}: its check asks that no file match \`${failed.pattern}\`, and ${String(failed.matchCount)} file${failed.matchCount === 1 ? '' : 's'} of the work do: ${failed.matches.join(', ')}${more}.`;
    }
    case 'allowlisted_script': {
      const exit = failed.exitCode === null ? '' : ` (exit ${String(failed.exitCode)})`;
      return `${failed.documentId}${owed}: its check \`${failed.script}\` fails on the work:\n$ ${failed.command}${exit}\n${failed.output}`;
    }
  }
}

function checkPattern(
  runner: 'path_exists' | 'glob_absent',
  pattern: string | undefined,
  workFiles: ReadonlySet<string> | null | undefined,
): DocumentCheckOutcome {
  if (pattern === undefined || pattern.trim() === '') {
    return { outcome: 'not_checked', reason: 'no_check' };
  }
  if (workFiles == null) return { outcome: 'not_checked', reason: 'not_listed' };
  const matches = patternMatcher(pattern);
  const matched = [...workFiles].filter((relPath) => matches(relPath));
  if (runner === 'path_exists') {
    return matched.length > 0 ? PASSED : { outcome: 'failed', failure: { runner, pattern } };
  }
  if (matched.length === 0) return PASSED;
  const sorted = matched.toSorted((a, b) => a.localeCompare(b));
  return {
    outcome: 'failed',
    failure: {
      runner,
      pattern,
      matches: sorted.slice(0, CHECK_MATCHES_SHOWN),
      matchCount: sorted.length,
    },
  };
}

function checkScript(
  documentId: string,
  script: string | undefined,
  results: ReadonlyMap<string, DocumentScriptResult> | undefined,
): DocumentCheckOutcome {
  if (script === undefined || script.trim() === '') {
    return { outcome: 'not_checked', reason: 'no_check' };
  }
  const result = results?.get(documentId);
  // A result of another script — the document's check changed since — is no result of this one.
  if (result?.script !== script) return { outcome: 'not_checked', reason: 'not_run' };
  switch (result.outcome) {
    case 'passed': {
      return PASSED;
    }
    case 'failed': {
      return {
        outcome: 'failed',
        failure: {
          runner: 'allowlisted_script',
          script,
          command: result.command ?? script,
          exitCode: result.exitCode ?? null,
          output: outputTail(result.output ?? ''),
        },
      };
    }
    case 'not_checked': {
      return {
        outcome: 'not_checked',
        reason: 'script_not_checked',
        ...(result.reason !== undefined && { detail: result.reason }),
      };
    }
  }
}

// The obligations of the document the row answers holds: each item that holds, or — a row with
// no items — the document's one obligation.
function heldObligationIds(row: DocumentConformance, obligations: readonly Obligation[]): string[] {
  const items = row.items ?? [];
  if (items.length === 0) {
    const only = obligations.length === 1 ? obligations[0] : undefined;
    return only === undefined ? [] : [only.id];
  }
  const byN = new Map(obligations.map((obligation) => [obligation.n, obligation]));
  return items.flatMap((item) => {
    const obligation = byN.get(item.n);
    return item.status === 'holds' && obligation !== undefined && obligation.level !== 'guideline'
      ? [obligation.id]
      : [];
  });
}

/** A command's output as a denial and the record keep it: its tail, bounded (`…` inside the bound). */
export function outputTail(output: string): string {
  return tail(output, CHECK_OUTPUT_MAX_CHARS);
}
