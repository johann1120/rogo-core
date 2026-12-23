// A detailed-design record for prior-output fixtures (_plans/mvp-rework/08-planner.md, sub-step 1):
// the payload 07's `detailed_design@1` stores, turned into its output by the REAL contract's
// `toOutput` and unwrapped as the gatherer hands it to a later step (`unwrapPriorOutput`). A
// fixture built here cannot drift from what the planner reads in production — the hoisted `files`
// and `areas` are the contract's own.

import type {
  DetailedDesignArtifact,
  DetailedDesignFile,
  SubmitDetailedDesignInput,
} from '@rogo/api-schemas';
import type { DetailedDesignGateContext } from '../../src/change-requests/core/activities/detailed-design/gate.js';
import { detailedDesignGateFindings } from '../../src/change-requests/core/activities/detailed-design/gate.js';
import { detailedDesignContract } from '../../src/change-requests/core/activities/detailed-design/index.js';
import { unwrapPriorOutput } from '../../src/change-requests/core/domain/prior-output.js';

// One file line: a path, and whatever of the rest the case cares about.
export interface DetailedDesignFileSpec {
  path: string;
  status?: DetailedDesignFile['status'];
  areas?: string[];
  components?: string[];
  change?: string[];
}

// One non-file line: a kind and a name, and whatever of the rest the case cares about.
export interface DetailedDesignArtifactSpec {
  kind: DetailedDesignArtifact['kind'];
  name: string;
  change?: string[];
  components?: string[];
  areas?: string[];
}

export interface DetailedDesignRecordSpec {
  files: readonly DetailedDesignFileSpec[];
  otherArtifacts?: readonly DetailedDesignArtifactSpec[];
}

const NO_MAP: DetailedDesignGateContext['areaIndex'] = {
  format: 'none',
  areas: [],
  definitions: [],
  hubs: [],
  warnings: [],
  errors: [],
  hierarchyErrors: [],
};

// What `toOutput` reads of the gate context: the documents (for the conformance stamp) and the
// high-level view (for the rendered section map). Nothing else.
const OUTPUT_CTX: DetailedDesignGateContext = {
  triage: { depth: 'minimal', requiredAnalyses: [] },
  highLevel: null,
  requirementIds: [],
  listing: null,
  fileExists: null,
  documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
  areaIndex: NO_MAP,
};

/** The payload a detailed design stores, every line on the one component `P1`. */
export function detailedDesignPayload(spec: DetailedDesignRecordSpec): SubmitDetailedDesignInput {
  return {
    depth: 'minimal',
    summary: ['The detail the planner places.'],
    narrative: 'The files and artifacts below.',
    diagrams: [],
    droppedFunctionalAreas: [],
    files: spec.files.map((file) => ({
      path: file.path,
      status: file.status ?? 'new',
      components: file.components ?? ['P1'],
      ...(file.areas !== undefined && { areas: file.areas }),
      change: file.change ?? [`Changes ${file.path}.`],
      satisfies: [],
      citations: [],
    })),
    otherArtifacts: (spec.otherArtifacts ?? []).map((artifact) => ({
      kind: artifact.kind,
      name: artifact.name,
      change: artifact.change ?? [`Changes ${artifact.name}.`],
      components: artifact.components ?? ['P1'],
      ...(artifact.areas !== undefined && { areas: artifact.areas }),
    })),
    interfaceChanges: [],
    dataModelChanges: [],
    verification: [],
    openQuestions: [],
    documentConformance: [],
  };
}

/** The record as a later step's prior outputs hold it under `detailed_design`. */
export function detailedDesignPrior(spec: DetailedDesignRecordSpec): Record<string, unknown> {
  const payload = detailedDesignPayload(spec);
  return unwrapPriorOutput({ ...detailedDesignContract.toOutput(payload, OUTPUT_CTX) });
}

/** The record's output as the REAL contract's `toOutput` writes it — what a member record holds. */
export function detailedDesignOutput(spec: DetailedDesignRecordSpec): Record<string, unknown> {
  return { ...detailedDesignContract.toOutput(detailedDesignPayload(spec), OUTPUT_CTX) };
}

/** The gate's findings on a detail, judged without a high-level design, map or worktree. */
export function detailedDesignFindingCodes(
  payload: SubmitDetailedDesignInput,
  told: Pick<DetailedDesignGateContext, 'testsDecidedLater'> = {},
): string[] {
  return detailedDesignGateFindings(payload, { ...OUTPUT_CTX, ...told }).map(
    (finding) => finding.code,
  );
}
