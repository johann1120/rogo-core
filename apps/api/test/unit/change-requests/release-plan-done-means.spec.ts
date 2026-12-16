// Who can make a step's doneMeans true (model-step-tools 8.1, 8.2): the plan gate refuses an entry
// the developer cannot honestly finish — a check Rogo runs at the submit (in command form only), a
// required verification script, raw git, scope over Rogo's own records, work outside the sandbox —
// saying which; `classify_done_means` and `performer_of` answer with the same rule.

import type { SubmitReleasePlanInput } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import type { SessionToolContext } from '../../../src/agent-execution/core/ports/session-tools.js';
import { bindEntry } from '../../../src/agent-execution/core/run-tools/RunTools.port.js';
import { submitCommandForms } from '../../../src/change-requests/core/activities/release-plan/done-means.js';
import {
  type ReleasePlanGateContext,
  releasePlanGateFindings,
  releasePlanGateReason,
} from '../../../src/change-requests/core/activities/release-plan/gate.js';
import type { RequiredVerificationFact } from '../../../src/change-requests/core/domain/required-verification-facts.js';
import {
  classifyDoneMeansTool,
  performerOfTool,
} from '../../../src/change-requests/features/agent-tools/planning.js';
import { listingOf } from '../../_helpers/citation-fixtures.js';

const SMOKE: RequiredVerificationFact = {
  name: 'browser-smoke',
  command: 'bash scripts/verification-smoke.sh',
  aliases: ['e2e:smoke', 'scripts/verification-smoke.sh'],
};

function ctx(overrides: Partial<ReleasePlanGateContext> = {}): ReleasePlanGateContext {
  return {
    requirementIds: ['R1'],
    detailedDesignTold: false,
    designFiles: [],
    beyondCodeList: [],
    beyondCodeSource: 'planning_triage',
    riskIds: [],
    planningConditions: [],
    listing: listingOf(['src/existing.ts']),
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    submitCommands: ['pnpm run check', 'pnpm run lint'],
    ...overrides,
  };
}

function plan(doneMeans: string[]): SubmitReleasePlanInput {
  return {
    summary: ['Add the operation end to end.'],
    phases: [
      {
        id: 'P1',
        title: 'Add the operation',
        delivers: ['The whole path from entry point to printed output.'],
        files: [
          { path: 'src/existing.ts', status: 'existing' },
          { path: 'src/existing.spec.ts', status: 'new' },
        ],
        after: [],
        beyondCode: [],
        createsFunctionalAreas: [],
        satisfies: ['R1'],
        steps: [
          {
            id: 'S1',
            title: 'Add the operation',
            does: ['Implement the operation end to end.'],
            files: ['src/existing.ts', 'src/existing.spec.ts'],
            doneMeans,
            after: [],
          },
        ],
      },
    ],
    documentConformance: [],
  };
}

describe('the plan gate refuses a doneMeans the developer cannot finish, saying why', () => {
  it("CR-23's S1: a check Rogo runs at the submit, and scope over Rogo's own records", () => {
    const findings = releasePlanGateFindings(
      plan([
        'pnpm check passes before handover.',
        "The only changed path outside this CR's own record folder is src/existing.ts.",
      ]),
      ctx(),
    );
    expect(findings.map((f) => f.code)).toEqual(['outside_developer_done_means']);
    expect(findings[0]?.reason).toContain('`pnpm check` (a command Rogo runs itself at the submit');
    expect(findings[0]?.reason).toContain("scope over Rogo's own records");
  });

  it("CR-21's S17 and CR-16's S1: work outside the sandbox", () => {
    for (const entry of [
      "CR-16's settlement is shown on a managed copy of prod.",
      'The fixture comes from one local Grok run.',
    ]) {
      expect(releasePlanGateReason(plan([entry]), ctx())).toContain('work outside the sandbox');
    }
  });

  it('raw git and a required script are refused; a submit command only in command form', () => {
    expect(releasePlanGateReason(plan(['git rebase onto main is clean.']), ctx())).toContain(
      'a git operation',
    );
    expect(
      releasePlanGateReason(
        plan(['`pnpm e2e:smoke` passes.']),
        ctx({ requiredVerification: [SMOKE] }),
      ),
    ).toContain('`e2e:smoke` (a required verification script');
    expect(releasePlanGateReason(plan(['`npm run lint` is clean.']), ctx())).toContain(
      '`npm run lint`',
    );
    // A bare word is the developer's statement, never the command.
    expect(
      releasePlanGateReason(
        plan(['Lint clean on the changed files; the operation is exported.']),
        ctx(),
      ),
    ).toBeNull();
  });

  it('every package manager spells a submit script', () => {
    expect(submitCommandForms(['pnpm run lint'])).toEqual(
      expect.arrayContaining(['pnpm lint', 'npm run lint', 'yarn lint', 'bun run lint']),
    );
    expect(submitCommandForms(['make verify'])).toEqual(['make verify']);
  });
});

describe('classify_done_means and performer_of answer with the gate’s rule', () => {
  const facts = {
    doneMeansFacts: () => Promise.resolve({ required: [SMOKE], submitCommands: ['pnpm run lint'] }),
  };
  const CTX = {} as SessionToolContext;

  it('classify_done_means: each entry, its performer and why', async () => {
    const answer = (await bindEntry(classifyDoneMeansTool, facts).handler(
      {
        entries: [
          'The parser rejects an empty line.',
          '`pnpm e2e:smoke` passes.',
          'pnpm lint passes.',
        ],
      },
      CTX,
    )) as { entries: { performer: string; reasons: { reason: string; says: string }[] }[] };
    expect(answer.entries.map((entry) => entry.performer)).toEqual([
      'developer',
      'outside_developer',
      'outside_developer',
    ]);
    expect(answer.entries[1]?.reasons[0]).toMatchObject({ reason: 'required_verification' });
    expect(answer.entries[2]?.reasons[0]).toMatchObject({ reason: 'submit_command' });
  });

  it('performer_of: one entry', async () => {
    expect(
      await bindEntry(performerOfTool, facts).handler({ entry: 'git stash keeps it.' }, CTX),
    ).toMatchObject({ performer: 'outside_developer', reasons: [{ reason: 'raw_git' }] });
  });
});
