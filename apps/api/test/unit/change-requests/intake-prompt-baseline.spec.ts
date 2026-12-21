// The intake prompt and brief baseline (_plans/target-chat-and-attachments.md, Phase 0). Taken
// before attachments reach work items and intake (Phase 2.5), so that phase can tell the diffs it
// meant from the ones it did not: for a work item with no attachments, every string here must
// stay byte-for-byte what it is, and the digest must stay the same hash. Update a snapshot only on
// purpose, with the reason written in the phase that does it.
//
//   buildIntakePrompt — the system prompt and the first message, for a request with every part
//                       of the case filled, a tech debt item with nothing beside the work item,
//                       and an Epic carrying its plan
//   renderBrief       — the requirements.md a change request is handed: a request's one change
//                       request, and both of an Epic's (siblings and its part in the Epic)
//   workItemDigest    — the exact hash of a fixed work item, and what moves it and what does not
//
// The work items are the cr-intake fixtures (test/_helpers/cr-intake.ts); the kind sections are
// each kind's own, the base prompt a placeholder (the IntakePrompts port reads it from a file).
//
// Snapshot updated on purpose by _plans/functional-areas/functional-area-hierarchy.md, step 4.4:
// the list of functional areas is now the hierarchy indented, so its heading says how to read it
// ("an indented one is part of the one above it"), and the no-map line says "functional areas".
//
// Snapshot updated on purpose by _plans/high-level-design/plan.md, step 5.4: the Epic's first
// message prints the Null plan as it stands, which now carries `highLevel` (5.3) and a `kind` on
// each component. Nothing else moves.

import { describe, expect, it } from 'vitest';

import { renderBrief } from '../../../src/change-requests/core/cr-intake/brief.js';
import { intakeKind } from '../../../src/change-requests/core/cr-intake/kinds/registry.js';
import { nullProposal } from '../../../src/change-requests/core/cr-intake/null-proposals.js';
import {
  buildIntakePrompt,
  type IntakePromptInput,
} from '../../../src/change-requests/core/cr-intake/prompt.js';
import { workItemDigest } from '../../../src/change-requests/core/cr-intake/run.js';
import type { ChangeRequestSummary } from '../../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import type { WorkItemForIntake } from '../../../src/work-tracking/core/ports/WorkItemReader.port.js';
import {
  LEDGERLY,
  LEDGERLY_ADMIN,
  planOf,
  repositoryNames,
  workItemOf,
} from '../../_helpers/cr-intake.js';

const BASE = 'You are the intake analyst.\n\n(base prompt)\n';

// A change request of the ledgerly repository as the gateway summarises it.
function summary(over: {
  number: number;
  title: string;
  status: ChangeRequestSummary['status'];
}): ChangeRequestSummary {
  return {
    projection: { generation: 0, seq: 1, updatedAt: new Date(0).toISOString() },
    unreadable: null,
    id: `e0000000-0000-4000-8000-${String(over.number).padStart(12, '0')}`,
    number: over.number,
    displayNumber: `CR-${String(over.number)}`,
    repositoryId: LEDGERLY,
    repositoryName: 'ledgerly',
    title: over.title,
    status: over.status,
    state: null,
    stage: null,
    waitingForYou: false,
    prUrl: null,
    completedAt: null,
    updatedAt: '2026-09-27T10:00:00.000Z',
    startedBy: null,
  };
}

function promptOf(
  workItem: WorkItemForIntake,
  over: Partial<IntakePromptInput> = {},
): { system: string; first: string } {
  const kind = workItem.kind;
  if (kind === 'initiative') throw new Error('an Initiative is never a source');
  return buildIntakePrompt({
    base: BASE,
    kindSection: intakeKind(kind).promptSection(workItem),
    workItem,
    doneWhen: workItem.doneWhen,
    checkouts: [],
    carried: [],
    existing: [],
    similarWorkItems: [],
    similarChangeRequests: [],
    epicPlan: null,
    ...over,
  });
}

describe('buildIntakePrompt, for a work item with no attachments', () => {
  it('a request with every part of the case', () => {
    const workItem = workItemOf('request');
    const prompt = promptOf(workItem, {
      checkouts: [
        {
          repositoryId: LEDGERLY,
          name: 'ledgerly',
          path: '/data/worktrees/cr-intake/i-1/ledgerly',
          sha: '0123456789abcdef0123456789abcdef01234567',
          areaLines: ['- `invoicing` — Invoices, their lines and their PDFs', '- `auth` — Sign-in'],
          instructions: ['Read docs/invoices.md before proposing a change to the PDF.'],
        },
      ],
      carried: [
        {
          id: 'D1',
          decision: 'Where the VAT number goes',
          chosen: 'Under the address',
          reason: 'The form',
        },
      ],
      existing: [
        summary({ number: 7, title: 'VAT number field on the customer', status: 'completed' }),
      ],
      similarWorkItems: [
        { id: 'x', displayNumber: 'RQ-11', title: 'VAT on invoices', status: 'todo' },
      ],
      similarChangeRequests: [
        summary({ number: 9, title: 'Invoice footer', status: 'implementation' }),
      ],
    });
    expect(prompt.system).toMatchSnapshot('system');
    expect(prompt.first).toMatchSnapshot('first');
  });

  it('a tech debt item with nothing beside the work item: no map, no reporter, no others', () => {
    const workItem = workItemOf('tech_debt', { reporter: null, otherRepositories: [] });
    const prompt = promptOf(workItem, {
      doneWhen: [],
      checkouts: [
        {
          repositoryId: LEDGERLY,
          name: 'ledgerly',
          path: '/data/worktrees/cr-intake/i-2/ledgerly',
          sha: 'f'.repeat(40),
          areaLines: [],
          instructions: [],
        },
      ],
    });
    expect(prompt.system).toMatchSnapshot('system');
    expect(prompt.first).toMatchSnapshot('first');
  });

  it('an Epic carrying its plan as it stands', () => {
    const workItem = workItemOf('epic');
    const plan = planOf(nullProposal('epic_two_crs', workItem));
    const prompt = promptOf(workItem, {
      checkouts: [
        {
          repositoryId: LEDGERLY,
          name: 'ledgerly',
          path: '/c/ledgerly',
          sha: 'b'.repeat(40),
          areaLines: ['- `invoicing` — Invoicing'],
          instructions: [],
        },
        {
          repositoryId: LEDGERLY_ADMIN,
          name: 'ledgerly-admin',
          path: '/c/ledgerly-admin',
          sha: 'c'.repeat(40),
          areaLines: ['- `admin-reports` — Reports'],
          instructions: [],
        },
      ],
      epicPlan: plan,
    });
    expect(prompt.system).toMatchSnapshot('system');
    expect(prompt.first).toMatchSnapshot('first');
  });
});

describe('renderBrief, for a work item with no attachments', () => {
  it("a request's one change request", () => {
    const workItem = workItemOf('request');
    const proposal = nullProposal('one_cr', workItem);
    const key = proposal.changeRequests[0]?.key ?? '';
    expect(renderBrief({ workItem, proposal, key, repositoryNames })).toMatchSnapshot();
  });

  it("each of an Epic's two, with its siblings and its part in the Epic", () => {
    const workItem = workItemOf('epic');
    const proposal = nullProposal('epic_two_crs', workItem);
    for (const cr of proposal.changeRequests) {
      expect(renderBrief({ workItem, proposal, key: cr.key, repositoryNames })).toMatchSnapshot(
        cr.key,
      );
    }
  });
});

// Phase 2.5 rewrites `![name](attachment:<id>)` only; every other Markdown in the work item's
// words reaches the prompt and the brief exactly as typed.
describe("the work item's Markdown, in the prompt and the brief", () => {
  const MARKDOWN =
    'See ![the screen](https://example.com/shot.png) and [the ticket](https://example.com/t/1).\n\n' +
    '```\nconst total = 10.01;\n```\n\n**Bold**, _italics_ and `code`.';

  it('passes through verbatim', () => {
    const workItem = workItemOf('bug', {
      sections: [{ label: 'What happened', text: MARKDOWN }],
    });
    const { first } = promptOf(workItem);
    expect(first).toContain(`### What happened\n\n${MARKDOWN}\n\n### Done when`);
    const proposal = nullProposal('one_cr', workItem);
    const brief = renderBrief({
      workItem,
      proposal,
      key: proposal.changeRequests[0]?.key ?? '',
      repositoryNames,
    });
    expect(brief).toContain(`### What happened\n\n${MARKDOWN}\n\n### Done when`);
    expect(workItemDigest(workItem)).toBe(
      'd5b2bba25a49d935f8db4974f099c7ce9d17ba8aefc2ece12626b71bb92b0b29',
    );
  });
});

describe('workItemDigest, for a work item with no attachments', () => {
  it('is this exact hash for the request fixture', () => {
    expect(workItemDigest(workItemOf('request'))).toBe(
      'c7840fe6417dbeb2d7e561bb962fb0721f4ce70238f617133abfd51f6ffebff7',
    );
  });

  it('reads the sections, the "Done when" lines and the repository ids, and nothing else', () => {
    const base = workItemOf('epic');
    const digest = workItemDigest(base);
    // Not read: the title, the form's settled facts, the reporter, the areas, the other
    // repositories, the repositories' names, and the order the repositories come in.
    for (const over of [
      { title: 'Another title' },
      { settled: [] },
      { reporter: null },
      { functionalAreas: [] },
      { otherRepositories: [] },
      { updatedAt: '2030-01-01T00:00:00.000Z' },
      { repositories: base.repositories.map((r) => ({ ...r, name: `${r.name}-renamed` })) },
      { repositories: base.repositories.toReversed() },
    ] satisfies Partial<WorkItemForIntake>[]) {
      expect(workItemDigest(workItemOf('epic', over))).toBe(digest);
    }
    // Read: a section's words, a "Done when" line, a repository more or less.
    for (const over of [
      { sections: [{ label: 'Goal', text: 'Something else.' }] },
      { doneWhen: base.doneWhen.slice(1) },
      { repositories: base.repositories.slice(1) },
    ] satisfies Partial<WorkItemForIntake>[]) {
      expect(workItemDigest(workItemOf('epic', over))).not.toBe(digest);
    }
  });
});
