// A step's deliverable contract (_plans/git-derived-doneness.md §1): which
// file in the step folder defines "done", and the validator that says whether
// what is there is acceptable. The reconciler evaluates it at the branch
// head; in-session gates reuse the same validator for fast feedback.
//
// Three kinds cover the whole roster:
//   verdict    — `result.md` with a `VERDICT:` line (reviews, confirmations,
//                prose producers reporting `completed`)
//   structured — `result.json`, the contract's submit payload, validated by
//                the contract's own zod schema
//   report     — `result.md` with a `RESULT: passed|failed` line (system steps)
//
// Evaluation is pure: the caller hands over the step folder's files, the spec
// answers absent / invalid / valid / ended — no I/O, no ports.

import { schemaIssueLines } from '@rogo/api-schemas';
import { errorMessage, firstLine } from '@rogo/api-schemas/primitives';
import type { TicketOutcome } from '../../../agent-execution/core/domain/interactive-ticket.js';
import { getStructuredContract } from '../structured-contract/registry.js';

import { MARKER_FILES, RESULT_JSON, RESULT_MD } from './layout.js';
import { type Marker, parseMarker } from './markers.js';
import { bareSubmission } from './submission-file.js';
import { parseVerdict } from './verdict.js';

export type DeliverableKind = 'verdict' | 'structured' | 'report';

// The normalized outcome every consumer reads: the workflow's verdict signal,
// the record projection, the UI receipt.
export interface DeliverableResult {
  outcome: TicketOutcome;
  comments: string | null;
  // The structured payload (contract steps only).
  payload: Record<string, unknown> | null;
  summary: string;
}

export type DeliverableValidation =
  | { ok: true; result: DeliverableResult }
  | { ok: false; reasons: string[] };

export interface DeliverableSpec {
  kind: DeliverableKind;
  // The outcome file, relative to the step folder.
  resultFile: string;
  // Structured only: the registered contract id whose schema validates.
  contractId?: string;
  validate(content: string): DeliverableValidation;
}

// What a step folder looks like at the branch head. `get` returns null for
// an absent file; `list` returns step-folder-relative paths.
export interface StepFolder {
  get(file: string): string | null;
  list(): string[];
}

export type DeliverableEvaluation =
  | { state: 'absent' }
  | { state: 'invalid'; reasons: string[] }
  | { state: 'valid'; result: DeliverableResult; files: string[] }
  | { state: 'ended'; marker: Marker; file: string };

// Markers win over results: a step that was explicitly failed / abandoned /
// timed out is over even if a stray result file is also present.
export function evaluateDeliverable(
  spec: DeliverableSpec,
  folder: StepFolder,
): DeliverableEvaluation {
  for (const file of MARKER_FILES) {
    const content = folder.get(file);
    if (content === null) continue;
    const marker = parseMarker(content);
    if (marker) return { state: 'ended', marker, file };
  }
  const content = folder.get(spec.resultFile);
  if (content === null) return { state: 'absent' };
  const validation = spec.validate(content);
  if (!validation.ok) return { state: 'invalid', reasons: validation.reasons };
  return { state: 'valid', result: validation.result, files: folder.list() };
}

// ── Spec constructors ──────────────────────────────────────────────────────

export function verdictSpec(accepts: readonly TicketOutcome[]): DeliverableSpec {
  return {
    kind: 'verdict',
    resultFile: RESULT_MD,
    validate(content) {
      const verdict = parseVerdict(content);
      if (!verdict) {
        return { ok: false, reasons: ['no `VERDICT: <outcome>` line found in result.md'] };
      }
      if (!accepts.includes(verdict.outcome)) {
        return {
          ok: false,
          reasons: [
            `outcome "${verdict.outcome}" is not valid for this step (expected one of: ${accepts.join(', ')})`,
          ],
        };
      }
      if (verdict.outcome === 'rejected' && verdict.comments === undefined) {
        return { ok: false, reasons: ['a rejected verdict must list the changes required'] };
      }
      return {
        ok: true,
        result: {
          outcome: verdict.outcome,
          comments: verdict.comments ?? null,
          payload: null,
          summary: firstLine(verdict.comments ?? '') || `VERDICT: ${verdict.outcome}`,
        },
      };
    },
  };
}

// Structured contract: `result.json` is the submit payload — the bare submission, never the
// delivery (a delivery-shaped file is unwrapped to its `payload`). Outcome is
// derived from the payload where the contract carries a verdict (reviews:
// `verdict` ∈ approve|revise…), otherwise the step is simply `completed`.
export function structuredSpec(
  contractId: string,
  outcomeOf: (payload: Record<string, unknown>) => TicketOutcome = () => 'completed',
): DeliverableSpec {
  return {
    kind: 'structured',
    resultFile: RESULT_JSON,
    contractId,
    validate(content) {
      let raw: unknown;
      try {
        // The file is the bare submission; a delivery-shaped one is read as the payload it
        // carries (`submission-file.ts`).
        raw = bareSubmission(JSON.parse(content));
      } catch (error) {
        return {
          ok: false,
          reasons: [`result.json is not valid JSON: ${errorMessage(error)}`],
        };
      }
      const contract = getStructuredContract(contractId);
      // A committed file is a stored payload: one written before a field
      // became a list still reads (`StructuredContract.storedSchema`).
      const parsed = (contract.storedSchema ?? contract.schema).safeParse(raw);
      if (!parsed.success) {
        return {
          ok: false,
          reasons: schemaIssueLines(parsed.error, { root: '$' }),
        };
      }
      const payload = parsed.data as Record<string, unknown>;
      return {
        ok: true,
        result: {
          outcome: outcomeOf(payload),
          comments: null,
          payload,
          summary: `${contractId} payload accepted`,
        },
      };
    },
  };
}

const RESULT_LINE = /^RESULT:\s*(passed|failed)\s*$/im;

// System step report: `RESULT: passed|failed` + free text. passed → approved,
// failed → rejected, so a verifier's report acts as a gate verdict unchanged.
export function reportSpec(): DeliverableSpec {
  return {
    kind: 'report',
    resultFile: RESULT_MD,
    validate(content) {
      const m = RESULT_LINE.exec(content);
      if (!m?.[1])
        return { ok: false, reasons: ['no `RESULT: passed|failed` line found in result.md'] };
      const passed = m[1].toLowerCase() === 'passed';
      const body = content.replace(RESULT_LINE, '').trim();
      return {
        ok: true,
        result: {
          outcome: passed ? 'approved' : 'rejected',
          comments: body === '' ? null : body,
          payload: null,
          summary: firstLine(body) || `RESULT: ${m[1].toLowerCase()}`,
        },
      };
    },
  };
}

export function renderReport(passed: boolean, body: string): string {
  const head = `RESULT: ${passed ? 'passed' : 'failed'}`;
  const text = body.trim();
  return text === '' ? `${head}\n` : `${head}\n\n${text}\n`;
}
