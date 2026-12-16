// The high-level design baseline, the intake prompts (_plans/high-level-design/plan.md, Phase 0,
// step 0.4): the Epic rework's first message, as a whole, the same in both modes (hosted,
// headless). `epicReworkKind.promptSection` starts with `epicKind.promptSection`
// (`kinds/epic-rework.ts:14-16`), and the rework's first message carries the plan and the
// rework's own sections, which nothing else pins whole. When it changes on purpose, the golden is
// regenerated with
// `pnpm --filter @rogo/api exec vitest run test/unit/change-requests/high-level-design-intake-prompt-baseline.spec.ts -u`.
//
// The rest of the Phase 0 baseline went in Phase 9 of _plans/faster-check-gates.md: each kind's
// system prompt is the base and its section (high-level-design-block-delivery.spec.ts, on the real
// prompt files), the Epic's and its rework's with the block after it (the same file), and the
// first messages of a request, a tech debt item and an Epic are intake-prompt-baseline.spec.ts's.
//
// Paths are fixed placeholders and the work item is the cr-intake fixture
// (`test/_helpers/cr-intake.ts`); the Epic carries the frozen old-shape plan
// (`test/_helpers/old-shape-epic.ts`) with change request ids in place of its keys, as a stored
// plan holds it.

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { type StoredEpicPlan, storedEpicPlanSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { epicReworkKind } from '../../../src/change-requests/core/cr-intake/kinds/epic-rework.js';
import type {
  IntakeKind,
  IntakeKindName,
} from '../../../src/change-requests/core/cr-intake/kinds/kind.js';
import { intakeKind } from '../../../src/change-requests/core/cr-intake/kinds/registry.js';
import {
  buildIntakePrompt,
  type IntakePromptInput,
  type PromptCheckout,
  type ReworkPromptInput,
} from '../../../src/change-requests/core/cr-intake/prompt.js';
import { FileIntakePrompts } from '../../../src/change-requests/infrastructure/agents/cr-intake/FileIntakePrompts.js';
import { LEDGERLY, LEDGERLY_ADMIN, workItemOf } from '../../_helpers/cr-intake.js';
import { oldShapeEpicProposal } from '../../_helpers/old-shape-epic.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const PROMPT_ROOT = path.join(REPO_ROOT, '_docs', 'prompts');
const GOLDEN = '../../fixtures/change-requests/high-level-design-baseline/intake';

type Mode = 'hosted' | 'headless';

// The change request ids an approved plan holds in place of C1 and C2.
const CR1 = 'e0000000-0000-4000-8000-000000000001';
const CR2 = 'e0000000-0000-4000-8000-000000000002';

function checkoutOf(repositoryId: string, name: string, areaLine: string): PromptCheckout {
  return {
    repositoryId,
    name,
    path: `/checkouts/${name}`,
    sha: '0'.repeat(40),
    areaLines: [areaLine],
    instructions: [],
  };
}

function checkoutsFor(kind: IntakeKindName): PromptCheckout[] {
  const ledgerly = checkoutOf(LEDGERLY, 'ledgerly', '- `invoicing` — Invoices and their lines');
  return kind === 'epic'
    ? [ledgerly, checkoutOf(LEDGERLY_ADMIN, 'ledgerly-admin', '- `admin-reports` — Reports')]
    : [ledgerly];
}

// The frozen old-shape plan as the work items feature stores it: change request ids for keys.
function storedOldPlan(): StoredEpicPlan {
  const proposal = oldShapeEpicProposal({ first: LEDGERLY, second: LEDGERLY_ADMIN });
  const ids = new Map([
    ['C1', CR1],
    ['C2', CR2],
  ]);
  const swap = JSON.stringify(proposal['epicPlan']).replaceAll(
    /"(C\d+)"/g,
    (_match, key: string) => `"${ids.get(key) ?? key}"`,
  );
  return storedEpicPlanSchema.parse(JSON.parse(swap));
}

// The texts of a kind's blocks, as `run.ts` reads them.
async function blocksOf(kind: IntakeKind): Promise<string[]> {
  const prompts = new FileIntakePrompts(PROMPT_ROOT);
  return await Promise.all(kind.blocks.map((name) => prompts.block(name)));
}

async function promptOf(
  kind: IntakeKindName,
  mode: Mode,
  over: Partial<IntakePromptInput> = {},
): Promise<{ system: string; first: string }> {
  const workItem = workItemOf(kind);
  return buildIntakePrompt({
    base: await new FileIntakePrompts(PROMPT_ROOT).base(mode),
    kindSection: intakeKind(kind).promptSection(workItem),
    blocks: await blocksOf(intakeKind(kind)),
    workItem,
    doneWhen: workItem.doneWhen,
    checkouts: checkoutsFor(kind),
    carried: [],
    existing: [],
    similarWorkItems: [],
    similarChangeRequests: [],
    epicPlan: null,
    ...over,
  });
}

describe('0.4 — the Epic rework prompt, as a whole', () => {
  const epic = workItemOf('epic');
  const rework: ReworkPromptInput = {
    reason: 'Refunds go back to the card, not to a credit note.',
    changeRequests: [
      {
        id: CR1,
        displayNumber: 'CR-3',
        repositoryName: 'ledgerly',
        title: 'Refund an invoice',
        where: 'running',
        status: 'implementation',
        brief: 'Refund an invoice in full.',
        documents: [{ path: '_rogo/changes/CR-3/design/design.md', content: 'Credit notes.' }],
      },
      {
        id: CR2,
        displayNumber: 'CR-4',
        repositoryName: 'ledgerly-admin',
        title: 'List the refunds',
        where: 'draft',
        status: 'draft',
        brief: 'The admin lists every refund.',
        documents: [],
      },
    ],
    landed: [
      {
        repositoryName: 'ledgerly',
        commits: [{ sha: 'a'.repeat(40), subject: 'Card refunds', functionalAreas: ['invoicing'] }],
        unknown: null,
      },
      { repositoryName: 'ledgerly-admin', commits: [], unknown: 'could not be read (no checkout)' },
    ],
  };

  const reworkPrompt = async (mode: Mode) =>
    await promptOf('epic', mode, {
      kindSection: epicReworkKind.promptSection(epic),
      blocks: await blocksOf(epicReworkKind),
      epicPlan: storedOldPlan(),
      rework,
    });

  it('the first message, the same in both modes', async () => {
    const hosted = await reworkPrompt('hosted');
    const headless = await reworkPrompt('headless');
    expect(headless.first).toBe(hosted.first);
    await expect(hosted.first).toMatchFileSnapshot(`${GOLDEN}/epic-rework.first.md`);
  });
});
