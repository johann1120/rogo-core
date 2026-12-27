// How the prior outputs an activity declared read in its prompt — the
// `## Prior activity outputs` section of the user message (design-stage
// machinery §3.2). Rendering only: the record an activity RECEIVES
// (`AgentContext.priorOutputs`) is never changed here, so the gate context,
// the contract's prompt brief and every code reader keep the whole of it.
//
// Three rules shape what is inlined (pipeline-efficiency #11, "each fact
// reaches a step once, in the form it uses"):
//
//   1. What no prompt reads is left out: the draft state and the envelope's
//      seed prompt (`PROMPT_OMITTED_KEYS`), `submitted` beside `payload`, and
//      rendered documents, which are named instead of inlined.
//   2. A value shown twice is shown once: a hoisted field equal to the
//      payload's field of the same name, `structuredVerdict` equal to the
//      payload, and the payload's `documentConformance` beside the hoisted,
//      stamped copy of the same rows.
//   3. A consumer that declares a view on its definition (`priorOutputPrompt`)
//      is shown only the fields it names — the rest is read through accepted sources or documents.
//
// It renders the FLAT layout of a record: a prior output is always surfaced in it
// (`unwrapPriorOutput` flattens a delivery-layout record through the delivery reader's
// `flatLegacyView`, plan-review-on-the-shared-doer-reviewer-base 2.6), so the keys named here are
// the flat view's, and the prompt reads byte for byte the same whichever layout was stored.
//
// And the JSON is compact. CR-3's reviews and planners carried 107–152 KB of
// prior outputs each, pretty-printed, the same content they were told to read
// again as the rendered documents.

import { isDeepStrictEqual } from 'node:util';

import { isRecord } from '@rogo/api-schemas/primitives';

import {
  activityPriorOutputPrompt,
  activityPriorOutputPromptDefault,
} from '../../../core/activities/activity-types.js';
import type { PriorOutputPromptView } from '../../../core/domain/prior-output.js';
import { priorOutputTypeOf } from '../../../core/domain/prior-output.js';

type PriorOutputs = Readonly<Record<string, Record<string, unknown>>>;

/**
 * Keys on a prior output whose value is a `filename → rendered markdown` map.
 *
 * `solution_design` puts the whole design set here, and it is real data that
 * four downstream readers need off the record (`review-state.ts`,
 * `redline.ts`, the design-review contract, the design-review routes) — so it
 * stays in `output_data`. It just must not be INLINED into a prompt, because
 * every activity that receives this prior output also declares `design_docs` /
 * `assessment_docs` and is handed those same files by path in the
 * "Change-request documents" section above.
 *
 * Measured on a real L2 design review: 33 KB of a 80 KB prior-output block —
 * 41% of it — was the byte-for-byte content of seven files the reviewer was
 * separately told to read from the worktree (cr-test-pipeline-latency Phase 2).
 */
const INLINED_FILE_MAP_KEYS = new Set(['renderedDocuments']);

/**
 * Keys on a stored record that no downstream prompt reads, so they are not
 * inlined (review-gate-robustness 3a). The record keeps them: gates, selectors
 * and the UI read `output_data` whole, and only this rendering changes.
 *
 * Measured on prod CR-1's intake record (206 KB stored), which was most of a
 * 310 KB plan-review prompt that no reviewer model finished in 30 minutes:
 * - `prompt` (141 KB): the `human_task` envelope's copy of the session's own
 *   seed prompt (`human-loop.ts` `notified`). It stays on every session
 *   step's record after its verdict.
 * - `askedQuestions`, `rejections`, `ridHighWater`, `factSheet`: the intake's
 *   draft state. The fact sheet is also rendered to `facts.md`.
 */
//
// And the obligation ledger's stamps (design-review-convergence 7.2): a doer's list reaches the
// reviewer that attests it, verbatim, in the documents block ("Obligations you attest"), and a
// reviewer's digests are for the gate and the audit — neither is read again as JSON.
const PROMPT_OMITTED_KEYS = new Set([
  'prompt',
  'askedQuestions',
  'rejections',
  'ridHighWater',
  'factSheet',
  'obligationLedger',
  'attestedLedgers',
]);

// The stamped rows a structured producer hoists beside its payload: the same
// `documentConformance` rows plus what the conformance rule checked
// (`stampDocumentVerification`). The attestation rule reads the hoisted copy
// first (`producersOf`), so that is the one a reviewer is shown.
const STAMPED_ROWS_KEY = 'documentConformance';

// A reviewer's contract hoists its whole verdict under this key for the
// review surface — the payload again, key for key.
const VERDICT_COPY_KEY = 'structuredVerdict';

const SECTION_HEADING = '## Prior activity outputs (binding — these are inputs, not suggestions)';

/**
 * The prior-output section of an activity's user message, or null when there
 * is nothing to show. Blocks in activity-type order, one fenced compact JSON
 * object each.
 */
export function priorOutputSectionText(
  activityType: string,
  priorOutputs: PriorOutputs,
  reviewAndDoProducer?: string,
): string | null {
  const views = new Map(Object.entries(activityPriorOutputPrompt(activityType)));
  if (reviewAndDoProducer === 'detailed_design') {
    views.set('solution_architect', {
      hoisted: ['summary'],
      payload: [
        'goals',
        'nonGoals',
        'risks',
        'derivedRequirements',
        'interfaces',
        'assumptions',
        'openQuestions',
      ],
    });
    views.set(reviewAndDoProducer, {
      hoisted: ['summary', 'documentConformance'],
      payload: 'all',
    });
  }
  const blocks = Object.entries(priorOutputs)
    .toSorted(([a], [b]) => a.localeCompare(b))
    .flatMap(([type, output]) => {
      // A phase-scoped key (`developer@phase-2`) takes its type's view.
      const view =
        views.get(priorOutputTypeOf(type)) ?? activityPriorOutputPromptDefault(activityType);
      const shown = promptView(output, view);
      if (Object.keys(shown).length === 0) return [];
      // A projected block says so: the model is not looking at the whole
      // record, and should not conclude a field it cannot see was never set.
      const heading =
        view === undefined ? `### ${type}` : `### ${type} (the fields this step works from)`;
      return [`${heading}\n\n\`\`\`json\n${JSON.stringify(shown)}\n\`\`\``];
    });
  return blocks.length === 0 ? null : `${SECTION_HEADING}\n\n${blocks.join('\n\n')}`;
}

/**
 * What one prior output looks like in the prompt, under the consumer's view
 * (absent = every field). Rebuilt through entries rather than by keying an
 * object: the keys come off an activity's own output, so assigning by key is
 * an injection sink.
 */
export function promptView(
  output: Record<string, unknown>,
  view?: PriorOutputPromptView,
): Record<string, unknown> {
  // `payload` is the structured contract's key, `submitted` the interactive
  // intake's; code reads `payload ?? submitted` (`priorPayload`) and so does
  // the prompt. `submitted` beside `payload` is the draft state's copy.
  const source = payloadSource(output);

  const hoisted = Object.entries(output).filter(
    ([key]) =>
      key !== 'payload' &&
      key !== 'submitted' &&
      !PROMPT_OMITTED_KEYS.has(key) &&
      shows(view?.hoisted, key),
  );
  const hoistsStampedRows = hoisted.some(
    ([key, value]) => key === STAMPED_ROWS_KEY && Array.isArray(value),
  );
  const hoistedCopy = hoistsStampedRows ? STAMPED_ROWS_KEY : null;
  const payload =
    source === null ? undefined : payloadShown(source.value, view?.payload, hoistedCopy);

  const entries: [string, unknown][] = hoisted
    .filter(([key, value]) => !repeatsPayload(key, value, source?.value, payload, view))
    .map(([key, value]) => [key, fileMapNamed(key, value)]);
  if (source !== null && payload !== undefined) entries.push([source.key, payload]);
  return Object.fromEntries(entries);
}

function payloadSource(
  output: Record<string, unknown>,
): { key: 'payload' | 'submitted'; value: unknown } | null {
  if (output['payload'] !== undefined) return { key: 'payload', value: output['payload'] };
  if (output['submitted'] !== undefined) return { key: 'submitted', value: output['submitted'] };
  return null;
}

function shows(fields: PriorOutputPromptView['payload'] | undefined, key: string): boolean {
  return fields === undefined || fields === 'all' || fields.includes(key);
}

// The payload's shown fields, or undefined when none are. A payload that is
// not an object (never, from a contract) passes whole or not at all.
function payloadShown(
  payload: unknown,
  fields: PriorOutputPromptView['payload'] | undefined,
  hoistedCopy: string | null,
): unknown {
  if (!isRecord(payload)) return fields === undefined || fields === 'all' ? payload : undefined;
  const kept = Object.entries(payload).filter(([key]) => shows(fields, key) && key !== hoistedCopy);
  return kept.length === 0 ? undefined : Object.fromEntries(kept);
}

// A hoisted field that says again what the shown payload already says. A view
// that names the field itself keeps it — it asked for that copy.
function repeatsPayload(
  key: string,
  value: unknown,
  rawPayload: unknown,
  shownPayload: unknown,
  view: PriorOutputPromptView | undefined,
): boolean {
  if (view !== undefined && view.hoisted !== 'all' && view.hoisted.includes(key)) return false;
  if (key === VERDICT_COPY_KEY) return isDeepStrictEqual(value, rawPayload);
  if (!isRecord(shownPayload)) return false;
  const shown = Object.getOwnPropertyDescriptor(shownPayload, key);
  return shown !== undefined && isDeepStrictEqual(value, shown.value);
}

// File maps become the list of filenames — not a deletion: the activity still
// learns which documents exist and can read any of them, it is told where.
function fileMapNamed(key: string, value: unknown): unknown {
  if (!INLINED_FILE_MAP_KEYS.has(key) || typeof value !== 'object' || value === null) return value;
  const listed = Object.keys(value)
    .toSorted((a, b) => a.localeCompare(b))
    .join(', ');
  return `[delivered as files — read them from the paths listed under "Change-request documents": ${listed}]`;
}
