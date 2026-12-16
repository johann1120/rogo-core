// The repository-documents prompt block: one snapshot per delivery tier,
// the truncation line, the waiver line, instruction precedence.

import type { CompiledDocument } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { documentDigest } from '../../../src/governance/core/document-driven-governance/compile.js';
import type {
  DocumentProfile,
  DocumentProfileEntry,
} from '../../../src/governance/core/document-driven-governance/profile.js';
import {
  renderDocumentsSection,
  renderObligationList,
} from '../../../src/governance/core/document-driven-governance/render.js';
import { ledgerDeliveredTo } from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import { obligationLedgerFor } from '../../../src/governance/core/obligation-ledger/ledger.js';

function entry(overrides: Partial<DocumentProfileEntry>): DocumentProfileEntry {
  const id = overrides.id ?? 'rule.logger-only';
  const base: CompiledDocument = {
    id,
    title: 'Runtime output goes through the logger',
    description: 'All runtime output uses the project logger.',
    kind: 'rule',
    status: 'active',
    concerns: ['logging'],
    activities: { coder: 'Route every message through the logger.' },
    excludeActivities: [],
    functionalAreas: [],
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity: 'blocking',
    modality: 'must',
    evidence: 'cite_file',
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: `_rogo/rules/${id}.md`,
    body: '## Statement\n\nAll output goes through the logger.\n\n## Why\n\nCapture and filtering.',
    bodySections: [
      { heading: 'Statement', content: 'All output goes through the logger.' },
      { heading: 'Why', content: 'Capture and filtering.' },
    ],
    statement: 'All output goes through the logger.',
    digest: documentDigest(id, 'All output goes through the logger.', 'blocking', 'must'),
  };
  return { ...base, matchedBy: ['developer'], ...overrides };
}

function profile(entries: DocumentProfileEntry[]): DocumentProfile {
  return { schemaVersion: 1, profileDigest: 'abcd1234abcd1234', warnings: [], entries };
}

describe('renderDocumentsSection', () => {
  it('renders nothing at all for an empty profile', () => {
    expect(renderDocumentsSection(profile([]), 'developer', 'coder')).toBeNull();
  });

  it('inline tier: full body, instruction verbatim, severity group, waiver line — snapshot', () => {
    expect(
      renderDocumentsSection(profile([entry({})]), 'developer', 'coder'),
    ).toMatchInlineSnapshot(`
      "## Repository documents

      ### Must hold (blocking)

      Your submission answers each of these, obligation by obligation — see "Obligations you answer" below.

      **rule.logger-only — Runtime output goes through the logger** (\`_rogo/rules/rule.logger-only.md\`)
      Scope: none — it applies wherever it is delivered, so \`not_applicable\` is refused: state how it holds, or waive it.
      > Route every message through the logger.

      ## Statement

      All output goes through the logger.

      ## Why

      Capture and filtering.

      ### Obligations you answer

      Your \`documentConformance\` answers every \`must\` and \`explain\` obligation below: one row per document, \`status: holds\` with one entry in \`items\` per obligation — \`{ n, status, locator | reason }\`, n being the number after \`#\` in its id.
      - \`must\`: \`holds\` with the locator its evidence kind asks for, or \`not_applicable\` with a reason. Never \`not_followed\` — if a must cannot hold, waive its document.
      - \`explain\`: \`holds\` with the locator, or \`not_followed\` / \`not_applicable\` with your reason.
      - \`guideline\`: listed for you; nothing is owed.
      A locator is ONE thing, of the evidence kind its line names: \`cite_file\` — one repo-root-relative path (\`path\`, \`path:line\`, or \`path#Heading\` for one section of a document) that exists; \`name_test\` — \`path — test name\`: the test file, then the exact title of the \`it\` / \`test\` that proves it; \`quote_line\` — \`path:line — the quoted line\`. A line with no evidence kind needs no locator.
      A whole document may instead be \`waived\` citing an ACCEPTED decision, or \`not_applicable\` with a reason when it is scoped and this change is outside its scope — either covers its items. A document whose only obligation is \`#1\` may be answered by its row alone (\`holds\` + locator). Every reviewer of your work attests these same answers.

      List \`5ded54ebb18c17fa\` — 1 obligation(s): 1 must · 0 explain · 0 guideline.

      - \`rule.logger-only#1\` [must · evidence cite_file] All output goes through the logger."
    `);
  });

  it('summary tier: the binding statement, not the body — snapshot', () => {
    const doc = entry({ delivery: 'summary', severity: 'advisory' });
    expect(renderDocumentsSection(profile([doc]), 'developer', 'coder')).toMatchInlineSnapshot(`
      "## Repository documents

      ### Should hold (advisory)

      Follow unless you say why not — answer each of their obligations below (holds, or not_followed with your reason).

      **rule.logger-only — Runtime output goes through the logger** (\`_rogo/rules/rule.logger-only.md\`)
      > Route every message through the logger.

      All output goes through the logger.

      Its full text: \`document\` with id \`rule.logger-only\`.

      ### Obligations you answer

      Your \`documentConformance\` answers every \`must\` and \`explain\` obligation below: one row per document, \`status: holds\` with one entry in \`items\` per obligation — \`{ n, status, locator | reason }\`, n being the number after \`#\` in its id.
      - \`must\`: \`holds\` with the locator its evidence kind asks for, or \`not_applicable\` with a reason. Never \`not_followed\` — if a must cannot hold, waive its document.
      - \`explain\`: \`holds\` with the locator, or \`not_followed\` / \`not_applicable\` with your reason.
      - \`guideline\`: listed for you; nothing is owed.
      A locator is ONE thing, of the evidence kind its line names: \`cite_file\` — one repo-root-relative path (\`path\`, \`path:line\`, or \`path#Heading\` for one section of a document) that exists; \`name_test\` — \`path — test name\`: the test file, then the exact title of the \`it\` / \`test\` that proves it; \`quote_line\` — \`path:line — the quoted line\`. A line with no evidence kind needs no locator.
      A whole document may instead be \`waived\` citing an ACCEPTED decision, or \`not_applicable\` with a reason when it is scoped and this change is outside its scope — either covers its items. A document whose only obligation is \`#1\` may be answered by its row alone (\`holds\` + locator). Every reviewer of your work attests these same answers.

      List \`12bba7c5eb32aa75\` — 1 obligation(s): 0 must · 1 explain · 0 guideline.

      - \`rule.logger-only#1\` [explain · evidence cite_file] All output goes through the logger."
    `);
  });

  it('reference tier: description only — snapshot', () => {
    const doc = entry({
      id: 'ref.notes',
      delivery: 'reference',
      severity: 'info',
      modality: undefined,
      kind: 'reference',
      statement: '',
      activities: { analyst: 'Background only.' },
    });
    expect(
      renderDocumentsSection(profile([doc]), 'request_intake', 'analyst'),
    ).toMatchInlineSnapshot(`
      "## Repository documents

      ### Background (info)

      Context only; nothing to enforce.

      **ref.notes — Runtime output goes through the logger** (\`_rogo/rules/ref.notes.md\`)
      > Background only.

      All runtime output uses the project logger.

      Its full text: \`document\` with id \`ref.notes\`.

      ### Obligations you answer

      List \`e3b0c44298fc1c14\` — 0 obligation(s): 0 must · 0 explain · 0 guideline. Nothing to answer: no document above carries an obligation."
    `);
  });

  it('exact type key beats role key; concern-only match gets the generic line', () => {
    const both = entry({
      activities: { developer: 'By type.', coder: 'By role.' },
    });
    expect(renderDocumentsSection(profile([both]), 'developer', 'coder')).toContain('> By type.');

    const roleOnly = entry({ activities: { coder: 'By role.' } });
    expect(renderDocumentsSection(profile([roleOnly]), 'developer', 'coder')).toContain(
      '> By role.',
    );

    const concernOnly = entry({ activities: { designer: 'Not for you.' } });
    expect(renderDocumentsSection(profile([concernOnly]), 'developer', 'coder')).toContain(
      '> This must hold — cite where.',
    );
  });

  // architecture-base-documents 1.5: no delivery cap, so nothing is ever "not shown".
  it('renders nothing for a profile that delivers nothing, and never a not-shown line', () => {
    expect(renderDocumentsSection(profile([]), 'developer', 'coder')).toBeNull();
    const rendered = renderDocumentsSection(profile([entry({})]), 'developer', 'coder');
    expect(rendered).not.toContain('Not shown');
  });

  it('never prints the digest', () => {
    const rendered = renderDocumentsSection(profile([entry({})]), 'developer', 'coder');
    expect(rendered).not.toContain('abcd1234abcd1234');
    expect(rendered).not.toContain(entry({}).digest);
  });
});

// review-gate-robustness 4b — the claims a reviewer owes nothing for are said
// outright, in the same block, on both hosts (one renderer).
describe('producer claims on documents not delivered', () => {
  const notDelivered = [
    { activityType: 'release_planner', documentId: 'arch.onion-layers' },
    { activityType: 'release_planner', documentId: 'rule.run-check-before-done' },
  ];

  it('lists them as not attested — not delivered to you', () => {
    const rendered = renderDocumentsSection(
      { ...profile([entry({})]), claimsNotDelivered: notDelivered },
      'plan_review_l2',
      'reviewer',
    );
    expect(rendered).toContain('not attested — not delivered to you');
    expect(rendered).toContain('`release_planner:arch.onion-layers`');
    expect(rendered).toContain('`release_planner:rule.run-check-before-done`');
  });

  it('renders even when nothing else was delivered', () => {
    const rendered = renderDocumentsSection(
      { ...profile([]), claimsNotDelivered: notDelivered },
      'plan_review_l2',
      'reviewer',
    );
    expect(rendered).toContain('Producer claims you do not attest');
  });

  it('says nothing when every claim was delivered', () => {
    expect(renderDocumentsSection(profile([entry({})]), 'developer', 'coder')).not.toContain(
      'Producer claims',
    );
  });
});

// The claims a reviewer owes, named — and "none" said outright: cr:test CR-3's
// final reviewer, shown no producer rows, attested rows it found in the
// worktree and was refused for each, for 21 minutes.
describe('producer claims the reviewer attests', () => {
  it('names each owed claim', () => {
    const rendered = renderDocumentsSection(
      {
        ...profile([entry({})]),
        claimsOwed: [{ activityType: 'release_planner', documentId: 'rule.logger-only' }],
      },
      'plan_review_l2',
      'reviewer',
    );
    expect(rendered).toContain('### Producer claims you attest');
    expect(rendered).toContain('`release_planner:rule.logger-only`');
  });

  it('says to submit an empty upstreamConformance when none reached the reviewer', () => {
    const rendered = renderDocumentsSection(
      { ...profile([]), claimsOwed: [] },
      'cr_reviewer',
      'reviewer',
    );
    expect(rendered).toContain('Submit `upstreamConformance: []`');
  });

  it('says nothing about attestation to an activity that does not attest', () => {
    expect(renderDocumentsSection(profile([entry({})]), 'developer', 'coder')).not.toContain(
      'Producer claims you attest',
    );
  });

  // pipeline-efficiency #1: the gate refuses `not_applicable` for a document
  // scoped by nothing, and the prompt used to invite one for any document that
  // "does not apply". The scope is what decides it, so each blocking entry
  // shows its own.
  it('shows a blocking document its scope, and says when not_applicable is possible', () => {
    const scoped = entry({
      id: 'rule.auth-on-every-route',
      paths: ['server/**/routes.ts'],
      functionalAreas: ['api'],
      requestKinds: ['feature'],
    });
    const text = renderDocumentsSection(profile([scoped]), 'developer', 'coder') ?? '';
    expect(text).toContain(
      'Scope: paths `server/**/routes.ts`; areas `api`; request kinds `feature` — `not_applicable` only when this change is outside that scope.',
    );
  });

  it('shows no scope line on an advisory document, which owes no row', () => {
    const advisory = entry({ severity: 'advisory', modality: 'should' });
    expect(renderDocumentsSection(profile([advisory]), 'developer', 'coder')).not.toContain(
      'Scope:',
    );
  });
});

// From a list's headline to the end of its block.
function listBlock(text: string, heading: string): string {
  const start = text.indexOf('List `', text.indexOf(heading));
  const end = text.indexOf('\n\n#', start);
  return end === -1 ? text.slice(start) : text.slice(start, end);
}

// design-review-convergence 7.2 / 7.7 — the doer is shown its list, and every reviewer of it is
// shown the list the doer stamped: the same headline and lines, byte for byte, through the one
// renderer. The ids carry the document's own numbers and every line its level.
describe('the obligation list, identical for doer and reviewer', () => {
  const checklist = entry({
    id: 'check.side-effects',
    kind: 'checklist',
    modality: undefined,
    sourceFile: '_rogo/checklists/side-effects.md',
    body: [
      '## Items',
      '',
      '1. [must] **What it writes.** The operation and where its effect lands.',
      '2. [explain] **Retry identity.** The key that makes a second attempt the same write.',
      '3. [guideline] **Naming.** Name the operation after what it writes.',
    ].join('\n'),
    activities: { designer: 'Walk every item.', reviewer: 'Attest every item.' },
  });
  const doerProfile = profile([entry({}), checklist]);
  const ledger = obligationLedgerFor(doerProfile.entries);
  const reviewerProfile: DocumentProfile = {
    ...profile([]),
    rowsOwed: false,
    ledgersOwed: [{ activityType: 'solution_architect', ledger }],
  };
  const doer = renderDocumentsSection(doerProfile, 'solution_architect', 'designer') ?? '';
  const reviewer = renderDocumentsSection(reviewerProfile, 'design_review_l1', 'reviewer') ?? '';

  it('numbers every obligation by its id, with its level and evidence kind', () => {
    expect(renderObligationList(ledger)).toBe(
      [
        `List \`${ledger.digest}\` — 4 obligation(s): 2 must · 1 explain · 1 guideline.`,
        '',
        '- `rule.logger-only#1` [must · evidence cite_file] All output goes through the logger.',
        '- `check.side-effects#1` [must · evidence cite_file] **What it writes.** The operation and where its effect lands.',
        '- `check.side-effects#2` [explain · evidence cite_file] **Retry identity.** The key that makes a second attempt the same write.',
        '- `check.side-effects#3` [guideline] **Naming.** Name the operation after what it writes.',
      ].join('\n'),
    );
  });

  it("the reviewer's rendering of the producer's list is byte-identical to the doer's", () => {
    const doerList = listBlock(doer, '### Obligations you answer');
    const reviewerList = listBlock(reviewer, '#### solution_architect');
    expect(doerList).toBe(renderObligationList(ledger));
    expect(reviewerList).toBe(doerList);
  });

  it('each role is told what to do with it', () => {
    expect(doer).toContain('### Obligations you answer');
    expect(doer).not.toContain('### Obligations you attest');
    expect(reviewer).toContain('### Obligations you attest');
    expect(reviewer).not.toContain('### Obligations you answer');
    expect(reviewer).toContain('A blocking finding names the obligation it fails');
  });

  // in-session-doer-validation 9.2: a reviewer delivered only part of the producer's documents —
  // a phase's code review, the design's list — is shown that part, and the rest named.
  it("a reviewer is shown the delivered part of the producer's list, the rest named", () => {
    const narrowed = ledgerDeliveredTo(ledger, new Set(['check.side-effects']));
    const text =
      renderDocumentsSection(
        {
          ...profile([checklist]),
          rowsOwed: false,
          ledgersOwed: [
            {
              activityType: 'solution_architect',
              ledger: narrowed,
              notDelivered: ['rule.logger-only'],
            },
          ],
        },
        'code_review_l1',
        'reviewer',
      ) ?? '';
    expect(listBlock(text, '#### solution_architect')).toBe(
      [
        `List \`${narrowed.digest}\` — 3 obligation(s): 1 must · 1 explain · 1 guideline.`,
        '',
        '- `check.side-effects#1` [must · evidence cite_file] **What it writes.** The operation and where its effect lands.',
        '- `check.side-effects#2` [explain · evidence cite_file] **Retry identity.** The key that makes a second attempt the same write.',
        '- `check.side-effects#3` [guideline] **Naming.** Name the operation after what it writes.',
        '',
        "Also on solution_architect's list, on documents not delivered to you — you owe no `upstreamConformance` row for them: `rule.logger-only`.",
      ].join('\n'),
    );
    // Delivered whole: no such line.
    expect(reviewer).not.toContain('not delivered to you');
  });

  // in-session-doer-validation 9.2 with Phase 2: a reviewer of code is shown the producer's list
  // past what the producer answered in its own work, and those obligations named.
  it("a reviewer of code is told which of the producer's obligations were answered in its work", () => {
    const narrowed = ledgerDeliveredTo(ledger, new Set(['rule.logger-only']));
    const text =
      renderDocumentsSection(
        {
          ...profile([entry({})]),
          rowsOwed: false,
          ledgersOwed: [
            {
              activityType: 'solution_architect',
              ledger: narrowed,
              notDelivered: ['check.side-effects'],
              answeredInWork: ['rule.logger-only#2'],
            },
          ],
        },
        'code_review_l1',
        'reviewer',
      ) ?? '';
    expect(listBlock(text, '#### solution_architect').split('\n').slice(-3)).toEqual([
      "Also on solution_architect's list, on documents not delivered to you — you owe no `upstreamConformance` row for them: `check.side-effects`.",
      '',
      "Also on solution_architect's list, answered in solution_architect's own work, not in the code under review — you owe no `upstreamConformance` row for them: `rule.logger-only#2`.",
    ]);
    expect(reviewer).not.toContain('answered in solution_architect');
  });

  // in-session-doer-validation 6.3: the independent judge's calls on the producer's answers follow
  // its list — the list itself stays the doer's, byte for byte — each with the judge's sentence and
  // quote, bounded, and the producer's reply kept apart.
  it("marks the answers the judge called contradicts or unsupported after the producer's list", () => {
    const long = 'x'.repeat(310);
    const judged: DocumentProfile = {
      ...reviewerProfile,
      ledgersOwed: [
        {
          activityType: 'solution_architect',
          ledger,
          judgeCalls: [
            {
              obligationId: 'rule.logger-only#1',
              call: 'contradicts',
              sentence: 'The cited file writes to stdout directly.',
              quote: 'process.stdout.write(line)',
              reply: 'that is the logger itself',
              dropped: false,
            },
            {
              obligationId: 'check.side-effects#1',
              call: 'unsupported',
              sentence: long,
              quote: null,
              reply: null,
              dropped: true,
            },
          ],
        },
      ],
    };
    const text = renderDocumentsSection(judged, 'design_review_l1', 'reviewer') ?? '';
    expect(listBlock(text, '#### solution_architect')).toBe(
      [
        renderObligationList(ledger),
        '',
        "An independent judge read solution_architect's cited evidence and did not find it meets these — check them hardest. A `confirmed` on a `contradicts` must give your reason: why the answer holds anyway.",
        '- `rule.logger-only#1` judged **contradicts** — "The cited file writes to stdout directly.", quoting "process.stdout.write(line)"; the producer replied "that is the logger itself"',
        `- \`check.side-effects#1\` judged **unsupported** — "${'x'.repeat(299)}…" (never shown to the producer)`,
      ].join('\n'),
    );
    // No calls: no such block.
    expect(reviewer).not.toContain('An independent judge');
  });

  it('a doer delivered no obligation is told there is nothing to answer', () => {
    const reference = entry({
      id: 'ref.notes',
      kind: 'reference',
      severity: 'info',
      modality: undefined,
      statement: '',
      delivery: 'reference',
    });
    const text = renderDocumentsSection(profile([reference]), 'developer', 'coder') ?? '';
    expect(text).toContain('0 obligation(s): 0 must · 0 explain · 0 guideline. Nothing to answer');
    expect(text).not.toContain('Your `documentConformance` answers every');
  });
});
