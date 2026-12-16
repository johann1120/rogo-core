// The settings-registry baseline, the contracts a setting will touch
// (_plans/settings-registry/settings-registry.md, step 0.1). Taken before any of the plan's
// changes, so each later phase can tell the diffs it meant from the ones it did not: a phase
// lists its intended diffs (0.4), and any other change here is a bug. Update a pin only on
// purpose, with the reason written in the phase that does it.
//
// Per contract in CONTRACTS, as today's code has it:
//
//   - its output-schema section exactly as the prompt shows it (`outputSchemaSection`), tool and
//     file mode — unless another baseline already snapshots it (`sectionPinnedBy`)
//   - each cap a setting will drive, read out of that section's JSON schema (tool and file mode)
//     and out of the input schema the submit tool publishes in `tools/list`
//
// What the submit schema does at each default cap (accepts it, refuses one more) and the fixed
// ceiling every stored-data reader holds (decision 5 / 1.4a) are held by settings-caps.spec.ts,
// beside the frozen-value cases; a person's rejection reading back is held there too.
//
// Held elsewhere and also part of this baseline: review-panels-contract-baseline.spec.ts (the
// review contracts' tool-mode sections), advertised-submit-shape.spec.ts (the "At most N
// characters across all entries together" note in cr_review@1's published `comments` and
// `description`), submit-gate-caps.spec.ts (the review gate's total across several entries).
//
// Adding a contract is one more CONTRACTS entry; a new `toMatchSnapshot` entry is written on the
// first run.
//
// The first intentional change to these pins is 5.1 (the CR-3 cap, 0.4): the release plan step's
// `does` cap becomes the setting `planning.step.maxDoesEntries`, which drives the
// submit schema, the advertised tool schema and the prompt, and every stored reader of a plan
// gets a fixed ceiling at least as high as the setting's declared maximum. 5.2a does the same
// for the final review's `SUBMIT_REVIEW_GATE_CAPS`.
//
// Changed on purpose so far (0.4's list, entries 1 and 3): 5.1 and 5.2a's schema half moved the
// stored readers to their fixed ceilings. The CONTRACTS pins and the snapshot did not move: the
// default caps — what the contracts register — are today's.
//
// developer-loop-speed-and-judge-convergence 5.3: release_plan@1's output-schema section (tool
// and file mode) gains a step's optional `verifiedBy: { specs }`. No cap moves.

import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as z4mini from 'zod/v4-mini';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { outputSchemaSection } from '../../../src/change-requests/core/structured-contract/index.js';
import { listStructuredContracts } from '../../../src/change-requests/core/structured-contract/registry.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

// ── The table ────────────────────────────────────────────────────────────────

type CapKeyword = 'maxItems' | 'minItems' | 'maxLength' | 'minLength' | 'maximum' | 'minimum';

interface SettingCap {
  // The setting this cap becomes, as the plan names it.
  setting: string;
  // The plan step that changes it on purpose.
  changedBy: string;
  // JSON pointer to the field's node in the contract's JSON schema (the same path in the
  // section's tool and file modes and in the published tool input schema).
  pointer: string;
  keyword: CapKeyword;
  // Today's value. Pinned in the section (both modes) and the published tool schema.
  today: number;
}

interface ContractBaseline {
  contract: string;
  caps: SettingCap[];
  // A baseline that already snapshots this contract's full output-schema section; reused, not
  // snapshotted twice (review-panels-contract-baseline.spec.ts holds design_review@1,
  // plan_review@1, code_review@1 and cr_review@1 in tool mode).
  sectionPinnedBy?: string;
}

const DOES_SETTING = 'planning.step.maxDoesEntries';

const REVIEW_COMMENTS_SETTING = 'review-and-ship.submitReviewGateCaps.comments';
const REVIEW_DESCRIPTION_SETTING = 'review-and-ship.submitReviewGateCaps.description';

const CONTRACTS: ContractBaseline[] = [
  {
    contract: 'release_plan@1',
    caps: [
      // settings-registry 0.1: today a step's `does` is a summary plus up to 3 actions, 4 in all
      // (`release-plan.ts:38-43`). 5.1 changes it on purpose: the cap becomes the setting.
      {
        setting: DOES_SETTING,
        changedBy: '5.1',
        pointer: '/properties/phases/items/properties/steps/items/properties/does',
        keyword: 'maxItems',
        today: 4,
      },
    ],
  },
  {
    contract: 'cr_review@1',
    sectionPinnedBy: 'review-panels-contract-baseline.spec.ts',
    caps: [
      // settings-registry 0.1: `SUBMIT_REVIEW_GATE_CAPS` (`cr-review.ts:47`) caps each `comments`
      // entry and their total at 4000 today. 5.2a changes it on purpose: the cap becomes the
      // setting.
      {
        setting: REVIEW_COMMENTS_SETTING,
        changedBy: '5.2a',
        pointer: '/properties/comments/items',
        keyword: 'maxLength',
        today: 4000,
      },
      // settings-registry 0.1: the same constant caps each issue `description` entry and their
      // total at 2000 today. 5.2a changes it on purpose: the cap becomes the setting.
      {
        setting: REVIEW_DESCRIPTION_SETTING,
        changedBy: '5.2a',
        pointer: '/properties/issues/items/properties/description/items',
        keyword: 'maxLength',
        today: 2000,
      },
    ],
  },
];

// ── Helpers ──────────────────────────────────────────────────────────────────

registerActivityContracts();

function contractOf(id: string) {
  const contract = listStructuredContracts().find((c) => c.id === id);
  if (contract === undefined) throw new Error(`no contract ${id}`);
  return contract;
}

// The JSON schema the section prints between its ```json fences.
function sectionSchema(section: string): unknown {
  const match = /```json\n([\s\S]*?)\n```/.exec(section);
  if (match?.[1] === undefined) throw new Error('no json block in the section');
  return JSON.parse(match[1]) as unknown;
}

// RFC 6901 pointer, enough of it for property names without `/` or `~`.
function at(node: unknown, pointer: string): Record<string, unknown> {
  let current: unknown = node;
  for (const part of pointer.split('/').slice(1)) {
    if (current === null || typeof current !== 'object') {
      throw new Error(`${pointer}: nothing at ${part}`);
    }
    current = Reflect.get(current, part) as unknown;
  }
  if (current === null || typeof current !== 'object') throw new Error(`${pointer}: not a node`);
  return current as Record<string, unknown>;
}

// Exactly what the MCP SDK publishes in `tools/list` for a raw shape (`toJsonSchemaCompat` →
// zod-mini's `toJSONSchema`, draft-7, input side) — as advertised-submit-shape.spec.ts reads it.
function publishedSubmitSchema(id: string): unknown {
  const contract = contractOf(id);
  const config = contract.buildTools({
    worktreePath: '/work/tree',
    crDocsDir: '/work/tree/_rogo/change-requests/CR-1-x',
    activityRecordId: 'ar-1',
    changeRequestId: 'cr-1',
    phaseId: null,
    planPhaseId: null,
    persister: new FakeArtifactPersister(createInMemoryStore()),
    priorOutputs: {},
  });
  const submit = config.sessionTools.tools.find((t) => t.name === contract.submitTool);
  if (submit === undefined) throw new Error(`${id} builds no ${contract.submitTool}`);
  return z4mini.toJSONSchema(z.object(submit.inputSchema), { target: 'draft-7', io: 'input' });
}

// ── The pins ─────────────────────────────────────────────────────────────────

const MODES = ['tool', 'file'] as const;

for (const { contract: id, caps, sectionPinnedBy } of CONTRACTS) {
  describe(`${id}, as the settings registry finds it (settings-registry 0.1)`, () => {
    const contract = contractOf(id);

    for (const mode of MODES) {
      if (sectionPinnedBy === undefined || mode === 'file') {
        it(`output-schema section, ${mode} mode, as the prompt shows it`, () => {
          expect(outputSchemaSection(contract, mode)).toMatchSnapshot();
        });
      }
    }

    for (const cap of caps) {
      describe(`${cap.pointer} ${cap.keyword} — ${cap.setting}, changed on purpose by ${cap.changedBy}`, () => {
        for (const mode of MODES) {
          it(`is ${String(cap.today)} in the section, ${mode} mode`, () => {
            const node = at(sectionSchema(outputSchemaSection(contract, mode)), cap.pointer);
            expect(node[cap.keyword]).toBe(cap.today);
          });
        }

        it(`is ${String(cap.today)} in the submit tool's published input schema`, () => {
          const node = at(publishedSubmitSchema(id), cap.pointer);
          expect(node[cap.keyword]).toBe(cap.today);
        });
      });
    }
  });
}
