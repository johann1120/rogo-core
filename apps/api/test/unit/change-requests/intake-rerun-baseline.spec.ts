// The intake baseline of _plans/intake-reruns-and-ask-about-intake.md, Phase 0: taken before that
// plan changed the headless first prompt, the kinds' prompt lines or the gate's rules, so each
// later phase can tell the diffs it meant from the ones it did not.
//
//   0.1 — the headless and the hosted system prompt and first message (the real base prompts under
//         `_docs/prompts`) for a fixed request intake with no proposal and no follow-up. A phase
//         may add a section only when what it adds is present (a last proposal, a follow-up, an
//         owner's shape); with none, these stay byte for byte.
//   0.2 — the gate's findings for a fixed set of proposals: proceed with one and with two change
//         requests, needs_epic with one and with two, and an Epic.
//
// Recorded with UPDATE_BEHAVIOUR_BASELINE=1 (behaviour-baseline/README.md).

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, it } from 'vitest';

import { gateFor } from '../../../src/change-requests/core/cr-intake/gate/index.js';
import { intakeKind } from '../../../src/change-requests/core/cr-intake/kinds/registry.js';
import { nullProposal } from '../../../src/change-requests/core/cr-intake/null-proposals.js';
import { buildIntakePrompt } from '../../../src/change-requests/core/cr-intake/prompt.js';
import { FileIntakePrompts } from '../../../src/change-requests/infrastructure/agents/cr-intake/FileIntakePrompts.js';
import { crOf, edited, gateContext, LEDGERLY, workItemOf } from '../../_helpers/cr-intake.js';
import { pinned, pinnedJson } from '../../fixtures/behaviour-baseline/pinned.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const PROMPTS = new FileIntakePrompts(path.join(REPO_ROOT, '_docs', 'prompts'));

async function promptFor(mode: 'hosted' | 'headless'): Promise<string> {
  const workItem = workItemOf('request');
  const kind = intakeKind('request');
  const prompt = buildIntakePrompt({
    base: await PROMPTS.base(mode),
    kindSection: kind.promptSection(workItem),
    blocks: await Promise.all(kind.blocks.map((name) => PROMPTS.block(name))),
    workItem,
    doneWhen: workItem.doneWhen,
    checkouts: [
      {
        repositoryId: LEDGERLY,
        name: 'ledgerly',
        path: '/data/worktrees/cr-intake/i-1/ledgerly',
        sha: '0123456789abcdef0123456789abcdef01234567',
        areaLines: ['- `invoicing` — Invoices, their lines and their PDFs'],
        instructions: [],
      },
    ],
    carried: [],
    existing: [],
    similarWorkItems: [],
    similarChangeRequests: [],
    epicPlan: null,
  });
  return `# System\n\n${prompt.system}\n# First message\n\n${prompt.first}\n`;
}

describe('the intake prompts, no proposal and no follow-up (0.1)', () => {
  it('headless', async () => {
    pinned('intake-prompts/headless.md', await promptFor('headless'), 'text');
  });

  it('hosted', async () => {
    pinned('intake-prompts/hosted.md', await promptFor('hosted'), 'text');
  });
});

describe('the gate findings for a fixed set of proposals (0.2)', () => {
  it('proceed 1 and 2, needs_epic 1 and 2, an Epic', () => {
    const request = workItemOf('request');
    const epic = workItemOf('epic');
    const proceedOne = nullProposal('one_cr', request);
    const proceedTwo = edited(proceedOne, (p) => {
      p.changeRequests.push({ ...crOf(p, 'C1'), key: 'C2', title: 'A second part', covers: [] });
    });
    const needsEpicTwo = nullProposal('needs_epic', request);
    const needsEpicOne = edited(needsEpicTwo, (p) => {
      p.changeRequests = p.changeRequests.slice(0, 1);
    });
    const anEpic = nullProposal('epic_two_crs', epic);
    const findings = (
      kind: 'request' | 'epic',
      proposal: typeof proceedOne,
    ): { rule: string; where: string; message: string }[] =>
      gateFor(kind)(proposal, gateContext(kind === 'epic' ? epic : request));
    pinnedJson('gate-findings/intake.json', {
      proceed_one: findings('request', proceedOne),
      proceed_two: findings('request', proceedTwo),
      needs_epic_one: findings('request', needsEpicOne),
      needs_epic_two: findings('request', needsEpicTwo),
      epic: findings('epic', anEpic),
    });
  });
});
