// Which functional areas a change request is ABOUT (code-map plan, Phase 5).
//
// There are two candidates in this codebase and they are not interchangeable:
//
//   ChangeRequest.metadata.requestedAreas   what the OWNER guessed at CR
//                                           create, delivered to the analyst
//                                           as `ownerSelectedAreas`. A hint.
//   the intake assessment's `areas`         the ANALYST's classification —
//                                           at least one `primary` plus any
//                                           `touched` functional areas, each
//                                           at any depth, gate-checked
//                                           against the repo's code map.
//
// This module uses the ASSESSMENT, always (code-map R5.7). The requester's
// guess is something the analyst is free to overrule, and reporting a CR's
// scope against a guess would report the wrong thing.
//
// A CR that never ran intake has NO classification, and the honest
// representation of that is `null` — not an empty list, and not a fallback to
// the guess. Downstream records "unclassified — no scope verdict" rather than
// inventing a scope.

import { priorPayload } from '../structured-contract/prior-outputs.js';

/** The analyst's first `primary` functional area, and in `touched` any further
 *  primaries, then the touched ones; ids at any depth, as classified. */
export interface CrAreas {
  primary: string;
  touched: string[];
}

// The intake payload is read through the shared `priorPayload` reader: the
// interactive assessment stores it under `submitted`, the `request_intake@1`
// contract under `payload`, and both shapes are live at once (see
// `structured-contract/prior-outputs.ts`). Same read as the design triage's
// gate context — one place knows the keys.
const INTAKE_ACTIVITY_TYPE = 'request_intake';

interface AssessmentAreaish {
  area?: unknown;
  role?: unknown;
}

/**
 * The CR's classified areas, read out of the intake assessment through the
 * `prior_output` channel — the only sanctioned cross-activity data path. No
 * new query, and no filesystem access.
 *
 * `null` when the activity did not declare `prior_output: request_intake`,
 * when intake never ran, or when the payload names no primary area.
 */
export function areasFromPriorOutputs(
  priorOutputs: Record<string, Record<string, unknown>>,
): CrAreas | null {
  const raw = priorPayload<{ areas: unknown }>(priorOutputs, INTAKE_ACTIVITY_TYPE).areas;
  if (!Array.isArray(raw)) return null;

  const primary: string[] = [];
  const touched: string[] = [];
  // Untrusted, model-authored content: an element can be anything at all,
  // including null, so the guard is a real one and not decoration.
  for (const entry of raw as (AssessmentAreaish | null | undefined)[]) {
    if (typeof entry?.area !== 'string' || entry.area === '') continue;
    if (entry.role === 'primary') primary.push(entry.area);
    else if (entry.role === 'touched') touched.push(entry.area);
  }

  // The submit gate already forces at least one primary; the first is
  // `primary` here and any others lead `touched`, so every reader still sees
  // each id (_plans/functional-areas/functional-area-hierarchy.md, 4.2). If
  // somehow there is none, there is no classification to report — say so
  // rather than promoting a `touched` functional area into a role the analyst
  // did not give it.
  const first = primary[0];
  if (first === undefined) return null;
  return { primary: first, touched: [...primary.slice(1), ...touched] };
}

// ── The operator's correction ──────────────────────────────────────────────

/**
 * An operator may correct the classification from the CR surface. The
 * correction has to BIND: read scope, document selection, the design-triage
 * rigor floor and the commit scope verdict all read areas through
 * `areasFromPriorOutputs` above, i.e. off the intake activity's output. So an
 * edit is a write-through to that output, not a second opinion stored beside
 * it — a classification the UI shows but no agent runs on would be worse than
 * none at all.
 *
 * Pure: returns the patches, writes nothing. The caller hands the first to
 * `ArtifactPersister.mergeOutputData` and the second to
 * `ChangeRequestService.mergeMetadata`.
 */
export interface AreaEditPatches {
  /** Merge into the intake activity record's `outputData`. */
  output: Record<string, unknown>;
  /** Merge into the change request's `metadata`. */
  metadata: Record<string, unknown>;
}

export interface AreaEditInput {
  /** The intake record's current `outputData`, as `readOutputData` returns it. */
  current: Record<string, unknown> | null;
  /** The CR's current `metadata`. */
  metadata: Record<string, unknown> | null;
  areas: readonly AssessmentAreaInput[];
  /** Who made the edit — an auth subject, or 'operator' when auth is bypassed. */
  editedBy: string;
  editedAt: string;
}

export interface AssessmentAreaInput {
  area: string;
  role: 'primary' | 'touched';
  reason: string;
}

/**
 * Both live shapes get the new areas. A live assessment session persists its
 * deliverable under `submitted`; the `request_intake@1` contract persists it
 * under `payload`; `prior-outputs.ts` reads whichever is there, so an edit
 * that patched only one would be honoured on some runs and dropped on others.
 * A key that is absent stays absent — this never invents a shape.
 */
export function applyAreaEdit(input: AreaEditInput): AreaEditPatches {
  const areas = input.areas.map((a) => ({ area: a.area, role: a.role, reason: a.reason }));
  const output: Record<string, unknown> = {};
  for (const key of ['submitted', 'payload'] as const) {
    // eslint-disable-next-line security/detect-object-injection -- key is from the literal tuple above
    const existing = input.current?.[key];
    if (existing !== null && typeof existing === 'object' && !Array.isArray(existing)) {
      // eslint-disable-next-line security/detect-object-injection -- same literal tuple
      output[key] = { ...(existing as Record<string, unknown>), areas };
    }
  }
  // `areas` is hoisted beside the payload by the contract's `toOutput`, and
  // the CR read model reads it there. Only written when the record already
  // carries it, for the same reason as above.
  if (Array.isArray(input.current?.['areas'])) output['areas'] = areas;

  const metadata: Record<string, unknown> = {
    areas,
    areasEditedBy: input.editedBy,
    areasEditedAt: input.editedAt,
  };
  // The analyst's original, kept once. A second edit must not overwrite it
  // with the first edit's result — then "what the analyst said" would be a
  // lie after two clicks.
  if (input.metadata?.['areasFromAnalyst'] === undefined) {
    metadata['areasFromAnalyst'] = input.metadata?.['areas'] ?? [];
  }
  return { output, metadata };
}
