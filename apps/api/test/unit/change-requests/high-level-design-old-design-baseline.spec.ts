// The high-level design baseline, an old-shape design (_plans/high-level-design/plan.md, Phase 0,
// step 0.2). Taken before any of the plan's changes. A design recorded today has no `highLevel`
// and its components no `key` or `kind`; after the plan, such a design must still read exactly as
// it does now. Never edited to pass: a phase that changes one of these names its intended diff.
//
//   - draft hydration keeps its recorded decisions and contradiction flags
//     (`solution-design/state.ts:31` parses the draft; one field the old draft lacks and the
//     schema requires drops the WHOLE draft, decisions and flags with it)
//   - a committed `result.json` still validates (`deliverables/spec.ts:139`)
//   - `design.md` (and every document beside it) renders the same: a new golden of
//     `solutionDesignContract.render` on the CR-3 payload. `test/fixtures/prior-outputs/cr-3/`
//     holds the payload as JSON with the rendered bodies trimmed (`prior-output-prompt.spec.ts:
//     17-20`), so until now there was no rendered file to compare against.
//
// design-levels-adoption Phase 5 moved the interface and data-model changes, the verification and
// the analyses out of the architect's submit schema; the stored schema still reads them. So the
// old payload is expected as `storedSubmitDesignSchema` reads it (it was `submitDesignSchema`,
// the same schema until then). Nothing it renders or keeps moved.
//
// The requirement links half of 0.2 is a web spec: `apps/web/src/lib/requirements-old-design-
// baseline.spec.ts`.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { solutionDesignContract } from '../../../src/change-requests/core/activities/solution-design/contract.js';
import type { DesignGateContext } from '../../../src/change-requests/core/activities/solution-design/gate.js';
import {
  type ContradictionFlag,
  recordDesignDecisionSchema,
  type SubmitDesignInput,
  storedSubmitDesignSchema,
} from '../../../src/change-requests/core/activities/solution-design/schema.js';
import {
  DesignSessionState,
  SOLUTION_DESIGN_DRAFT_SHAPE,
} from '../../../src/change-requests/core/activities/solution-design/state.js';
import { SOLUTION_DESIGN_CONTRACT_ID } from '../../../src/change-requests/core/activities/solution-design/tools.js';
import { RESULT_JSON } from '../../../src/change-requests/core/deliverables/layout.js';
import { getDeliverableSpec } from '../../../src/change-requests/core/deliverables/roster.js';
import { evaluateDeliverable } from '../../../src/change-requests/core/deliverables/spec.js';
import { adoptedAssumptionsOf } from '../../../src/change-requests/core/domain/adopted-assumptions.js';
import { resetStructuredContracts } from '../../../src/change-requests/core/structured-contract/index.js';

const FIXTURES = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../fixtures/prior-outputs/cr-3',
);
const GOLDEN = '../../fixtures/change-requests/high-level-design-baseline/design';

function cr3(type: string): Record<string, unknown> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- repo-constant fixture path
  return JSON.parse(readFileSync(path.join(FIXTURES, `${type}.json`), 'utf8')) as Record<
    string,
    unknown
  >;
}

// The CR-3 design payload exactly as the develop database stored it: the old shape.
function oldPayload(): Record<string, unknown> {
  return cr3('solution_architect')['payload'] as Record<string, unknown>;
}

// A contradiction flag the draft carries until a resubmit resolves it.
const FLAG: ContradictionFlag = {
  decisionMemoryId: 'dm-1-stored-invoices-keep-their-shape',
  byDecisionId: 'dm-3-balance-helper-in-amounts',
  note: 'Reads the stored record differently from the accepted decision.',
};

// The draft a run recorded before the plan: its decisions recorded one by one, an open flag, and
// the submitted payload — the old shape throughout. It still carries `citationFindings`, the
// retired validation pass's field the draft schema no longer declares: a stored draft with it
// must hydrate all the same (the schema strips it), and nothing persists it again.
function oldDraft(): Record<string, unknown> {
  const payload = oldPayload();
  return {
    shape: SOLUTION_DESIGN_DRAFT_SHAPE,
    toolCalls: [],
    decisions: payload['decisions'],
    citationFindings: [
      { path: 'src/invoices.ts', line: 12, claimed: 'sums cents', actual: 'sums dollars' },
    ],
    contradictionFlags: [FLAG],
    submitted: payload,
  };
}

beforeAll(() => {
  resetStructuredContracts();
  registerActivityContracts();
});
afterAll(() => {
  resetStructuredContracts();
});

describe('the CR-3 payload is an old-shape design', () => {
  it('has no highLevel, and none of its components a key or a kind', () => {
    const payload = oldPayload();
    expect(payload).not.toHaveProperty('highLevel');
    const components = payload['components'] as Record<string, unknown>[];
    expect(components).toHaveLength(12);
    for (const component of components) {
      expect(component).not.toHaveProperty('key');
      expect(component).not.toHaveProperty('kind');
    }
  });
});

describe('draft hydration of an old-shape draft', () => {
  it('keeps every recorded decision, the contradiction flags and the submission', () => {
    const state = new DesignSessionState(SOLUTION_DESIGN_CONTRACT_ID);
    state.hydrate(oldDraft());
    const recorded = (oldPayload()['decisions'] as unknown[]).map((d) =>
      recordDesignDecisionSchema.parse(d),
    );
    expect(recorded).toHaveLength(6);
    expect(state.decisions()).toEqual(recorded);
    expect(state.decisions().map((d) => d.id)).toMatchInlineSnapshot(`
      [
        "dm-3-balance-helper-in-amounts",
        "dm-3-guard-and-flip-in-integer-cents",
        "dm-3-payments-absent-normalized-at-read",
        "dm-3-add-payment-single-mutation",
        "dm-3-paidat-accepts-date-or-timestamp",
        "dm-3-record-payment-form-local-state",
      ]
    `);
    expect(state.contradictionFlags()).toEqual([FLAG]);
    expect(state.submitted()).toEqual(storedSubmitDesignSchema.parse(oldPayload()));
  });

  it('round-trips: what it persists hydrates back to the same decisions and flags', () => {
    const first = new DesignSessionState(SOLUTION_DESIGN_CONTRACT_ID);
    first.hydrate(oldDraft());
    const again = new DesignSessionState(SOLUTION_DESIGN_CONTRACT_ID);
    expect(first.draftPatch()).not.toHaveProperty('citationFindings');
    again.hydrate(structuredClone(first.draftPatch()));
    expect(again.decisions()).toEqual(first.decisions());
    expect(again.contradictionFlags()).toEqual([FLAG]);
    expect(again.submitted()).toEqual(first.submitted());
  });
});

describe('a committed result.json of an old-shape design', () => {
  it('validates as the solution_architect deliverable, outcome completed', () => {
    const spec = getDeliverableSpec('solution_architect');
    expect(spec.contractId).toBe('solution_design@1');
    const evaluation = evaluateDeliverable(spec, {
      // Written as the producer writes it (`deliverables/produce.ts:81`).
      get: (file) => (file === RESULT_JSON ? `${JSON.stringify(oldPayload(), null, 2)}\n` : null),
      list: () => [RESULT_JSON],
    });
    expect(evaluation).toMatchObject({
      state: 'valid',
      result: { outcome: 'completed', summary: 'solution_design@1 payload accepted' },
    });
    if (evaluation.state !== 'valid') throw new Error('not valid');
    expect(evaluation.result.payload).toEqual(storedSubmitDesignSchema.parse(oldPayload()));
  });
});

// The gate context the contract renders with: the hydrated draft (its recorded decisions merge
// into the payload) and the presentation facts — no revision, no co-change, the assumptions the
// CR-3 triage adopted.
function gateContext(): DesignGateContext {
  const draft = new DesignSessionState(SOLUTION_DESIGN_CONTRACT_ID);
  draft.hydrate(oldDraft());
  return {
    triage: { depth: 'full', mustCover: [], requiredAnalyses: [] },
    requirementIds: [],
    draft,
    listing: null,
    knownDecisionMemoryIds: [],
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    areaIndex: {
      format: 'none',
      areas: [],
      definitions: [],
      hubs: [],
      warnings: [],
      errors: [],
      hierarchyErrors: [],
    },
    presentation: {
      revision: null,
      coChange: { partners: [], commitsScanned: 0 },
      adoptedAssumptions: adoptedAssumptionsOf(cr3('design_triage')),
    },
  };
}

// Every document the contract renders for the CR-3 payload, for a fixed CR and date.
function rendered() {
  const payload: SubmitDesignInput = storedSubmitDesignSchema.parse(oldPayload());
  return solutionDesignContract.render(
    payload,
    {
      crNumber: 3,
      crSlug: 'record-a-payment-against-an-invoice',
      crTitle: 'Record a payment against an invoice',
      degraded: false,
      today: '2026-10-11',
    },
    gateContext(),
  );
}

describe('the documents an old-shape design renders', () => {
  it('the same set of documents, at the same paths', () => {
    expect(rendered().map((doc) => [doc.relativePath, doc.artifactType])).toMatchSnapshot();
  });

  it('design.md renders the same', async () => {
    const doc = rendered().find((d) => d.relativePath.endsWith('/design/design.md'));
    if (doc === undefined) throw new Error('no design.md rendered');
    await expect(doc.content).toMatchFileSnapshot(`${GOLDEN}/cr-3.design.md`);
  });

  it('every other document renders the same', async () => {
    for (const doc of rendered()) {
      if (doc.relativePath.endsWith('/design/design.md')) continue;
      // The design's own documents by file name; the decision store's ADRs under `adr.`.
      const file = doc.relativePath.split('/').pop() ?? doc.relativePath;
      const name = doc.relativePath.startsWith('_rogo/decisions/') ? `adr.${file}` : file;
      await expect(doc.content).toMatchFileSnapshot(`${GOLDEN}/cr-3.${name}`);
    }
  });
});
